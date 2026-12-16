import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { LessonProgress, LessonProgressStatus } from './entities/lesson-progress.entity';
import { CreateLessonProgressDto, UpdateLessonProgressDto } from './dto/lesson-progress.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { computeCourseProgress } from '../common/progress/course-progress';

@Injectable()
export class LessonProgressService {
    constructor(
        @InjectModel(LessonProgress.name)
        private lessonProgressModel: Model<LessonProgress>,
        private readonly notifications: NotificationsService,
    ) { }

    async findById(id: string) {
        if (!Types.ObjectId.isValid(id)) throw new NotFoundException('Progress not found');
        const progress = await this.lessonProgressModel.findById(id);
        if (!progress) throw new NotFoundException('Progress not found');
        return progress;
    }

    /** Admin overview: every progress record with student and lesson names. */
    async findAll() {
        return this.lessonProgressModel
            .find()
            .populate('studentId', 'firstName lastName email')
            .populate('lessonId', 'title sectionId')
            .sort({ updatedAt: -1 })
            .limit(1000)
            .exec();
    }

    async create(dto: CreateLessonProgressDto & { studentId: string }) {
        const existing = await this.lessonProgressModel.findOne({
            studentId: dto.studentId,
            lessonId: dto.lessonId,
        });

        if (existing) {
            // Allow "create" to also complete an existing record (the player does this)
            if (dto.status === LessonProgressStatus.COMPLETED && existing.status !== LessonProgressStatus.COMPLETED) {
                return this.updateById(existing._id.toString(), { status: dto.status as any });
            }
            if (dto.lastPosition !== undefined) {
                existing.lastPosition = dto.lastPosition;
                await existing.save();
            }
            return existing;
        }

        const progress = new this.lessonProgressModel(dto);
        if (dto.status === LessonProgressStatus.COMPLETED) {
            progress.isCompleted = true;
            progress.completedAt = new Date();
        }
        const saved = await progress.save();

        // Update enrollment progress if status is completed
        if (dto.status === LessonProgressStatus.COMPLETED) {
            await this.updateEnrollmentProgress(dto.enrollmentId);
        }

        return saved;
    }

    async findByEnrollment(enrollmentId: string) {
        const results = await this.lessonProgressModel
            .find({ enrollmentId })
            .populate('lessonId')
            .exec();
        return results;
    }

    async findByStudent(studentId: string) {
        const results = await this.lessonProgressModel
            .find({ studentId })
            .populate('lessonId')
            .exec();
        return results;
    }

    async findByStudentAndLesson(studentId: string, lessonId: string) {
        return this.lessonProgressModel.findOne({ studentId, lessonId });
    }

    async update(studentId: string, lessonId: string, dto: UpdateLessonProgressDto) {
        const progress = await this.lessonProgressModel.findOne({
            studentId,
            lessonId,
        });

        if (!progress) {
            throw new NotFoundException('Progress not found');
        }

        // Update status and set isCompleted flag
        if (dto.status === LessonProgressStatus.COMPLETED) {
            progress.isCompleted = true;
            if (!progress.completedAt) {
                progress.completedAt = dto.completedAt ? new Date(dto.completedAt) : new Date();
            }
        }

        Object.assign(progress, dto);
        return progress.save();
    }

    async updateById(id: string, dto: UpdateLessonProgressDto) {
        const progress = await this.findById(id);
        const statusChanged = dto.status !== undefined && dto.status !== (progress.status as any);

        // Update status and set isCompleted flag
        if (dto.status === LessonProgressStatus.COMPLETED) {
            progress.isCompleted = true;
            if (!progress.completedAt) {
                progress.completedAt = dto.completedAt ? new Date(dto.completedAt) : new Date();
            }
        }
        // Never move a completed lesson back to "in progress" just because the video was replayed
        if (progress.status === LessonProgressStatus.COMPLETED && dto.status && dto.status !== LessonProgressStatus.COMPLETED) {
            delete dto.status;
        }
        if (dto.watchedDuration !== undefined) {
            dto.watchedDuration = Math.max(progress.watchedDuration || 0, dto.watchedDuration);
        }

        Object.assign(progress, dto);
        const saved = await progress.save();

        // Recalculate the enrollment only when completion changed
        // (position saves happen every few seconds and don't affect it)
        if (statusChanged) {
            await this.updateEnrollmentProgress(progress.enrollmentId.toString());
        }

        return saved;
    }

    private async updateEnrollmentProgress(enrollmentId: string) {
        try {
            const db = this.lessonProgressModel.db;
            const enrollmentObjId = new (require('mongoose').Types.ObjectId)(enrollmentId);

            // Fetch enrollment
            const enrollment = await db.collection('enrollments').findOne({ _id: enrollmentObjId });

            if (!enrollment?.courseId) return;

            // Live count: completed lessons of this course out of ALL its lessons right now.
            // (Never falls back to "number of progress records": that made 1 completed
            // lesson look like 1/1 = 100% when the lesson lookup found nothing.)
            const { percent: percentage, completedLessons: completed, isComplete } =
                await computeCourseProgress(db, enrollment.courseId, enrollmentObjId);

            const updateFields: any = {
                progressPercent: percentage,
                lessonsCompleted: completed,
            };

            if (isComplete && enrollment.status === 'active') {
                updateFields.status = 'completed';
                if (!enrollment?.completedAt) {
                    updateFields.completedAt = new Date();
                }
            } else if (!isComplete && enrollment?.status === 'completed') {
                // Instructor added new lessons — reopen the enrollment
                updateFields.status = 'active';
                updateFields.completedAt = null;
            }

            await db.collection('enrollments').updateOne(
                { _id: enrollmentObjId },
                { $set: updateFields },
            );

            // First time the course reaches 100% → tell the student (and instructor)
            if (isComplete && enrollment.status === 'active') {
                const [course, student] = await Promise.all([
                    db.collection('courses').findOne({ _id: enrollment.courseId }, { projection: { title: 1, instructorId: 1 } }),
                    db.collection('students').findOne({ _id: enrollment.studentId }, { projection: { firstName: 1, lastName: 1 } }),
                ]);
                await db.collection('students').updateOne({ _id: enrollment.studentId }, { $inc: { totalCoursesCompleted: 1 } });
                await this.notifications.notifyCourseCompleted({
                    studentId: enrollment.studentId,
                    instructorId: course?.instructorId,
                    enrollmentId: enrollmentObjId,
                    studentName: student ? `${student.firstName} ${student.lastName}` : undefined,
                    courseTitle: course?.title || 'your course',
                });
            }
        } catch (error) {
            // Silent fail — progress will be corrected on next interaction
        }
    }

    /** total = lessons in the course (not just the ones the student has opened). */
    async getStats(enrollmentId: string) {
        if (!Types.ObjectId.isValid(enrollmentId)) throw new NotFoundException('Enrollment not found');
        const db = this.lessonProgressModel.db;
        const enrollment = await db.collection('enrollments').findOne(
            { _id: new Types.ObjectId(enrollmentId) },
            { projection: { courseId: 1 } },
        );
        if (!enrollment) throw new NotFoundException('Enrollment not found');

        const progress = await computeCourseProgress(db, enrollment.courseId, enrollmentId);
        return {
            total: progress.totalLessons,
            completed: progress.completedLessons,
            percentage: progress.percent,
            isComplete: progress.isComplete,
        };
    }
}
