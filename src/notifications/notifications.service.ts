import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Notification, NotificationType } from './entities/notification.entity';

export interface PaymentNotification {
    student: { id?: string; name: string; email: string };
    course: { id?: string; title: string; price: number };
    instructor: { id?: string; name: string; email: string } | null;
    enrollmentId?: string;
    paymentDate: Date;
    paymentReference: string;
}

type CreateInput = {
    recipientId?: any;
    recipientRole?: 'admin';
    type: NotificationType;
    title: string;
    message: string;
    link?: string;
    data?: Record<string, any>;
};

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });

@Injectable()
export class NotificationsService {
    private readonly logger = new Logger(NotificationsService.name);

    constructor(@InjectModel(Notification.name) private readonly model: Model<Notification>) { }

    /** Never throws: a failed notification must not break the action that triggered it. */
    async create(input: CreateInput) {
        try {
            if (!input.recipientId && !input.recipientRole) return null;
            return await this.model.create({
                ...input,
                recipientId: input.recipientId ? new Types.ObjectId(String(input.recipientId)) : undefined,
            });
        } catch (error) {
            this.logger.warn(`Could not save notification: ${(error as Error).message}`);
            return null;
        }
    }

    private filterFor(user: any) {
        const mine = { recipientId: user._id };
        return user.role === 'admin' ? { $or: [mine, { recipientRole: 'admin' }] } : mine;
    }

    async listForUser(user: any, limit = 20) {
        const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
        return this.model.find(this.filterFor(user)).sort({ createdAt: -1 }).limit(safeLimit).lean();
    }

    async unreadCount(user: any) {
        return this.model.countDocuments({ ...this.filterFor(user), read: false });
    }

    async markRead(user: any, id: string) {
        if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Notification not found');
        const updated = await this.model.findOneAndUpdate(
            { _id: id, ...this.filterFor(user) },
            { $set: { read: true } },
            { new: true },
        );
        if (!updated) throw new NotFoundException('Notification not found');
        return updated;
    }

    async markAllRead(user: any) {
        const result = await this.model.updateMany({ ...this.filterFor(user), read: false }, { $set: { read: true } });
        return { updated: result.modifiedCount };
    }

    // ── Domain events ─────────────────────────────────────────

    async sendPaymentSuccessNotification(n: PaymentNotification) {
        const amount = inr.format(n.course.price || 0);
        await Promise.all([
            this.create({
                recipientRole: 'admin',
                type: NotificationType.PAYMENT_SUCCESS,
                title: 'New payment received',
                message: `${n.student.name} paid ${amount} for “${n.course.title}”.`,
                link: n.enrollmentId ? `/enrollments/${n.enrollmentId}` : '/enrollments',
                data: { paymentReference: n.paymentReference },
            }),
            n.instructor?.id &&
            this.create({
                recipientId: n.instructor.id,
                type: NotificationType.NEW_ENROLLMENT,
                title: 'New student enrolled',
                message: `${n.student.name} enrolled in “${n.course.title}”.`,
                link: '/enrollments',
            }),
            n.student.id &&
            this.create({
                recipientId: n.student.id,
                type: NotificationType.ENROLLMENT_CONFIRMED,
                title: 'Payment successful',
                message: `You're enrolled in “${n.course.title}”. Happy learning!`,
                link: n.enrollmentId ? `/learn/${n.enrollmentId}` : '/learn',
            }),
        ]);
        return { success: true };
    }

    async notifyNewEnrollment(params: { instructorId?: any; studentName: string; courseTitle: string }) {
        if (!params.instructorId) return;
        await this.create({
            recipientId: params.instructorId,
            type: NotificationType.NEW_ENROLLMENT,
            title: 'New student enrolled',
            message: `${params.studentName} enrolled in “${params.courseTitle}”.`,
            link: '/enrollments',
        });
    }

    async notifyCourseCompleted(params: { studentId: any; instructorId?: any; enrollmentId: any; studentName?: string; courseTitle: string }) {
        await Promise.all([
            this.create({
                recipientId: params.studentId,
                type: NotificationType.COURSE_COMPLETED,
                title: 'Course completed 🎉',
                message: `You finished “${params.courseTitle}”. Your certificate is ready.`,
                link: `/certificate/${params.enrollmentId}`,
            }),
            params.instructorId &&
            this.create({
                recipientId: params.instructorId,
                type: NotificationType.COURSE_COMPLETED,
                title: 'A student completed your course',
                message: `${params.studentName || 'A student'} completed “${params.courseTitle}”.`,
                link: '/enrollments',
            }),
        ]);
    }

    async notifyNewReview(params: { instructorId?: any; studentName: string; courseTitle: string; rating: number }) {
        if (!params.instructorId) return;
        await this.create({
            recipientId: params.instructorId,
            type: NotificationType.NEW_REVIEW,
            title: `New ${params.rating}★ review`,
            message: `${params.studentName} reviewed “${params.courseTitle}”.`,
            link: '/instructor',
        });
    }
}
