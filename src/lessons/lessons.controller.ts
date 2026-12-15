import {
    Controller,
    Get,
    Post,
    Patch,
    Delete,
    Body,
    Param,
    Query,
    UploadedFile,
    UseInterceptors,
    BadRequestException,
    UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { v4 as uuidv4 } from 'uuid';
import { cloudinaryStorage } from '../config/cloudinary.config';
import { ApiTags, ApiOperation, ApiQuery, ApiConsumes, ApiBody, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AccessService } from '../common/access/access.service';
import { idOf, isAdmin, toLessonPreview } from '../common/access/access.rules';
import { LessonsService } from './lessons.service';
import { CreateLessonDto, UpdateLessonDto } from './dto/lesson.dto';

@ApiTags('Lessons')
@Controller('lessons')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class LessonsController {
    constructor(
        private readonly lessonsService: LessonsService,
        private readonly access: AccessService,
    ) { }

    /**
     * Full lessons for people with access to the course (enrolled & paid students,
     * the course's instructor, admins). Everyone else gets a preview without the
     * video / text / quiz, unless the lesson is marked as a free preview.
     */
    private async present(user: any, lessons: any[]) {
        if (isAdmin(user)) return lessons;
        const accessByCourse = new Map<string, boolean>();
        const courseBySection = new Map<string, string>();

        const result = [];
        for (const lesson of lessons) {
            if (lesson.isFree) {
                result.push(lesson);
                continue;
            }
            const section: any = lesson.sectionId;
            const sectionId = idOf(section)!;
            let courseId = section && typeof section === 'object' && section.courseId ? idOf(section.courseId)! : courseBySection.get(sectionId);
            if (!courseId) {
                courseId = await this.access.courseIdForSection(sectionId);
                courseBySection.set(sectionId, courseId);
            }
            if (!accessByCourse.has(courseId)) {
                accessByCourse.set(courseId, await this.access.hasContentAccess(user, courseId));
            }
            result.push(accessByCourse.get(courseId) ? lesson : toLessonPreview(lesson));
        }
        return result;
    }

    @Post()
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Create new lesson (in a course you manage)' })
    async create(@Body() dto: CreateLessonDto, @CurrentUser() user: any) {
        await this.access.assertCanManageSection(user, dto.sectionId);
        return this.lessonsService.create(dto);
    }

    // Static POST routes must come before dynamic :id routes
    @Post('reorder')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Reorder lessons' })
    async reorder(@Body() body: { sectionId: string; lessonIds: string[] }, @CurrentUser() user: any) {
        await this.access.assertCanManageSection(user, body.sectionId);
        return this.lessonsService.reorder(body.sectionId, body.lessonIds);
    }

    @Get()
    @ApiOperation({ summary: 'Get all lessons, optionally filtered by sectionIds (comma-separated)' })
    @ApiQuery({ name: 'sectionIds', required: false })
    async findAll(@CurrentUser() user: any, @Query('sectionIds') sectionIds?: string) {
        const ids = sectionIds ? sectionIds.split(',').filter(Boolean) : undefined;
        return this.present(user, await this.lessonsService.findAll(ids));
    }

    @Get('section/:sectionId')
    @ApiOperation({ summary: 'Get all lessons for a section' })
    async findBySection(@Param('sectionId') sectionId: string, @CurrentUser() user: any) {
        return this.present(user, await this.lessonsService.findBySection(sectionId));
    }

    @Get(':id')
    @ApiOperation({ summary: 'Get lesson by ID' })
    async findOne(@Param('id') id: string, @CurrentUser() user: any) {
        const [lesson] = await this.present(user, [await this.lessonsService.findOne(id)]);
        return lesson;
    }

    @Patch(':id')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Update lesson' })
    async update(@Param('id') id: string, @Body() dto: UpdateLessonDto, @CurrentUser() user: any) {
        await this.access.assertCanManageLesson(user, id);
        if ((dto as any).sectionId) await this.access.assertCanManageSection(user, (dto as any).sectionId);
        return this.lessonsService.update(id, dto);
    }

    @Post(':id/upload-video')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Upload video file for a lesson' })
    @ApiConsumes('multipart/form-data')
    @ApiBody({
        schema: {
            type: 'object',
            properties: { file: { type: 'string', format: 'binary' } },
        },
    })
    @UseInterceptors(
        FileInterceptor('file', {
            storage: process.env.CLOUDINARY_CLOUD_NAME &&
                process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name_here'
                ? cloudinaryStorage   // Cloudinary for video hosting
                : diskStorage({
                    destination: './uploads/videos',
                    filename: (_req, file, cb) => {
                        cb(null, `video-${uuidv4()}${extname(file.originalname)}`);
                    },
                }),
            fileFilter: (_req, file, cb) => {
                const allowed = /video\/(mp4|webm|ogg|quicktime)/;
                if (!allowed.test(file.mimetype)) {
                    return cb(new BadRequestException('Only MP4, WebM, OGG, or MOV video files are allowed'), false);
                }
                cb(null, true);
            },
            limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
        }),
    )
    async uploadVideo(
        @Param('id') id: string,
        @UploadedFile() file: Express.Multer.File,
        @CurrentUser() user: any,
    ) {
        await this.access.assertCanManageLesson(user, id);
        if (!file) {
            throw new BadRequestException('No video file uploaded');
        }
        // Cloudinary: file.path = full CDN URL
        // diskStorage: file.filename = saved filename
        const isCloudinary = file.path && file.path.startsWith('http');
        const videoUrl = isCloudinary
            ? file.path
            : `/uploads/videos/${file.filename}`;

        const lesson = await this.lessonsService.update(id, { videoUrl });
        return { url: videoUrl, lesson };
    }

    @Delete(':id')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Delete lesson' })
    async remove(@Param('id') id: string, @CurrentUser() user: any) {
        await this.access.assertCanManageLesson(user, id);
        return this.lessonsService.remove(id);
    }

    @Patch('section/:sectionId/reorder')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Reorder lessons by section ID' })
    async reorderSectionLessons(
        @Param('sectionId') sectionId: string,
        @Body() body: { lessonIds?: string[]; lessonOrder?: { lessonId: string; order: number }[] },
        @CurrentUser() user: any,
    ) {
        await this.access.assertCanManageSection(user, sectionId);
        const lessonIds = body.lessonIds || (body.lessonOrder ? body.lessonOrder.map((l) => l.lessonId) : []);
        return this.lessonsService.reorder(sectionId, lessonIds);
    }
}
