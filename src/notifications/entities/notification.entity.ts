import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export enum NotificationType {
  PAYMENT_SUCCESS = 'payment_success',
  NEW_ENROLLMENT = 'new_enrollment',
  ENROLLMENT_CONFIRMED = 'enrollment_confirmed',
  COURSE_COMPLETED = 'course_completed',
  NEW_REVIEW = 'new_review',
}

@Schema({ timestamps: true, collection: 'notifications' })
export class Notification extends Document {
  /** A specific user (student / instructor / admin). */
  @Prop({ type: Types.ObjectId, ref: 'Student', index: true })
  recipientId?: Types.ObjectId;

  /** Or a whole role: 'admin' notifications are visible to every admin. */
  @Prop({ type: String, enum: ['admin'], index: true })
  recipientRole?: 'admin';

  @Prop({ type: String, enum: NotificationType, required: true })
  type: NotificationType;

  @Prop({ required: true, maxlength: 200 })
  title: string;

  @Prop({ maxlength: 1000 })
  message: string;

  /** In-app path to open when the notification is clicked, e.g. /learn/abc */
  @Prop()
  link?: string;

  @Prop({ type: Object })
  data?: Record<string, any>;

  @Prop({ default: false, index: true })
  read: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.index({ recipientId: 1, createdAt: -1 });
