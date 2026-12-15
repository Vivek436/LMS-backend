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
  ForbiddenException,
} from "@nestjs/common";
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiBearerAuth,
} from "@nestjs/swagger";
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { StudentsService } from "./students.service";
import {
  CreateStudentDto,
  GetStudentsQueryDto,
  UpdateStudentDto,
} from "./dto/student.dto";

@ApiTags("Students")
@Controller("students")
@ApiBearerAuth()
export class StudentsController {
  constructor(private readonly studentsService: StudentsService) { }

  /** Self, admin, or an instructor (instructors see student lists for their courses). */
  private static assertCanView(user: any, id: string) {
    if (user?.role === 'admin' || user?.role === 'instructor') return;
    if (String(user?._id) !== String(id)) {
      throw new ForbiddenException('You can only view your own profile');
    }
  }

  // Public sign-up goes through POST /auth/register. This route is for admins
  // adding a student; the student gets an email link to set their password.
  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: "Admin: add a student (they set their password from an emailed link)" })
  @ApiResponse({ status: 201, description: "Student created" })
  @ApiResponse({ status: 409, description: "Email already exists" })
  create(@Body() dto: CreateStudentDto) {
    return this.studentsService.create(dto);
  }

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'instructor')
  @ApiOperation({ summary: "Saare students list karo (pagination + filters)" })
  @ApiQuery({
    name: "status",
    required: false,
    enum: ["active", "inactive", "suspended"],
  })
  @ApiQuery({ name: "city", required: false })
  @ApiQuery({ name: "role", required: false, enum: ["student", "instructor", "admin"] })
  findAll(@Query() query: GetStudentsQueryDto & { role?: string }, @CurrentUser() user: any) {
    // Instructors may only list students, not other staff accounts.
    if (user?.role !== 'admin') query.role = 'student';
    return this.studentsService.findAll(query);
  }

  @Get(":id")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "ID se ek student dhundo" })
  @ApiParam({ name: "id", type: "string" })
  findOne(@Param("id") id: string, @CurrentUser() user: any) {
    StudentsController.assertCanView(user, id);
    return this.studentsService.findOne(id);
  }

  @Get(":id/stats")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Student ka dashboard stats" })
  @ApiParam({ name: "id", type: "string" })
  getStats(@Param("id") id: string, @CurrentUser() user: any) {
    StudentsController.assertCanView(user, id);
    return this.studentsService.getStudentStats(id);
  }

  @Patch(":id")
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: "Profile update (self or admin; only admins change status)" })
  @ApiParam({ name: "id", type: "string" })
  update(@Param("id") id: string, @Body() dto: UpdateStudentDto, @CurrentUser() user: any) {
    const isAdmin = user?.role === 'admin';
    if (!isAdmin && String(user?._id) !== String(id)) {
      throw new ForbiddenException('You can only update your own profile');
    }
    if (!isAdmin && dto.status !== undefined) {
      throw new ForbiddenException('Only an admin can change account status');
    }
    return this.studentsService.update(id, dto);
  }

  @Patch(":id/suspend")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: "Student account suspend karo" })
  @ApiParam({ name: "id", type: "string" })
  suspend(@Param("id") id: string, @CurrentUser() user: any) {
    if (String(user?._id) === String(id)) {
      throw new ForbiddenException('You cannot suspend your own account');
    }
    return this.studentsService.suspend(id);
  }

  @Patch(":id/activate")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiOperation({ summary: "Student account activate karo" })
  @ApiParam({ name: "id", type: "string" })
  activate(@Param("id") id: string) {
    return this.studentsService.activate(id);
  }

  @Delete(":id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Student delete karo (admin only)" })
  @ApiParam({ name: "id", type: "string" })
  @ApiResponse({
    status: 400,
    description: "Cannot delete - has active enrollments",
  })
  remove(@Param("id") id: string, @CurrentUser() user: any) {
    if (String(user?._id) === String(id)) {
      throw new ForbiddenException('You cannot delete your own account');
    }
    return this.studentsService.remove(id);
  }
}
