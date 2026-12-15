import { Controller, Get, Patch, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { NotificationsService } from './notifications.service';

/** Every route returns only the logged-in user's own notifications. */
@ApiTags('Notifications')
@Controller('notifications')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class NotificationsController {
    constructor(private readonly notificationsService: NotificationsService) { }

    @Get()
    @ApiOperation({ summary: 'My latest notifications' })
    getNotifications(@CurrentUser() user: any, @Query('limit') limit?: string) {
        return this.notificationsService.listForUser(user, Number(limit) || 20);
    }

    @Get('unread-count')
    @ApiOperation({ summary: 'My unread notification count' })
    async getUnreadCount(@CurrentUser() user: any) {
        return { count: await this.notificationsService.unreadCount(user) };
    }

    @Patch('read-all')
    @ApiOperation({ summary: 'Mark all my notifications as read' })
    markAllRead(@CurrentUser() user: any) {
        return this.notificationsService.markAllRead(user);
    }

    @Patch(':id/read')
    @ApiOperation({ summary: 'Mark one of my notifications as read' })
    markAsRead(@CurrentUser() user: any, @Param('id') id: string) {
        return this.notificationsService.markRead(user, id);
    }
}
