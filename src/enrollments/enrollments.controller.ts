import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AccessService } from '../common/access/access.service';
import { EnrollmentsService } from './enrollments.service';
import {
  CreateEnrollmentDto,
  UpdateProgressDto,
  SubmitReviewDto,
  UpdatePaymentDto,
  UpdateEnrollmentStatusDto,
  UpdateEnrollmentDto,
} from './dto/enrollment.dto';
import { PaginationDto } from '../common/dto/pagination.dto';

@ApiTags('Enrollments')
@Controller('enrollments')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class EnrollmentsController {
  constructor(
    private readonly enrollmentsService: EnrollmentsService,
    private readonly access: AccessService,
  ) { }

  @Post()
  @UseGuards(RolesGuard)
  @Roles('admin', 'student')
  @ApiOperation({ summary: 'Enroll in a course. Admin: any student/course. Student: only themselves, only free courses.' })
  @ApiResponse({ status: 201, description: 'Enrollment created successfully' })
  @ApiResponse({ status: 409, description: 'Already enrolled' })
  @ApiResponse({ status: 400, description: 'Course not published, student not active, or paid course (use checkout)' })
  create(@Body() dto: CreateEnrollmentDto, @CurrentUser() user: any) {
    return this.enrollmentsService.createForUser(dto, user);
  }

  @Get()
  @UseGuards(RolesGuard)
  @Roles('admin', 'instructor')
  @ApiOperation({ summary: 'List enrollments (instructors see only their own courses)' })
  @ApiQuery({ name: 'studentId', required: false, description: 'Filter by student MongoDB ID' })
  @ApiQuery({ name: 'courseId', required: false, description: 'Filter by course MongoDB ID' })
  @ApiQuery({ name: 'status', required: false, enum: ['active', 'completed', 'dropped', 'suspended'] })
  @ApiQuery({ name: 'paymentStatus', required: false, enum: ['pending', 'paid', 'refunded', 'failed'] })
  @ApiQuery({ name: 'search', required: false, description: 'Student name/email or course title' })
  async findAll(
    @CurrentUser() user: any,
    @Query() paginationDto: PaginationDto,
    @Query('studentId') studentId?: string,
    @Query('courseId') courseId?: string,
    @Query('status') status?: string,
    @Query('paymentStatus') paymentStatus?: string,
    @Query('search') search?: string,
  ) {
    const restrictToCourseIds = user.role === 'instructor' ? await this.access.instructorCourseIds(user) : undefined;
    return this.enrollmentsService.findAll({
      ...paginationDto,
      studentId,
      courseId,
      status,
      paymentStatus,
      search,
      restrictToCourseIds,
    });
  }

  @Get('stats')
  @UseGuards(RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: 'Overall enrollment statistics' })
  getStats() {
    return this.enrollmentsService.getOverallStats();
  }

  @Get('instructor/analytics')
  @UseGuards(RolesGuard)
  @Roles('instructor', 'admin')
  @ApiOperation({ summary: 'Per-course numbers for the logged-in instructor' })
  async instructorAnalytics(@CurrentUser() user: any) {
    const courseIds = await this.access.instructorCourseIds(user);
    return this.enrollmentsService.getCourseAnalytics(courseIds);
  }

  @Get('ratings/summary')
  @ApiOperation({ summary: 'Average rating and review count per course' })
  ratingsSummary() {
    return this.enrollmentsService.getRatingsSummary();
  }

  @Get('course/:courseId/reviews')
  @ApiOperation({ summary: 'Published reviews for a course' })
  @ApiParam({ name: 'courseId', type: 'string' })
  courseReviews(@Param('courseId') courseId: string) {
    return this.enrollmentsService.getCourseReviews(courseId);
  }

  @Get('student/:studentId')
  @ApiOperation({ summary: "A student's enrollments (the student themselves, or an admin)" })
  @ApiParam({ name: 'studentId', type: 'string', description: 'Student MongoDB ID' })
  getByStudent(@Param('studentId') studentId: string, @CurrentUser() user: any) {
    this.access.assertSelfOrAdmin(user, studentId, 'You can only view your own enrollments');
    return this.enrollmentsService.findAll({ studentId, limit: 200 });
  }

  @Get(':id')
  @ApiOperation({ summary: 'One enrollment (student owner, course instructor, or admin)' })
  @ApiParam({ name: 'id', type: 'string', description: 'Enrollment MongoDB ID' })
  async findOne(@Param('id') id: string, @CurrentUser() user: any) {
    await this.access.assertCanReadEnrollment(user, id);
    return this.enrollmentsService.findOneWithAccess(id);
  }

  @Patch(':id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: 'General update (admin only)' })
  @ApiParam({ name: 'id', type: 'string', description: 'Enrollment MongoDB ID' })
  update(@Param('id') id: string, @Body() dto: UpdateEnrollmentDto) {
    return this.enrollmentsService.update(id, dto);
  }

  @Patch(':id/progress')
  @ApiOperation({ summary: 'Recalculate progress from completed lessons (owner or admin)' })
  @ApiParam({ name: 'id', type: 'string' })
  async updateProgress(@Param('id') id: string, @Body() dto: UpdateProgressDto, @CurrentUser() user: any) {
    await this.access.assertOwnsEnrollment(user, id);
    return this.enrollmentsService.updateProgress(id, dto);
  }

  @Patch(':id/review')
  @ApiOperation({ summary: 'Rate and review a completed course (enrolled student only)' })
  @ApiParam({ name: 'id', type: 'string' })
  async submitReview(@Param('id') id: string, @Body() dto: SubmitReviewDto, @CurrentUser() user: any) {
    await this.access.assertOwnsEnrollment(user, id, { allowAdmin: false });
    return this.enrollmentsService.submitReview(id, dto);
  }

  @Patch(':id/payment')
  @UseGuards(RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: 'Update payment status (admin only)' })
  @ApiParam({ name: 'id', type: 'string' })
  updatePayment(@Param('id') id: string, @Body() dto: UpdatePaymentDto) {
    return this.enrollmentsService.updatePayment(id, dto);
  }

  @Patch(':id/status')
  @UseGuards(RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: 'Change enrollment status, e.g. drop/suspend (admin only)' })
  @ApiParam({ name: 'id', type: 'string' })
  updateStatus(@Param('id') id: string, @Body() dto: UpdateEnrollmentStatusDto) {
    return this.enrollmentsService.updateStatus(id, dto);
  }

  @Post(':id/certificate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Issue (or fetch) the completion certificate (owner or admin)' })
  @ApiParam({ name: 'id', type: 'string' })
  async issueCertificate(@Param('id') id: string, @CurrentUser() user: any) {
    await this.access.assertOwnsEnrollment(user, id);
    return this.enrollmentsService.issueCertificate(id);
  }

  @Delete(':id')
  @UseGuards(RolesGuard)
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete an enrollment record (admin only)' })
  @ApiParam({ name: 'id', type: 'string' })
  remove(@Param('id') id: string) {
    return this.enrollmentsService.remove(id);
  }
}
