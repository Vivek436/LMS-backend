import { Types } from 'mongoose';
import {
  EnrollmentSource,
  canManageCourse,
  canReadEnrollment,
  enrollmentGrantsAccess,
  idOf,
  isEnrollmentOwner,
  sameId,
  toLessonPreview,
} from './access.rules';

const oid = () => new Types.ObjectId();

describe('access.rules', () => {
  const admin = { _id: oid(), role: 'admin' };
  const instructor = { _id: oid(), role: 'instructor' };
  const otherInstructor = { _id: oid(), role: 'instructor' };
  const student = { _id: oid(), role: 'student' };
  const otherStudent = { _id: oid(), role: 'student' };

  describe('idOf / sameId', () => {
    it('handles strings, ObjectIds and populated documents', () => {
      const id = oid();
      expect(idOf(id.toString())).toBe(id.toString());
      expect(idOf(id)).toBe(id.toString());
      expect(idOf({ _id: id, name: 'x' })).toBe(id.toString());
      expect(idOf(null)).toBeNull();
      expect(sameId(id, { _id: id.toString() })).toBe(true);
      expect(sameId(id, oid())).toBe(false);
      expect(sameId(undefined, undefined)).toBe(false);
    });
  });

  describe('canManageCourse', () => {
    const course = { instructorId: instructor._id };

    it('allows admins and the assigned instructor', () => {
      expect(canManageCourse(admin, course)).toBe(true);
      expect(canManageCourse(instructor, course)).toBe(true);
      expect(canManageCourse(instructor, { instructorId: { _id: instructor._id } })).toBe(true);
    });

    it('denies other instructors, students and missing data', () => {
      expect(canManageCourse(otherInstructor, course)).toBe(false);
      expect(canManageCourse({ _id: instructor._id, role: 'student' }, course)).toBe(false);
      expect(canManageCourse(instructor, { instructorId: null })).toBe(false);
      expect(canManageCourse(null, course)).toBe(false);
    });
  });

  describe('enrollmentGrantsAccess', () => {
    const free = { price: 0 };
    const paid = { price: 999 };

    it('gives access to active/completed enrollments in free courses', () => {
      expect(enrollmentGrantsAccess({ status: 'active' }, free)).toBe(true);
      expect(enrollmentGrantsAccess({ status: 'completed' }, free)).toBe(true);
    });

    it('denies dropped or pending enrollments', () => {
      expect(enrollmentGrantsAccess({ status: 'dropped' }, free)).toBe(false);
      expect(enrollmentGrantsAccess({ status: 'pending', paymentStatus: 'paid' }, paid)).toBe(false);
      expect(enrollmentGrantsAccess(null, free)).toBe(false);
    });

    it('requires payment for paid courses bought through checkout', () => {
      expect(
        enrollmentGrantsAccess({ status: 'active', paymentStatus: 'pending', source: EnrollmentSource.CHECKOUT }, paid),
      ).toBe(false);
      expect(
        enrollmentGrantsAccess({ status: 'active', paymentStatus: 'paid', source: EnrollmentSource.CHECKOUT }, paid),
      ).toBe(true);
    });

    it('keeps admin-created and legacy enrollments working', () => {
      expect(enrollmentGrantsAccess({ status: 'active', paymentStatus: 'pending', source: EnrollmentSource.ADMIN }, paid)).toBe(true);
      expect(enrollmentGrantsAccess({ status: 'active', paymentStatus: 'pending' }, paid)).toBe(true);
    });
  });

  describe('canReadEnrollment / isEnrollmentOwner', () => {
    const enrollment = { studentId: student._id };
    const course = { instructorId: instructor._id };

    it('allows the owner, admins and the course instructor', () => {
      expect(canReadEnrollment(student, enrollment, course)).toBe(true);
      expect(canReadEnrollment(admin, enrollment, course)).toBe(true);
      expect(canReadEnrollment(instructor, enrollment, course)).toBe(true);
    });

    it('denies other students and other instructors', () => {
      expect(canReadEnrollment(otherStudent, enrollment, course)).toBe(false);
      expect(canReadEnrollment(otherInstructor, enrollment, course)).toBe(false);
    });

    it('treats only the enrolled student as owner', () => {
      expect(isEnrollmentOwner(student, enrollment)).toBe(true);
      expect(isEnrollmentOwner(admin, enrollment)).toBe(false);
      expect(isEnrollmentOwner(otherStudent, enrollment)).toBe(false);
    });
  });

  describe('toLessonPreview', () => {
    it('removes paid content and marks the lesson locked', () => {
      const lesson = {
        _id: 'l1',
        title: 'Intro',
        type: 'video',
        videoUrl: 'https://cdn/secret.mp4',
        content: 'secret text',
        quiz: [{ q: 1 }],
        isFree: false,
        order: 2,
      };
      const preview = toLessonPreview(lesson);
      expect(preview).toEqual({ _id: 'l1', title: 'Intro', type: 'video', isFree: false, order: 2, locked: true });
      expect(preview.videoUrl).toBeUndefined();
      expect(preview.content).toBeUndefined();
    });

    it('works with mongoose documents', () => {
      const doc = { toObject: () => ({ _id: 'l2', title: 'T', videoUrl: 'x' }) };
      expect(toLessonPreview(doc)).toEqual({ _id: 'l2', title: 'T', locked: true });
    });
  });
});
