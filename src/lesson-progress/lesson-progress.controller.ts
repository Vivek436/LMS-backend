import { Controller, Get, Post, Patch, Body, Param, Query, UseGuards, ForbiddenException, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AccessService } from '../common/access/access.service';
import { sameId } from '../common/access/access.rules';
import { LessonProgressService } from './lesson-progress.service';
import { CreateLessonProgressDto, UpdateLessonProgressDto } from './dto/lesson-progress.dto';
import { LessonProgressStatus } from './entities/lesson-progress.entity';

@ApiTags('Lesson Progress')
@Controller('lesson-progress')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class LessonProgressController {
    constructor(
        private readonly lessonProgressService: LessonProgressService,
        private readonly access: AccessService,
    ) { }

    /** Students record progress only on their own enrollment, for lessons of that course. */
    @Post()
    @ApiOperation({ summary: 'Create (or return existing) lesson progress' })
    async create(@Body() dto: CreateLessonProgressDto, @CurrentUser() user: any) {
        const enrollment = await this.access.assertOwnsEnrollment(user, dto.enrollmentId);

        const lessonCourseId = await this.access.courseIdForLesson(dto.lessonId);
        if (!sameId(lessonCourseId, enrollment.courseId)) {
            throw new BadRequestException('This lesson is not part of the enrolled course');
        }
        if (user.role === 'student' && !(await this.access.hasContentAccess(user, enrollment.courseId))) {
            throw new ForbiddenException('Complete the payment to access this course');
        }

        return this.lessonProgressService.create({ ...dto, studentId: enrollment.studentId.toString() });
    }

    @Get('enrollment/:enrollmentId')
    @ApiOperation({ summary: 'Progress for an enrollment' })
    async findByEnrollment(@Param('enrollmentId') enrollmentId: string, @CurrentUser() user: any) {
        await this.access.assertCanReadEnrollment(user, enrollmentId);
        return this.lessonProgressService.findByEnrollment(enrollmentId);
    }

    @Get('student/:studentId')
    @ApiOperation({ summary: 'Progress for a student (self or admin)' })
    findByStudent(@Param('studentId') studentId: string, @CurrentUser() user: any) {
        this.access.assertSelfOrAdmin(user, studentId);
        return this.lessonProgressService.findByStudent(studentId);
    }

    @Get('stats/:enrollmentId')
    @ApiOperation({ summary: 'Progress stats for an enrollment' })
    async getStats(@Param('enrollmentId') enrollmentId: string, @CurrentUser() user: any) {
        await this.access.assertCanReadEnrollment(user, enrollmentId);
        return this.lessonProgressService.getStats(enrollmentId);
    }

    /**
     * With studentId & lessonId: that one record (self or admin).
     * Without: admins get all progress records (used by the admin Progress page).
     */
    @Get()
    @ApiOperation({ summary: 'Progress by student and lesson, or all (admin)' })
    findByStudentAndLesson(
        @CurrentUser() user: any,
        @Query('studentId') studentId?: string,
        @Query('lessonId') lessonId?: string,
    ) {
        if (!studentId && !lessonId) {
            if (user.role !== 'admin') throw new ForbiddenException('Only admins can list all progress');
            return this.lessonProgressService.findAll();
        }
        this.access.assertSelfOrAdmin(user, studentId);
        return this.lessonProgressService.findByStudentAndLesson(studentId!, lessonId!);
    }

    @Patch(':id/complete')
    @ApiOperation({ summary: 'Mark lesson progress as complete' })
    async markComplete(@Param('id') id: string, @CurrentUser() user: any) {
        await this.assertOwnsProgress(id, user);
        return this.lessonProgressService.updateById(id, { status: LessonProgressStatus.COMPLETED });
    }

    @Patch(':id')
    @ApiOperation({ summary: 'Update lesson progress (status, video position)' })
    async updateById(@Param('id') id: string, @Body() dto: UpdateLessonProgressDto, @CurrentUser() user: any) {
        await this.assertOwnsProgress(id, user);
        return this.lessonProgressService.updateById(id, dto);
    }

    @Patch()
    @ApiOperation({ summary: 'Update lesson progress by student and lesson' })
    update(
        @CurrentUser() user: any,
        @Query('studentId') studentId: string,
        @Query('lessonId') lessonId: string,
        @Body() dto: UpdateLessonProgressDto,
    ) {
        this.access.assertSelfOrAdmin(user, studentId);
        return this.lessonProgressService.update(studentId, lessonId, dto);
    }

    private async assertOwnsProgress(progressId: string, user: any) {
        const progress = await this.lessonProgressService.findById(progressId);
        this.access.assertSelfOrAdmin(user, progress.studentId, 'This progress record belongs to another student');
        return progress;
    }
}
