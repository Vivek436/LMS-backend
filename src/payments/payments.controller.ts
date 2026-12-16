import { Controller, Post, Get, Body, Query, HttpCode, HttpStatus, UseGuards, BadRequestException, Req, Headers, RawBodyRequest } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiExcludeEndpoint } from '@nestjs/swagger';
import { Request } from 'express';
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

    /** The student always pays for themselves: studentId in the body is ignored. */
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

    /** "I paid but the course is still locked": re-checks the student's pending payments with Stripe. */
    @Post('sync')
    @HttpCode(HttpStatus.OK)
    @UseGuards(RolesGuard)
    @Roles('student')
    @ApiOperation({ summary: "Re-check the logged-in student's pending payments with Stripe" })
    async sync(@Body() body: { courseId?: string }, @CurrentUser() user: any) {
        const confirmed = await this.paymentsService.syncPendingCheckouts(user._id, body?.courseId);
        return { confirmed };
    }
}

/** Called by Stripe, not by a logged-in user: authenticated by the Stripe signature instead of a JWT. */
@Controller('payments')
export class PaymentsWebhookController {
    constructor(private readonly paymentsService: PaymentsService) { }

    @Post('webhook')
    @HttpCode(HttpStatus.OK)
    @ApiExcludeEndpoint()
    async webhook(@Req() req: RawBodyRequest<Request>, @Headers('stripe-signature') signature: string) {
        return this.paymentsService.handleWebhook(req.rawBody, signature);
    }
}
