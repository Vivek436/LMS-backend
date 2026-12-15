import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
const Stripe = require('stripe');
import { Enrollment, EnrollmentStatus, PaymentStatus } from '../enrollments/entities/enrollment.entity';
import { Course } from '../courses/entities/course.entity';
import { Student } from '../students/entities/student.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { EnrollmentSource, idOf } from '../common/access/access.rules';

@Injectable()
export class PaymentsService {
    private readonly stripe;

    constructor(
        @InjectModel(Enrollment.name) private enrollmentModel: Model<Enrollment>,
        @InjectModel(Course.name) private courseModel: Model<Course>,
        @InjectModel(Student.name) private studentModel: Model<Student>,
        private notificationsService: NotificationsService,
    ) {
        this.stripe = new Stripe(process.env.STRIPE_SECRET_KEY || '');
    }

    private get frontendUrl() {
        return (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
    }

    async createCheckoutSession(studentId: string, courseId: string) {
        if (!Types.ObjectId.isValid(courseId)) throw new NotFoundException('Course not found');

        const course = await this.courseModel.findById(courseId);
        if (!course) {
            throw new NotFoundException('Course not found');
        }
        if (course.status !== 'published') {
            throw new BadRequestException('This course is not open for enrollment yet');
        }

        // Stripe's minimum charge for INR is ₹50
        if (course.price < 50) {
            throw new BadRequestException('Course price must be at least ₹50 for online payment. Please contact admin for free or low-cost courses.');
        }

        const student = await this.studentModel.findById(studentId);
        if (!student) {
            throw new NotFoundException('Student not found');
        }

        const existingEnrollment = await this.enrollmentModel.findOne({
            studentId: new Types.ObjectId(studentId),
            courseId: new Types.ObjectId(courseId),
        });

        if (existingEnrollment && existingEnrollment.paymentStatus === PaymentStatus.PAID
            && existingEnrollment.status !== EnrollmentStatus.DROPPED) {
            throw new BadRequestException('You are already enrolled in this course');
        }

        // A pending "checkout" enrollment does NOT unlock content until payment is confirmed
        let enrollment;
        if (existingEnrollment) {
            enrollment = existingEnrollment;
            if (enrollment.paymentStatus !== PaymentStatus.PAID) {
                enrollment.source = EnrollmentSource.CHECKOUT;
                enrollment.paymentStatus = PaymentStatus.PENDING;
                if (enrollment.status === EnrollmentStatus.DROPPED) enrollment.status = EnrollmentStatus.ACTIVE;
                await enrollment.save();
            }
        } else {
            enrollment = await this.enrollmentModel.create({
                studentId: new Types.ObjectId(studentId),
                courseId: new Types.ObjectId(courseId),
                paymentStatus: PaymentStatus.PENDING,
                status: EnrollmentStatus.ACTIVE,
                source: EnrollmentSource.CHECKOUT,
            });
        }

        const session = await this.stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            line_items: [
                {
                    price_data: {
                        currency: 'inr',
                        product_data: {
                            name: course.title,
                            description: course.description,
                        },
                        unit_amount: Math.round(course.price * 100), // rupees → paise
                    },
                    quantity: 1,
                },
            ],
            mode: 'payment',
            success_url: `${this.frontendUrl}/learn/payment/success?session_id={CHECKOUT_SESSION_ID}&enrollment_id=${enrollment._id}`,
            cancel_url: `${this.frontendUrl}/learn/browse?payment=cancelled`,
            customer_email: student.email,
            metadata: {
                enrollmentId: enrollment._id.toString(),
                studentId: studentId,
                courseId: courseId,
            },
        });

        return {
            sessionId: session.id,
            url: session.url,
            enrollmentId: enrollment._id,
        };
    }

    private async retrieveSession(sessionId: string) {
        try {
            return await this.stripe.checkout.sessions.retrieve(sessionId);
        } catch {
            throw new BadRequestException('Invalid payment session');
        }
    }

    /** Only the student who paid (or an admin) may look at / confirm a session. */
    private assertSessionOwner(session: any, user: any) {
        if (user?.role === 'admin') return;
        if (session?.metadata?.studentId !== idOf(user?._id)) {
            throw new ForbiddenException('This payment belongs to another account');
        }
    }

    /**
     * Confirms a paid checkout. Safe to call more than once (page refresh, retries):
     * counters and notifications only happen the first time.
     */
    async handlePaymentSuccess(sessionId: string, user: any) {
        const session = await this.retrieveSession(sessionId);
        this.assertSessionOwner(session, user);

        if (session.payment_status !== 'paid') {
            throw new BadRequestException('Payment not completed');
        }

        const enrollmentId = session.metadata?.enrollmentId;
        if (!enrollmentId || !Types.ObjectId.isValid(enrollmentId)) {
            throw new NotFoundException('Enrollment not found');
        }

        // Atomically flip pending → paid, so two parallel calls can't both "win"
        const paymentReference = (session.payment_intent as string) || session.id;
        const updated = await this.enrollmentModel.findOneAndUpdate(
            { _id: new Types.ObjectId(enrollmentId), paymentStatus: { $ne: PaymentStatus.PAID } },
            {
                $set: {
                    paymentStatus: PaymentStatus.PAID,
                    amountPaid: (session.amount_total || 0) / 100,
                    paymentDate: new Date(),
                    paymentReference,
                    status: EnrollmentStatus.ACTIVE,
                },
            },
            { new: true },
        );

        const enrollment = await this.enrollmentModel
            .findById(enrollmentId)
            .populate('courseId')
            .populate('studentId');
        if (!enrollment) {
            throw new NotFoundException('Enrollment not found');
        }

        const course: any = enrollment.courseId;
        const student: any = enrollment.studentId;
        const firstConfirmation = !!updated;

        if (firstConfirmation) {
            await Promise.all([
                this.courseModel.findByIdAndUpdate(course._id, { $inc: { enrollmentCount: 1 } }),
                this.studentModel.findByIdAndUpdate(student._id, { $inc: { totalCoursesEnrolled: 1 } }),
            ]);

            let instructor: any = null;
            if (course.instructorId) {
                instructor = await this.studentModel.findById(course.instructorId).select('firstName lastName email');
            }

            await this.notificationsService.sendPaymentSuccessNotification({
                student: { id: student._id.toString(), name: `${student.firstName} ${student.lastName}`, email: student.email },
                course: { id: course._id.toString(), title: course.title, price: enrollment.amountPaid },
                instructor: instructor
                    ? { id: instructor._id.toString(), name: `${instructor.firstName} ${instructor.lastName}`, email: instructor.email }
                    : null,
                enrollmentId: enrollment._id.toString(),
                paymentDate: enrollment.paymentDate,
                paymentReference: enrollment.paymentReference,
            });
        }

        return {
            enrollment,
            alreadyConfirmed: !firstConfirmation,
            notification: {
                student: { name: `${student.firstName} ${student.lastName}`, email: student.email },
                course: { title: course.title, price: enrollment.amountPaid },
                paymentDate: enrollment.paymentDate,
                paymentReference: enrollment.paymentReference,
            },
        };
    }

    async verifyPayment(sessionId: string, user: any) {
        const session = await this.retrieveSession(sessionId);
        this.assertSessionOwner(session, user);
        return {
            status: session.payment_status,
            amountTotal: (session.amount_total || 0) / 100,
            customerEmail: session.customer_email,
        };
    }
}
