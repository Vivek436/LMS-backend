import { Connection, Types } from 'mongoose';
import { idOf } from '../access/access.rules';

/**
 * An id in both forms it can be stored in. Records in this database keep some
 * references as strings (sections.courseId, lessons.sectionId,
 * lessonprogresses.enrollmentId) and others as ObjectIds, so raw queries must
 * match either form.
 */
export function idForms(value: any): any[] {
  const s = idOf(value);
  if (!s) return [];
  return /^[0-9a-fA-F]{24}$/.test(s) ? [new Types.ObjectId(s), s] : [s];
}

export interface CourseProgress {
  totalLessons: number;
  completedLessons: number;
  percent: number;
  /** Every lesson of the course is completed (and the course has lessons). */
  isComplete: boolean;
}

/** IDs (as strings) of every lesson in the course. */
export async function lessonIdsOfCourse(db: Connection, courseId: any): Promise<string[]> {
  const sections = await db
    .collection('sections')
    .find({ courseId: { $in: idForms(courseId) } }, { projection: { _id: 1 } })
    .toArray();
  if (sections.length === 0) return [];

  const lessons = await db
    .collection('lessons')
    .find({ sectionId: { $in: sections.flatMap((s) => idForms(s._id)) } }, { projection: { _id: 1 } })
    .toArray();
  return lessons.map((l) => String(l._id));
}

/**
 * Live progress of one enrollment: completed lessons that still belong to the
 * course, out of all lessons the course has now. A course with no lessons is
 * never complete.
 */
export async function computeCourseProgress(db: Connection, courseId: any, enrollmentId: any): Promise<CourseProgress> {
  const lessonIds = await lessonIdsOfCourse(db, courseId);
  const totalLessons = lessonIds.length;
  if (totalLessons === 0) {
    return { totalLessons: 0, completedLessons: 0, percent: 0, isComplete: false };
  }

  const done = await db.collection('lessonprogresses').distinct('lessonId', {
    enrollmentId: { $in: idForms(enrollmentId) },
    lessonId: { $in: lessonIds.flatMap(idForms) },
    $or: [{ status: 'completed' }, { isCompleted: true }],
  });
  const completedLessons = new Set(done.map((id: any) => String(id))).size;
  const isComplete = completedLessons >= totalLessons;

  return {
    totalLessons,
    completedLessons,
    // 199/200 must not round up to 100%
    percent: isComplete ? 100 : Math.min(99, Math.round((completedLessons / totalLessons) * 100)),
    isComplete,
  };
}
