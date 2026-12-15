/**
 * Pure permission rules (no database access) so they can be unit-tested.
 * AccessService loads the documents and delegates the decisions here.
 */

export type Role = 'admin' | 'instructor' | 'student' | string;

export interface AuthUser {
  _id: any;
  role: Role;
}

/** How an enrollment came to exist. Older records have no source. */
export enum EnrollmentSource {
  ADMIN = 'admin', // created by an admin (e.g. offline payment)
  FREE = 'free', // student self-enrolled in a free course
  CHECKOUT = 'checkout', // created when a student started a paid checkout
}

export function idOf(value: any): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (value._id !== undefined && value._id !== value) return idOf(value._id);
  return value.toString();
}

export function sameId(a: any, b: any): boolean {
  const x = idOf(a);
  const y = idOf(b);
  return !!x && !!y && x === y;
}

export function isAdmin(user?: AuthUser | null): boolean {
  return user?.role === 'admin';
}

/** Admin, or the instructor assigned to the course. */
export function canManageCourse(user: AuthUser | null | undefined, course: { instructorId?: any } | null | undefined): boolean {
  if (!user || !course) return false;
  if (isAdmin(user)) return true;
  return user.role === 'instructor' && !!course.instructorId && sameId(course.instructorId, user._id);
}

/**
 * Does this enrollment let its student open the course content?
 * Paid courses need a confirmed payment when the enrollment came from checkout.
 * Enrollments created by an admin, or older ones without a source, keep access
 * so existing students are not locked out.
 */
export function enrollmentGrantsAccess(
  enrollment: { status?: string; paymentStatus?: string; source?: string } | null | undefined,
  course: { price?: number } | null | undefined,
): boolean {
  if (!enrollment || !course) return false;
  if (enrollment.status !== 'active' && enrollment.status !== 'completed') return false;
  const isPaidCourse = (course.price ?? 0) > 0;
  if (!isPaidCourse) return true;
  if (enrollment.paymentStatus === 'paid') return true;
  return enrollment.source !== EnrollmentSource.CHECKOUT;
}

/** Who may read an enrollment record. */
export function canReadEnrollment(
  user: AuthUser | null | undefined,
  enrollment: { studentId: any } | null | undefined,
  course: { instructorId?: any } | null | undefined,
): boolean {
  if (!user || !enrollment) return false;
  if (isAdmin(user)) return true;
  if (sameId(enrollment.studentId, user._id)) return true;
  return user.role === 'instructor' && canManageCourse(user, course);
}

/** Student-only actions on their own enrollment (progress, review, certificate). */
export function isEnrollmentOwner(user: AuthUser | null | undefined, enrollment: { studentId: any } | null | undefined): boolean {
  return !!user && !!enrollment && sameId(enrollment.studentId, user._id);
}

/** Lesson fields a student may see before they have access to the course. */
const PREVIEW_FIELDS = ['_id', 'title', 'description', 'sectionId', 'type', 'videoDuration', 'order', 'isPublished', 'isFree', 'createdAt', 'updatedAt'];

/** Strips paid content (video, text, quiz, assignment) from a lesson. */
export function toLessonPreview(lesson: any) {
  const plain = typeof lesson?.toObject === 'function' ? lesson.toObject() : { ...lesson };
  const preview: any = {};
  for (const key of PREVIEW_FIELDS) {
    if (plain[key] !== undefined) preview[key] = plain[key];
  }
  preview.locked = true;
  return preview;
}
