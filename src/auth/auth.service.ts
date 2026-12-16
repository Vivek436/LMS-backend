import { Injectable, UnauthorizedException, ConflictException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as bcrypt from 'bcryptjs';
import { Student, StudentStatus } from '../students/entities/student.entity';
import { RegisterDto, LoginDto, ChangePasswordDto, ResetPasswordDto } from './dto/auth.dto';
import { MailService } from '../mail/mail.service';
import {
    createOneTimeToken,
    hashToken,
    EMAIL_VERIFY_TTL_MS,
    PASSWORD_RESET_TTL_MS,
    RESET_REQUEST_COOLDOWN_MS,
} from './token.util';

const FORGOT_PASSWORD_MESSAGE = 'If an account exists for this email, a reset link has been sent.';
 
@Injectable()
export class AuthService {
    constructor(
        @InjectModel(Student.name) private studentModel: Model<Student>,
        private jwtService: JwtService,
        private mailService: MailService,
    ) { }

    private static normalizeEmail(email: string) {
        return String(email || '').trim().toLowerCase();
    }

    /** Case-insensitive lookup that still finds accounts stored with mixed case. */
    private findByEmail(email: string) {
        const escaped = AuthService.normalizeEmail(email).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return this.studentModel.findOne({ email: { $regex: `^${escaped}$`, $options: 'i' } });
    }

    async register(registerDto: RegisterDto) {
        const email = AuthService.normalizeEmail(registerDto.email);
        if (await this.findByEmail(email)) {
            throw new ConflictException('Email already registered');
        }

        const hashedPassword = await bcrypt.hash(registerDto.password, 10);
        const verify = createOneTimeToken(EMAIL_VERIFY_TTL_MS);

        // Public registration ALWAYS creates a student; the role field is ignored.
        const { role: _ignored, ...rest } = registerDto;
        const user = new this.studentModel({
            ...rest,
            email,
            password: hashedPassword,
            role: 'student',
            status: 'active',
            emailVerificationPending: true,
            emailVerificationTokenHash: verify.hash,
            emailVerificationExpires: verify.expiresAt,
        });

        await user.save();
        void this.mailService.sendEmailVerification(email, user.firstName, verify.token);

        return {
            user: this.sanitizeUser(user),
            token: this.generateToken(user),
        };
    }

    // Admin-only: create instructor account with login credentials
    async createInstructorAccount(dto: RegisterDto) {
        const email = AuthService.normalizeEmail(dto.email);
        if (await this.findByEmail(email)) {
            throw new ConflictException('Email already registered');
        }

        const hashedPassword = await bcrypt.hash(dto.password, 10);
        const { role: _ignored, ...rest } = dto;
        const user = new this.studentModel({
            ...rest,
            email,
            password: hashedPassword,
            role: 'instructor',
            status: 'active',
            emailVerifiedAt: new Date(),
        });

        await user.save();

        return {
            user: this.sanitizeUser(user),
            message: 'Instructor account created. Share the credentials with the instructor.',
        };
    }

    async login(loginDto: LoginDto) {
        const user = await this.findByEmail(loginDto.email).select('+password');

        if (!user || !user.password) {
            throw new UnauthorizedException('Invalid credentials');
        }

        const isPasswordValid = await bcrypt.compare(loginDto.password, user.password);
        if (!isPasswordValid) {
            throw new UnauthorizedException('Invalid credentials');
        }

        if (!user.isActive) {
            throw new UnauthorizedException('Account is inactive');
        }
        if (user.status === StudentStatus.SUSPENDED) {
            throw new UnauthorizedException('Your account has been suspended. Please contact support.');
        }

        return {
            user: this.sanitizeUser(user),
            token: this.generateToken(user),
        };
    }

    async changePassword(userId: string, changePasswordDto: ChangePasswordDto) {
        const user = await this.studentModel.findById(userId).select('+password');
        if (!user) {
            throw new UnauthorizedException('User not found');
        }

        const isOldPasswordValid = await bcrypt.compare(changePasswordDto.oldPassword, user.password);
        if (!isOldPasswordValid) {
            throw new UnauthorizedException('Old password is incorrect');
        }

        user.password = await bcrypt.hash(changePasswordDto.newPassword, 10);
        await user.save();

        return { message: 'Password changed successfully' };
    }

    // ── Forgot / reset password ───────────────────────────────

    /** Always answers the same way so it cannot be used to discover which emails exist. */
    async forgotPassword(email: string) {
        const user = await this.findByEmail(email).select('+passwordResetRequestedAt');
        if (!user || !user.isActive || user.status === StudentStatus.SUSPENDED) {
            return { message: FORGOT_PASSWORD_MESSAGE };
        }

        const last = user.passwordResetRequestedAt?.getTime() ?? 0;
        if (Date.now() - last < RESET_REQUEST_COOLDOWN_MS) {
            return { message: FORGOT_PASSWORD_MESSAGE };
        }

        const reset = createOneTimeToken(PASSWORD_RESET_TTL_MS);
        await this.studentModel.updateOne(
            { _id: user._id },
            {
                $set: {
                    passwordResetTokenHash: reset.hash,
                    passwordResetExpires: reset.expiresAt,
                    passwordResetRequestedAt: new Date(),
                },
            },
        );
        void this.mailService.sendPasswordReset(user.email, user.firstName, reset.token);
        return { message: FORGOT_PASSWORD_MESSAGE };
    }

    async resetPassword(dto: ResetPasswordDto) {
        const hash = hashToken(dto.token);
        const password = await bcrypt.hash(dto.password, 10);
        const now = new Date();

        // Atomic: the token is consumed in the same write that sets the password.
        const user = await this.studentModel.findOneAndUpdate(
            { passwordResetTokenHash: hash, passwordResetExpires: { $gt: now } },
            {
                $set: {
                    password,
                    passwordChangedAt: now,
                    // Opening the emailed link proves the address works.
                    emailVerificationPending: false,
                },
                $unset: { passwordResetTokenHash: 1, passwordResetExpires: 1, passwordResetRequestedAt: 1 },
            },
            { new: true },
        );

        if (!user) {
            throw new BadRequestException('This reset link is invalid or has expired. Please request a new one.');
        }
        if (!user.emailVerifiedAt) {
            await this.studentModel.updateOne({ _id: user._id }, { $set: { emailVerifiedAt: now } });
        }
        return { message: 'Your password has been reset. You can now sign in.' };
    }

    // ── Email verification ────────────────────────────────────

    async verifyEmail(token: string) {
        const user = await this.studentModel.findOneAndUpdate(
            { emailVerificationTokenHash: hashToken(token), emailVerificationExpires: { $gt: new Date() } },
            {
                $set: { emailVerifiedAt: new Date(), emailVerificationPending: false },
                $unset: { emailVerificationTokenHash: 1, emailVerificationExpires: 1 },
            },
            { new: true },
        );
        if (!user) {
            throw new BadRequestException('This verification link is invalid or has expired.');
        }
        return { message: 'Email verified', user: this.sanitizeUser(user) };
    }

    async resendVerification(userId: string) {
        const user = await this.studentModel.findById(userId);
        if (!user) throw new UnauthorizedException('User not found');
        if (user.emailVerifiedAt || !user.emailVerificationPending) {
            return { message: 'Your email is already verified.' };
        }

        const verify = createOneTimeToken(EMAIL_VERIFY_TTL_MS);
        await this.studentModel.updateOne(
            { _id: user._id },
            { $set: { emailVerificationTokenHash: verify.hash, emailVerificationExpires: verify.expiresAt } },
        );
        void this.mailService.sendEmailVerification(user.email, user.firstName, verify.token);
        return { message: 'Verification email sent.' };
    }

    async getProfile(userId: string) {
        const user = await this.studentModel.findById(userId);
        return this.sanitizeUser(user);
    }

    private generateToken(user: any) {
        const payload = { id: user._id, email: user.email, role: user.role };
        return this.jwtService.sign(payload);
    }

    private sanitizeUser(user: any) {
        const userObj = user.toObject();
        delete userObj.password;
        delete userObj.passwordResetTokenHash;
        delete userObj.passwordResetExpires;
        delete userObj.passwordResetRequestedAt;
        delete userObj.emailVerificationTokenHash;
        delete userObj.emailVerificationExpires;
        return userObj;
    }
}
