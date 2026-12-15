import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Course, CourseSchema } from '../../courses/entities/course.entity';
import { Section, SectionSchema } from '../../sections/entities/section.entity';
import { Lesson, LessonSchema } from '../../lessons/entities/lesson.entity';
import { Enrollment, EnrollmentSchema } from '../../enrollments/entities/enrollment.entity';
import { AccessService } from './access.service';

/** Global so every feature module can inject AccessService without extra wiring. */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Course.name, schema: CourseSchema },
      { name: Section.name, schema: SectionSchema },
      { name: Lesson.name, schema: LessonSchema },
      { name: Enrollment.name, schema: EnrollmentSchema },
    ]),
  ],
  providers: [AccessService],
  exports: [AccessService],
})
export class AccessModule {}
