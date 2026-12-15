import { IsNotEmpty, IsMongoId, IsOptional, IsDateString, IsEnum, IsNumber, Min, Max } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum LessonProgressStatus {
    NOT_STARTED = 'not-started',
    IN_PROGRESS = 'in-progress',
    COMPLETED = 'completed',
}

const MAX_SECONDS = 24 * 60 * 60;

export class CreateLessonProgressDto {
    /** Ignored for students: the logged-in student is always used. */
    @ApiPropertyOptional({ description: 'Student MongoDB ID (admins only)' })
    @IsOptional()
    @IsMongoId()
    studentId?: string;

    @ApiProperty({ description: 'Lesson MongoDB ID' })
    @IsNotEmpty()
    @IsMongoId()
    lessonId: string;

    @ApiProperty({ description: 'Enrollment MongoDB ID' })
    @IsNotEmpty()
    @IsMongoId()
    enrollmentId: string;

    @ApiPropertyOptional({ enum: LessonProgressStatus, default: LessonProgressStatus.IN_PROGRESS })
    @IsOptional()
    @IsEnum(LessonProgressStatus)
    status?: LessonProgressStatus;

    @ApiPropertyOptional({ description: 'Video position in seconds' })
    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(MAX_SECONDS)
    lastPosition?: number;
}

export class UpdateLessonProgressDto {
    @ApiPropertyOptional({ enum: LessonProgressStatus })
    @IsOptional()
    @IsEnum(LessonProgressStatus)
    status?: LessonProgressStatus;

    @ApiPropertyOptional({ example: '2026-04-20T12:00:00Z' })
    @IsOptional()
    @IsDateString()
    completedAt?: string;

    @ApiPropertyOptional({ description: 'Video position in seconds (for resume)' })
    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(MAX_SECONDS)
    lastPosition?: number;

    @ApiPropertyOptional({ description: 'Total seconds watched' })
    @IsOptional()
    @IsNumber()
    @Min(0)
    @Max(MAX_SECONDS)
    watchedDuration?: number;
}
