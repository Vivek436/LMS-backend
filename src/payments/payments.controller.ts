import { Controller, Post, Get, Body, Query, HttpCode, HttpStatus, UseGuards, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PaymentsService } from './payments.service';

@ApiTags('Payments')
@Controller('payments')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class PaymentsController {
    constructor(private readonly paymentsService: PaymentsService) { }

    /** The student always pays for themselves: studentId in the body is ignored. .*/
    @Post('create-checkout-session')
    @UseGuards(RolesGuard)
    @Roles('student')
    @ApiOperation({ summary: 'Start a Stripe checkout for the logged-in student' })
    async createCheckoutSession(@Body() body: { courseId: string }, @CurrentUser() user: any) {
        if (!body?.courseId) throw new BadRequestException('courseId is required');
        return this.paymentsService.createCheckoutSession(user._id.toString(), body.courseId);
    }

    @Post('verify-payment')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Confirm a finished Stripe checkout and unlock the course' })
    async verifyPayment(@Body() body: { sessionId: string }, @CurrentUser() user: any) {
        if (!body?.sessionId) throw new BadRequestException('sessionId is required');
        return this.paymentsService.handlePaymentSuccess(body.sessionId, user);
    }

    @Get('session-status')
    @ApiOperation({ summary: 'Payment status of a checkout session' })
    async getSessionStatus(@Query('session_id') sessionId: string, @CurrentUser() user: any) {
        if (!sessionId) throw new BadRequestException('session_id is required');
        return this.paymentsService.verifyPayment(sessionId, user);
    }
}
