import {
    Controller,
    Get,
    Post,
    Patch,
    Delete,
    Body,
    Param,
    UseInterceptors,
    UploadedFile,
    Res,
    UseGuards,
    BadRequestException,
    ForbiddenException,
    NotFoundException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiConsumes, ApiBearerAuth } from '@nestjs/swagger';
import { ResourcesService } from './resources.service';
import { CreateResourceDto, UpdateResourceDto } from './dto/resource.dto';
import { cloudinaryStorage } from '../config/cloudinary.config';
import { diskStorage } from 'multer';
import { extname, join, resolve, sep } from 'path';
import { randomBytes } from 'crypto';
import { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AccessService } from '../common/access/access.service';
import { idOf } from '../common/access/access.rules';

/** File types instructors may attach to lessons. */
const ALLOWED_UPLOAD = /\.(pdf|docx?|xlsx?|pptx?|txt|csv|zip|png|jpe?g|gif|webp|mp4|webm|mp3)$/i;

@ApiTags('Resources')
@Controller('resources')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ResourcesController {
    constructor(
        private readonly resourcesService: ResourcesService,
        private readonly access: AccessService,
    ) { }

    /** Students may read a lesson's resources only if they can open the course. */
    private async assertCanReadLesson(user: any, lessonId: any) {
        const courseId = await this.access.courseIdForLesson(lessonId);
        if (!(await this.access.hasContentAccess(user, courseId))) {
            throw new ForbiddenException('Enroll in this course to access its resources');
        }
    }

    @Get()
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Get all resources' })
    findAll() {
        return this.resourcesService.findAll();
    }

    @Post()
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Create new resource (for a lesson you manage)' })
    async create(@Body() dto: CreateResourceDto, @CurrentUser() user: any) {
        await this.access.assertCanManageLesson(user, (dto as any).lessonId);
        return this.resourcesService.create(dto);
    }

    @Post('upload')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Upload file' })
    @ApiConsumes('multipart/form-data')
    @UseInterceptors(
        FileInterceptor('file', {
            storage: process.env.CLOUDINARY_CLOUD_NAME &&
                process.env.CLOUDINARY_CLOUD_NAME !== 'your_cloud_name_here'
                ? cloudinaryStorage
                : diskStorage({
                    destination: './uploads',
                    filename: (_req, file, cb) => {
                        cb(null, `${randomBytes(16).toString('hex')}${extname(file.originalname).toLowerCase()}`);
                    },
                }),
            fileFilter: (_req, file, cb) => {
                if (!ALLOWED_UPLOAD.test(file.originalname)) {
                    return cb(new BadRequestException('This file type is not allowed'), false);
                }
                cb(null, true);
            },
            limits: { fileSize: 100 * 1024 * 1024 }, // 100MB
        }),
    )
    uploadFile(@UploadedFile() file: Express.Multer.File) {
        if (!file) {
            throw new BadRequestException('No file uploaded');
        }

        const isCloudinary = file.path && file.path.startsWith('http');

        return {
            url: isCloudinary ? file.path : `/uploads/${file.filename}`,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype,
        };
    }

    @Get('lesson/:lessonId')
    @ApiOperation({ summary: 'Get all resources for a lesson' })
    async findByLesson(@Param('lessonId') lessonId: string, @CurrentUser() user: any) {
        await this.assertCanReadLesson(user, lessonId);
        return this.resourcesService.findByLesson(lessonId);
    }

    @Get(':id/download')
    @ApiOperation({ summary: 'Download resource file' })
    async downloadFile(@Param('id') id: string, @CurrentUser() user: any, @Res() res: Response) {
        const resource = await this.resourcesService.findOne(id);
        await this.assertCanReadLesson(user, resource.lessonId);

        if (!resource.url) {
            throw new NotFoundException('No file attached to this resource');
        }

        if (resource.url.startsWith('/uploads/')) {
            // Resolve inside the uploads folder only (blocks ../ path tricks)
            const uploadsRoot = resolve(join(__dirname, '..', '..', 'uploads'));
            const filePath = resolve(join(__dirname, '..', '..', resource.url));
            if (!filePath.startsWith(uploadsRoot + sep)) {
                throw new BadRequestException('Invalid file path');
            }
            return res.download(filePath, resource.fileName || resource.title);
        }
        return res.redirect(resource.url);
    }

    @Get(':id')
    @ApiOperation({ summary: 'Get resource by ID' })
    async findOne(@Param('id') id: string, @CurrentUser() user: any) {
        const resource = await this.resourcesService.findOne(id);
        await this.assertCanReadLesson(user, resource.lessonId);
        return resource;
    }

    @Patch(':id')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Update resource' })
    async update(@Param('id') id: string, @Body() dto: UpdateResourceDto, @CurrentUser() user: any) {
        const resource = await this.resourcesService.findOne(id);
        await this.access.assertCanManageLesson(user, resource.lessonId);
        if ((dto as any).lessonId && idOf((dto as any).lessonId) !== idOf(resource.lessonId)) {
            await this.access.assertCanManageLesson(user, (dto as any).lessonId);
        }
        return this.resourcesService.update(id, dto);
    }

    @Delete(':id')
    @UseGuards(RolesGuard)
    @Roles('admin', 'instructor')
    @ApiOperation({ summary: 'Delete resource' })
    async remove(@Param('id') id: string, @CurrentUser() user: any) {
        const resource = await this.resourcesService.findOne(id);
        await this.access.assertCanManageLesson(user, resource.lessonId);
        return this.resourcesService.remove(id);
    }
}
