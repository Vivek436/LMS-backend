import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PaymentsController, PaymentsWebhookController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { Enrollment, EnrollmentSchema } from '../enrollments/entities/enrollment.entity';
import { Course, CourseSchema } from '../courses/entities/course.entity';
import { Student, StudentSchema } from '../students/entities/student.entity';

/** Global so access checks and enrollment lists can re-check pending payments with Stripe. */
@Global()
@Module({
    imports: [
        MongooseModule.forFeature([
            { name: Enrollment.name, schema: EnrollmentSchema },
            { name: Course.name, schema: CourseSchema },
            { name: Student.name, schema: StudentSchema },
        ]),
    ],
    controllers: [PaymentsController, PaymentsWebhookController],
    providers: [PaymentsService],
    exports: [PaymentsService],
})
export class PaymentsModule { }
