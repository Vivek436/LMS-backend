import {
    Controller,
    Get,
    Post,
    Patch,
    Delete,
    Body,
    Param,
    Query,
    UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AccessService } from '../common/access/access.service';
import { SectionsService } from './sections.service';
import { CreateSectionDto, UpdateSectionDto } from './dto/section.dto';

@ApiTags('Sections')
@Controller('sections')
@ApiBearerAuth()
export class SectionsController {
    constructor(
        private readonly sectionsService: SectionsService,
        private readonly access: AccessService,
    ) { }

    @Post()
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Create new section (in a course you manage)' })
    async create(@Body() dto: CreateSectionDto, @CurrentUser() user: any) {
        await this.access.assertCanManageCourse(user, (dto as any).courseId);
        return this.sectionsService.create(dto);
    }

    @Get()
    @UseGuards(JwtAuthGuard)
    @ApiOperation({ summary: 'Get all sections, optionally filtered by instructorId' })
    @ApiQuery({ name: 'instructorId', required: false })
    @ApiQuery({ name: 'courseId', required: false })
    findAll(@Query('instructorId') instructorId?: string, @Query('courseId') courseId?: string) {
        return this.sectionsService.findAll({ instructorId, courseId });
    }

    @Get('course/:courseId')
    @UseGuards(JwtAuthGuard)
    @ApiOperation({ summary: 'Get all sections for a course' })
    findByCourse(@Param('courseId') courseId: string) {
        return this.sectionsService.findByCourse(courseId);
    }

    @Get(':id')
    @UseGuards(JwtAuthGuard)
    @ApiOperation({ summary: 'Get section by ID' })
    findOne(@Param('id') id: string) {
        return this.sectionsService.findOne(id);
    }

    @Patch(':id')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Update section' })
    async update(@Param('id') id: string, @Body() dto: UpdateSectionDto, @CurrentUser() user: any) {
        await this.access.assertCanManageSection(user, id);
        if ((dto as any).courseId) await this.access.assertCanManageCourse(user, (dto as any).courseId);
        return this.sectionsService.update(id, dto);
    }

    @Delete(':id')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Delete section' })
    async remove(@Param('id') id: string, @CurrentUser() user: any) {
        await this.access.assertCanManageSection(user, id);
        return this.sectionsService.remove(id);
    }

    @Post('reorder')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Reorder sections' })
    async reorder(@Body() body: { courseId: string; sectionIds: string[] }, @CurrentUser() user: any) {
        await this.access.assertCanManageCourse(user, body.courseId);
        return this.sectionsService.reorder(body.courseId, body.sectionIds);
    }

    @Patch('course/:courseId/reorder')
    @UseGuards(JwtAuthGuard, RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Reorder sections by course ID' })
    async reorderCourseSections(
        @Param('courseId') courseId: string,
        @Body() body: { sectionIds?: string[]; sectionOrder?: { sectionId: string; order: number }[] },
        @CurrentUser() user: any,
    ) {
        await this.access.assertCanManageCourse(user, courseId);
        const sectionIds = body.sectionIds || (body.sectionOrder ? body.sectionOrder.map((s) => s.sectionId) : []);
        return this.sectionsService.reorder(courseId, sectionIds);
    }
}
