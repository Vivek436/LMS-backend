import { ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PaymentsService } from '../../payments/payments.service';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Course } from '../../courses/entities/course.entity';
import { Section } from '../../sections/entities/section.entity';
import { Lesson } from '../../lessons/entities/lesson.entity';
import { Enrollment } from '../../enrollments/entities/enrollment.entity';
import {
  AuthUser,
  canManageCourse,
  canReadEnrollment,
  EnrollmentSource,
  enrollmentGrantsAccess,
  idOf,
  isAdmin,
  isEnrollmentOwner,
} from './access.rules';

/**
 * One place for "who may see or change what".
 * Controllers call the assert* methods; they throw 403/404 when access is denied.
 */
@Injectable()
export class AccessService {
  constructor(
    @InjectModel(Course.name) private readonly courseModel: Model<Course>,
    @InjectModel(Section.name) private readonly sectionModel: Model<Section>,
    @InjectModel(Lesson.name) private readonly lessonModel: Model<Lesson>,
    @InjectModel(Enrollment.name) private readonly enrollmentModel: Model<Enrollment>,
    @Optional() private readonly payments?: PaymentsService,
  ) {}

  private static validId(id: any): boolean {
    const s = idOf(id);
    return !!s && Types.ObjectId.isValid(s);
  }

  // ── Lookups ───────────────────────────────────────────────

  async getCourse(courseId: any) {
    if (!AccessService.validId(courseId)) throw new NotFoundException('Course not found');
    const course = await this.courseModel.findById(idOf(courseId)).select('instructorId price status title').lean();
    if (!course) throw new NotFoundException('Course not found');
    return course as any;
  }

  async courseIdForSection(sectionId: any): Promise<string> {
    if (!AccessService.validId(sectionId)) throw new NotFoundException('Section not found');
    const section = await this.sectionModel.findById(idOf(sectionId)).select('courseId').lean();
    if (!section) throw new NotFoundException('Section not found');
    return idOf((section as any).courseId)!;
  }

  async courseIdForLesson(lessonId: any): Promise<string> {
    if (!AccessService.validId(lessonId)) throw new NotFoundException('Lesson not found');
    const lesson = await this.lessonModel.findById(idOf(lessonId)).select('sectionId').lean();
    if (!lesson) throw new NotFoundException('Lesson not found');
    return this.courseIdForSection((lesson as any).sectionId);
  }

  /** IDs of the courses an instructor teaches. */
  async instructorCourseIds(user: AuthUser): Promise<Types.ObjectId[]> {
    const courses = await this.courseModel
      .find({ instructorId: { $in: [user._id, idOf(user._id)] } })
      .select('_id')
      .lean();
    return courses.map((c: any) => c._id);
  }

  // ── Course management (instructor owns course, or admin) ──

  async assertCanManageCourse(user: AuthUser, courseId: any) {
    const course = await this.getCourse(courseId);
    if (!canManageCourse(user, course)) {
      throw new ForbiddenException('You can only manage your own courses');
    }
    return course;
  }

  async assertCanManageSection(user: AuthUser, sectionId: any) {
    return this.assertCanManageCourse(user, await this.courseIdForSection(sectionId));
  }

  async assertCanManageLesson(user: AuthUser, lessonId: any) {
    return this.assertCanManageCourse(user, await this.courseIdForLesson(lessonId));
  }

  // ── Course content (videos, text, resources) ─────────────

  /** True if the user may open the course's paid content. */
  async hasContentAccess(user: AuthUser, courseId: any): Promise<boolean> {
    if (!user) return false;
    const course = await this.getCourse(courseId);
    if (canManageCourse(user, course)) return true;
    if (user.role !== 'student') return false;

    const load = () =>
      this.enrollmentModel
        .findOne({ studentId: user._id, courseId: course._id })
        .select('status paymentStatus source')
        .lean();

    let enrollment: any = await load();
    if (enrollmentGrantsAccess(enrollment, course)) return true;

    // Paid on Stripe but not recorded yet (success page never confirmed it)? Check and retry once.
    if (enrollment && enrollment.source === EnrollmentSource.CHECKOUT && enrollment.paymentStatus !== 'paid' && this.payments) {
      const confirmed = await this.payments.syncPendingCheckouts(user._id, course._id).catch(() => 0);
      if (confirmed > 0) {
        enrollment = await load();
        return enrollmentGrantsAccess(enrollment, course);
      }
    }
    return false;
  }

  // ── Enrollments ───────────────────────────────────────────

  private async loadEnrollment(enrollmentId: any) {
    if (!AccessService.validId(enrollmentId)) throw new NotFoundException('Enrollment not found');
    const enrollment = await this.enrollmentModel.findById(idOf(enrollmentId)).select('studentId courseId status paymentStatus source').lean();
    if (!enrollment) throw new NotFoundException('Enrollment not found');
    return enrollment as any;
  }

  /** Admin, the enrolled student, or the course's instructor. */
  async assertCanReadEnrollment(user: AuthUser, enrollmentId: any) {
    const enrollment = await this.loadEnrollment(enrollmentId);
    if (isAdmin(user) || isEnrollmentOwner(user, enrollment)) return enrollment;
    const course = await this.courseModel.findById(enrollment.courseId).select('instructorId').lean();
    if (!canReadEnrollment(user, enrollment, course as any)) {
      throw new ForbiddenException('You do not have access to this enrollment');
    }
    return enrollment;
  }

  /** Only the enrolled student (admins are allowed too, for support). */
  async assertOwnsEnrollment(user: AuthUser, enrollmentId: any, { allowAdmin = true } = {}) {
    const enrollment = await this.loadEnrollment(enrollmentId);
    if (isEnrollmentOwner(user, enrollment)) return enrollment;
    if (allowAdmin && isAdmin(user)) return enrollment;
    throw new ForbiddenException('This enrollment belongs to another student');
  }

  /** A user may read data about a person only if it is themselves or they are an admin. */
  assertSelfOrAdmin(user: AuthUser, targetUserId: any, message = 'You can only access your own account') {
    if (isAdmin(user)) return;
    if (idOf(user?._id) !== idOf(targetUserId)) throw new ForbiddenException(message);
  }
}
