import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from "@nestjs/common";
import { PaymentsService } from "../payments/payments.service";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { NotificationsService } from "../notifications/notifications.service";
import { EnrollmentSource, enrollmentGrantsAccess, idOf } from "../common/access/access.rules";
import {
  Enrollment,
  EnrollmentStatus,
  PaymentStatus,
} from "./entities/enrollment.entity";
import {
  CreateEnrollmentDto,
  UpdateProgressDto,
  SubmitReviewDto,
  UpdatePaymentDto,
  UpdateEnrollmentStatusDto,
  UpdateEnrollmentDto,
} from "./dto/enrollment.dto";
import { PaginationDto } from "../common/dto/pagination.dto";
import { StudentsService } from "../students/students.service";
import { CoursesService } from "../courses/courses.service";

@Injectable()
export class EnrollmentsService {
  constructor(
    @InjectModel(Enrollment.name)
    private readonly enrollmentModel: Model<Enrollment>,
    private readonly studentsService: StudentsService,
    private readonly coursesService: CoursesService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly payments?: PaymentsService,
  ) { }

  /**
   * Entry point for POST /enrollments.
   * - Admin: may enroll any student in any published course and set payment fields.
   * - Student: may only enroll themselves, only in FREE courses. Paid courses go
   *   through Stripe checkout; payment fields sent by a student are ignored.
   */
  async createForUser(dto: CreateEnrollmentDto, user: any): Promise<Enrollment> {
    if (user.role === "admin") {
      const enrollment = await this.create(dto, EnrollmentSource.ADMIN);
      await this.notifyInstructorOfEnrollment(enrollment);
      return enrollment;
    }

    if (user.role !== "student") {
      throw new ForbiddenException("Only students and admins can create enrollments");
    }

    const course = await this.coursesService.findOne(dto.courseId);
    if ((course.price ?? 0) > 0) {
      throw new BadRequestException("This is a paid course. Please complete the payment to enroll.");
    }

    const enrollment = await this.create(
      {
        studentId: idOf(user._id)!,
        courseId: dto.courseId,
        amountPaid: 0,
        paymentStatus: PaymentStatus.PAID,
      },
      EnrollmentSource.FREE,
    );
    await this.notifyInstructorOfEnrollment(enrollment, `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim());
    return enrollment;
  }

  private async notifyInstructorOfEnrollment(enrollment: any, studentName?: string) {
    try {
      const course: any = await this.enrollmentModel.db
        .collection("courses")
        .findOne({ _id: new Types.ObjectId(idOf(enrollment.courseId)!) }, { projection: { title: 1, instructorId: 1 } });
      let name = studentName;
      if (!name) {
        const student: any = await this.enrollmentModel.db
          .collection("students")
          .findOne({ _id: new Types.ObjectId(idOf(enrollment.studentId)!) }, { projection: { firstName: 1, lastName: 1 } });
        name = student ? `${student.firstName} ${student.lastName}` : "A student";
      }
      await this.notifications.notifyNewEnrollment({
        instructorId: course?.instructorId,
        studentName: name || "A student",
        courseTitle: course?.title || "your course",
      });
    } catch {
      // notifications are best-effort
    }
  }

  // ENROLL a student in a course
  async create(dto: CreateEnrollmentDto, source: EnrollmentSource = EnrollmentSource.ADMIN): Promise<Enrollment> {
    // Student aur course exist karte hain?
    const student = await this.studentsService.findOne(dto.studentId);
    const course = await this.coursesService.findOne(dto.courseId);

    // Student active hai?
    if (student.status !== "active") {
      throw new BadRequestException(
        "Sirf active students hi enroll ho sakte hain",
      );
    }

    // Course published hai?
    if (course.status !== "published") {
      throw new BadRequestException(
        "Sirf published courses mein enrollment ho sakti hai",
      );
    }

    // Already enrolled?
    const existingEnrollment = await this.enrollmentModel.findOne({
      studentId: new Types.ObjectId(dto.studentId),
      courseId: new Types.ObjectId(dto.courseId),
    });

    if (existingEnrollment) {
      if (existingEnrollment.status === EnrollmentStatus.DROPPED) {
        // Re-enroll karo
        existingEnrollment.status = EnrollmentStatus.ACTIVE;
        existingEnrollment.progressPercent = 0;
        existingEnrollment.lessonsCompleted = 0;
        existingEnrollment.droppedAt = null;
        existingEnrollment.source = source;
        if (dto.amountPaid) existingEnrollment.amountPaid = dto.amountPaid;
        if (dto.paymentStatus)
          existingEnrollment.paymentStatus = dto.paymentStatus;
        if (dto.paymentReference)
          existingEnrollment.paymentReference = dto.paymentReference;
        return existingEnrollment.save();
      }
      throw new ConflictException("Student already enrolled in this course");
    }

    // Enrollment create karo
    const enrollment = new this.enrollmentModel({
      ...dto,
      studentId: new Types.ObjectId(dto.studentId),
      courseId: new Types.ObjectId(dto.courseId),
      source,
      paymentDate: dto.paymentStatus === PaymentStatus.PAID ? new Date() : null,
    });

    const saved = await enrollment.save();

    // Student ka enrollment count badhao
    await this.studentsService.incrementEnrollment(dto.studentId);

    // Course ka enrollment count badhao
    await this.courseIncrementEnrollment(dto.courseId);

    return saved;
  }

  // Internal: course enrollment count badhao
  private async courseIncrementEnrollment(courseId: string): Promise<void> {
    await this.enrollmentModel.db
      .collection("courses")
      .updateOne({ _id: new Types.ObjectId(courseId) }, { $inc: { enrollmentCount: 1 } });
  }

  // READ ALL enrollments with filters
  async findAll(
    paginationDto: PaginationDto & {
      studentId?: string;
      courseId?: string;
      status?: string;
      paymentStatus?: string;
      search?: string;
      /** Instructors: only enrollments in these courses */
      restrictToCourseIds?: Types.ObjectId[];
    },
  ) {
    const {
      page = 1,
      limit = 10,
      studentId,
      courseId,
      status,
      paymentStatus,
      search,
      restrictToCourseIds,
    } = paginationDto;
    const skip = (page - 1) * limit;

    const filter: any = {};
    const isValid = (id?: string) => !!id && Types.ObjectId.isValid(id);

    if (studentId) {
      if (!isValid(studentId)) throw new BadRequestException("Invalid studentId");
      filter.studentId = new Types.ObjectId(studentId);
      // Record any checkout that Stripe says is paid before showing "payment pending"
      await this.payments?.syncPendingCheckouts(studentId).catch(() => 0);
    }
    if (courseId) {
      if (!isValid(courseId)) throw new BadRequestException("Invalid courseId");
      filter.courseId = new Types.ObjectId(courseId);
    }
    if (restrictToCourseIds) {
      const allowed = restrictToCourseIds.map((id) => id.toString());
      if (courseId && !allowed.includes(courseId)) {
        filter.courseId = { $in: [] }; // asking for a course they don't teach → nothing
      } else if (!courseId) {
        filter.courseId = { $in: restrictToCourseIds };
      }
    }
    if (status) filter.status = status;
    if (paymentStatus) filter.paymentStatus = paymentStatus;

    // Free-text search over student name/email and course title
    const term = search?.trim();
    if (term) {
      const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const db = this.enrollmentModel.db;
      const [students, courses] = await Promise.all([
        db.collection("students").find(
          { $or: [{ firstName: rx }, { lastName: rx }, { email: rx }] },
          { projection: { _id: 1 } },
        ).limit(500).toArray(),
        db.collection("courses").find({ title: rx }, { projection: { _id: 1 } }).limit(500).toArray(),
      ]);
      filter.$or = [
        { studentId: { $in: students.map((s: any) => s._id) } },
        { courseId: { $in: courses.map((c: any) => c._id) } },
      ];
    }

    const [enrollments, total] = await Promise.all([
      this.enrollmentModel
        .find(filter)
        .populate("studentId", "firstName lastName email")
        .populate({
          path: "courseId",
          select: "title description thumbnail price level category durationHours",
          populate: { path: "instructorId", select: "firstName lastName" },
        })
        .skip(skip)
        .limit(limit)
        .sort({ enrolledAt: -1 })
        .exec(),
      this.enrollmentModel.countDocuments(filter),
    ]);

    // When fetching a student's enrollments, verify live lesson count
    // so that certificate is not shown when instructor added new lessons
    if (studentId) {
      await this.syncProgressForEnrollments(enrollments as any[]);
    }

    return {
      data: enrollments.map((e: any) => this.withAccessFlag(e)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * For each enrollment, recount live lessons from DB.
   * If progress drops below 100%, reopen the enrollment.
   * Updates are done in-place on the documents and persisted.
   */
  private async syncProgressForEnrollments(enrollments: any[]) {
    const db = this.enrollmentModel.db;
    for (const enrollment of enrollments) {
      try {
        const courseId = enrollment.courseId?._id || enrollment.courseId;
        if (!courseId) continue;

        const courseObjId = typeof courseId === 'string'
          ? new Types.ObjectId(courseId)
          : courseId;

        const sections = await db.collection('sections').find({ courseId: courseObjId }).toArray();
        const sectionIds = sections.map((s: any) => s._id);
        if (sectionIds.length === 0) continue;

        const totalLessons = await db.collection('lessons').countDocuments({
          sectionId: { $in: sectionIds },
        });
        if (totalLessons === 0) continue;

        const enrollmentObjId = typeof enrollment._id === 'string'
          ? new Types.ObjectId(enrollment._id)
          : enrollment._id;

        const completedCount = await db.collection('lessonprogresses').countDocuments({
          enrollmentId: enrollmentObjId,
          $or: [{ status: 'completed' }, { isCompleted: true }],
        });

        const percentage = Math.round((completedCount / totalLessons) * 100);

        const updateFields: any = {
          progressPercent: percentage,
          lessonsCompleted: completedCount,
        };

        // If previously completed but new lessons brought it below 100%, reopen
        if (enrollment.status === 'completed' && percentage < 100) {
          updateFields.status = 'active';
          updateFields.completedAt = null;
          // Patch the in-memory object too so response is fresh
          enrollment.status = 'active';
          enrollment.completedAt = null;
        }

        // Always patch in-memory progress so the response is up to date
        enrollment.progressPercent = percentage;
        enrollment.lessonsCompleted = completedCount;

        await db.collection('enrollments').updateOne(
          { _id: enrollmentObjId },
          { $set: updateFields },
        );
      } catch {
        // Non-critical — skip this enrollment silently
      }
    }
  }

  /** Adds `hasAccess`: whether the student can open the course content (false while a paid checkout is unpaid). */
  private withAccessFlag(enrollment: any) {
    const plain = typeof enrollment?.toObject === "function" ? enrollment.toObject() : enrollment;
    const course = plain?.courseId && typeof plain.courseId === "object" ? plain.courseId : null;
    return { ...plain, hasAccess: course ? enrollmentGrantsAccess(plain, course) : true };
  }

  /** findOne + the `hasAccess` flag, for API responses. */
  async findOneWithAccess(id: string) {
    return this.withAccessFlag(await this.findOne(id));
  }

  // READ ONE
  async findOne(id: string): Promise<Enrollment> {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`Enrollment with ID '${id}' not found`);
    }
    const enrollment = await this.enrollmentModel
      .findById(id)
      .populate("studentId", "firstName lastName email")
      .populate({
        path: "courseId",
        populate: { path: "instructorId", select: "firstName lastName email" },
      })
      .exec();
    if (!enrollment) {
      throw new NotFoundException(`Enrollment with ID '${id}' not found`);
    }

    // Sync progress so certificate page always reflects current lesson count
    await this.syncProgressForEnrollments([enrollment]);

    return enrollment;
  }

  // GENERAL UPDATE (for edit page)
  async update(id: string, dto: UpdateEnrollmentDto): Promise<Enrollment> {
    const enrollment = await this.findOne(id);

    // Update fields if provided
    if (dto.status !== undefined) {
      enrollment.status = dto.status;
      if (dto.status === EnrollmentStatus.DROPPED) {
        enrollment.droppedAt = new Date();
      } else if (dto.status === EnrollmentStatus.COMPLETED) {
        enrollment.completedAt = new Date();
      }
    }

    if (dto.paymentStatus !== undefined) {
      enrollment.paymentStatus = dto.paymentStatus;
      if (dto.paymentStatus === PaymentStatus.PAID && !enrollment.paymentDate) {
        enrollment.paymentDate = new Date();
      }
    }

    if (dto.amountPaid !== undefined) {
      enrollment.amountPaid = dto.amountPaid;
    }

    if (dto.paymentReference !== undefined) {
      enrollment.paymentReference = dto.paymentReference;
    }

    if (dto.progressPercent !== undefined) {
      enrollment.progressPercent = dto.progressPercent;
    }

    if (dto.lessonsCompleted !== undefined) {
      enrollment.lessonsCompleted = dto.lessonsCompleted;
    }

    const updated = await enrollment.save();
    return updated;
  }

  // UPDATE PROGRESS — recalculates live from DB, does not trust frontend values
  async updateProgress(
    id: string,
    dto: UpdateProgressDto,
  ): Promise<Enrollment> {
    const enrollment = await this.findOne(id);

    // Allow progress update even for completed enrollments so that
    // adding new lessons correctly resets progress below 100%
    const db = this.enrollmentModel.db;
    const courseId = enrollment.courseId as any;
    const courseObjId = typeof courseId === 'string'
      ? new Types.ObjectId(courseId)
      : courseId;

    // Count total published lessons for this course
    const sections = await db.collection('sections').find({ courseId: courseObjId }).toArray();
    const sectionIds = sections.map((s: any) => s._id);
    const total = sectionIds.length > 0
      ? await db.collection('lessons').countDocuments({ sectionId: { $in: sectionIds } })
      : 0;

    // Count completed lessons for this enrollment
    const completedCount = await db.collection('lessonprogresses').countDocuments({
      enrollmentId: new Types.ObjectId(id),
      $or: [{ status: 'completed' }, { isCompleted: true }],
    });

    const percentage = total > 0 ? Math.round((completedCount / total) * 100) : 0;

    enrollment.progressPercent = percentage;
    enrollment.lessonsCompleted = completedCount;

    if (percentage === 100 && enrollment.status === EnrollmentStatus.ACTIVE) {
      enrollment.status = EnrollmentStatus.COMPLETED;
      enrollment.completedAt = new Date();
      const studentRef: any = enrollment.studentId;
      await this.studentsService.markCourseCompleted(idOf(studentRef)!);
      const course: any = enrollment.courseId;
      await this.notifications.notifyCourseCompleted({
        studentId: idOf(studentRef),
        instructorId: idOf(course?.instructorId),
        enrollmentId: enrollment._id,
        studentName: studentRef?.firstName ? `${studentRef.firstName} ${studentRef.lastName}` : undefined,
        courseTitle: course?.title || "your course",
      });
    } else if (percentage < 100 && enrollment.status === EnrollmentStatus.COMPLETED) {
      // Instructor added new lessons — reopen the enrollment
      enrollment.status = EnrollmentStatus.ACTIVE;
      enrollment.completedAt = null;
    }

    return enrollment.save();
  }

  // SUBMIT REVIEW
  async submitReview(id: string, dto: SubmitReviewDto): Promise<Enrollment> {
    const enrollment = await this.findOne(id);

    // Students can review once they have made real progress (≥ 50%) or finished
    if (enrollment.status !== EnrollmentStatus.COMPLETED && (enrollment.progressPercent ?? 0) < 50) {
      throw new BadRequestException(
        "You can review a course after completing at least half of it",
      );
    }

    const isUpdate = !!enrollment.rating;
    enrollment.rating = dto.rating;
    enrollment.review = dto.review?.trim() || undefined;
    enrollment.reviewedAt = new Date();
    const saved = await enrollment.save();

    const course: any = enrollment.courseId;
    const courseId = idOf(course);
    if (courseId) await this.recalculateCourseRating(courseId);

    if (!isUpdate) {
      const student: any = enrollment.studentId;
      await this.notifications.notifyNewReview({
        instructorId: idOf(course?.instructorId),
        studentName: student?.firstName ? `${student.firstName} ${student.lastName}` : "A student",
        courseTitle: course?.title || "your course",
        rating: dto.rating,
      });
    }

    return saved;
  }

  /** Keeps Course.rating / ratingCount equal to the average of all reviews. */
  private async recalculateCourseRating(courseId: string) {
    const [summary] = await this.enrollmentModel.aggregate([
      { $match: { courseId: new Types.ObjectId(courseId), rating: { $gte: 1 } } },
      { $group: { _id: null, avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ]);
    await this.enrollmentModel.db.collection("courses").updateOne(
      { _id: new Types.ObjectId(courseId) },
      {
        $set: {
          rating: summary ? Math.round(summary.avg * 10) / 10 : 0,
          ratingCount: summary?.count ?? 0,
        },
      },
    );
  }

  /** Average rating + count for every course that has reviews: { [courseId]: { rating, count } } */
  async getRatingsSummary() {
    const rows = await this.enrollmentModel.aggregate([
      { $match: { rating: { $gte: 1 } } },
      { $group: { _id: "$courseId", avg: { $avg: "$rating" }, count: { $sum: 1 } } },
    ]);
    const result: Record<string, { rating: number; count: number }> = {};
    for (const r of rows) {
      result[r._id.toString()] = { rating: Math.round(r.avg * 10) / 10, count: r.count };
    }
    return result;
  }

  /** Latest reviews for a course, with the reviewer's first name and last initial only. */
  async getCourseReviews(courseId: string) {
    if (!Types.ObjectId.isValid(courseId)) throw new NotFoundException("Course not found");
    const reviews = await this.enrollmentModel
      .find({ courseId: new Types.ObjectId(courseId), rating: { $gte: 1 } })
      .populate("studentId", "firstName lastName profileImage")
      .select("rating review reviewedAt updatedAt studentId")
      .sort({ reviewedAt: -1, updatedAt: -1 })
      .limit(50)
      .lean();

    return reviews.map((r: any) => ({
      _id: r._id,
      rating: r.rating,
      review: r.review || "",
      date: r.reviewedAt || r.updatedAt,
      reviewer: r.studentId
        ? {
          name: `${r.studentId.firstName ?? ""} ${(r.studentId.lastName ?? "").charAt(0)}${r.studentId.lastName ? "." : ""}`.trim(),
          profileImage: r.studentId.profileImage,
        }
        : { name: "Student" },
    }));
  }

  /** Per-course numbers for an instructor dashboard. */
  async getCourseAnalytics(courseIds: Types.ObjectId[]) {
    if (courseIds.length === 0) return { courses: [], totals: { students: 0, completed: 0, revenue: 0, avgProgress: 0 } };

    const [rows, courses] = await Promise.all([
      this.enrollmentModel.aggregate([
        { $match: { courseId: { $in: courseIds } } },
        {
          $group: {
            _id: "$courseId",
            students: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] } },
            completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            avgProgress: { $avg: "$progressPercent" },
            revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amountPaid", 0] } },
            ratingAvg: { $avg: "$rating" },
            ratingCount: { $sum: { $cond: [{ $gte: ["$rating", 1] }, 1, 0] } },
          },
        },
      ]),
      this.enrollmentModel.db
        .collection("courses")
        .find({ _id: { $in: courseIds } }, { projection: { title: 1, status: 1, price: 1, thumbnail: 1 } })
        .toArray(),
    ]);

    const byId = new Map(rows.map((r: any) => [r._id.toString(), r]));
    const list = courses.map((c: any) => {
      const r: any = byId.get(c._id.toString()) || {};
      const students = r.students || 0;
      return {
        courseId: c._id,
        title: c.title,
        status: c.status,
        price: c.price || 0,
        thumbnail: c.thumbnail,
        students,
        active: r.active || 0,
        completed: r.completed || 0,
        completionRate: students ? Math.round(((r.completed || 0) / students) * 100) : 0,
        avgProgress: Math.round(r.avgProgress || 0),
        revenue: r.revenue || 0,
        rating: r.ratingAvg ? Math.round(r.ratingAvg * 10) / 10 : 0,
        ratingCount: r.ratingCount || 0,
      };
    }).sort((a, b) => b.students - a.students);

    const students = list.reduce((s, c) => s + c.students, 0);
    const completed = list.reduce((s, c) => s + c.completed, 0);
    return {
      courses: list,
      totals: {
        students,
        completed,
        revenue: list.reduce((s, c) => s + c.revenue, 0),
        avgProgress: students ? Math.round(list.reduce((s, c) => s + c.avgProgress * c.students, 0) / students) : 0,
      },
    };
  }

  // UPDATE PAYMENT
  async updatePayment(id: string, dto: UpdatePaymentDto): Promise<Enrollment> {
    const enrollment = await this.findOne(id);

    enrollment.paymentStatus = dto.paymentStatus;
    if (dto.paymentReference)
      enrollment.paymentReference = dto.paymentReference;
    if (dto.amountPaid !== undefined) enrollment.amountPaid = dto.amountPaid;
    if (dto.paymentStatus === PaymentStatus.PAID) {
      enrollment.paymentDate = new Date();
    }

    return enrollment.save();
  }

  // UPDATE STATUS (drop/suspend)
  async updateStatus(
    id: string,
    dto: UpdateEnrollmentStatusDto,
  ): Promise<Enrollment> {
    const enrollment = await this.findOne(id);

    if (enrollment.status === EnrollmentStatus.COMPLETED) {
      throw new BadRequestException(
        "Completed enrollment ka status nahi badla ja sakta",
      );
    }

    const oldStatus = enrollment.status;
    enrollment.status = dto.status;

    if (dto.status === EnrollmentStatus.DROPPED) {
      enrollment.droppedAt = new Date();
      // Student count kam karo
      if (oldStatus === EnrollmentStatus.ACTIVE) {
        await this.studentsService.decrementEnrollment(
          enrollment.studentId.toString(),
        );
      }
    }

    return enrollment.save();
  }

  // ISSUE CERTIFICATE
  // Idempotent: the first call issues it, later calls return the same certificate.
  // The certificate itself is the printable page at /certificate/:enrollmentId.
  async issueCertificate(id: string): Promise<Enrollment> {
    const enrollment = await this.findOne(id);

    if (enrollment.status !== EnrollmentStatus.COMPLETED) {
      throw new BadRequestException(
        "The certificate is available once you complete every lesson",
      );
    }

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
    const expectedUrl = `${frontendUrl}/certificate/${enrollment.id}`;
    if (!enrollment.certificateIssuedAt || enrollment.certificateUrl !== expectedUrl) {
      enrollment.certificateIssuedAt = enrollment.certificateIssuedAt || enrollment.completedAt || new Date();
      enrollment.certificateUrl = expectedUrl;
      await enrollment.save();
    }
    return enrollment;
  }

  // DELETE (hard delete - admin only)
  async remove(id: string): Promise<{ message: string }> {
    const enrollment = await this.findOne(id);
    await this.enrollmentModel.findByIdAndDelete(id);
    return { message: "Enrollment record deleted successfully" };
  }

  // STATS
  async getOverallStats() {
    const total = await this.enrollmentModel.countDocuments();
    const active = await this.enrollmentModel.countDocuments({
      status: EnrollmentStatus.ACTIVE,
    });
    const completed = await this.enrollmentModel.countDocuments({
      status: EnrollmentStatus.COMPLETED,
    });
    const dropped = await this.enrollmentModel.countDocuments({
      status: EnrollmentStatus.DROPPED,
    });

    const revenueResult = await this.enrollmentModel.aggregate([
      { $match: { paymentStatus: PaymentStatus.PAID } },
      { $group: { _id: null, total: { $sum: "$amountPaid" } } },
    ]);

    return {
      totalEnrollments: total,
      active,
      completed,
      dropped,
      completionRate: total > 0 ? Math.round((completed / total) * 100) : 0,
      totalRevenue: revenueResult.length > 0 ? revenueResult[0].total : 0,
    };
  }
}
