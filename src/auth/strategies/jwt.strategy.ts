import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Student, StudentStatus } from '../../students/entities/student.entity';
import { issuedBeforePasswordChange } from '../token.util';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(
        private configService: ConfigService,
        @InjectModel(Student.name) private studentModel: Model<Student>,
    ) {
        super({
            jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
            secretOrKey: configService.get('JWT_SECRET'),
        });
    }
 
    async validate(payload: any) {
        const { id, iat } = payload;
        const user = await this.studentModel.findById(id);

        if (!user || !user.isActive) {
            throw new UnauthorizedException('User not found or inactive');
        }
        if (user.status === StudentStatus.SUSPENDED) {
            throw new UnauthorizedException('Account suspended');
        }
        if (issuedBeforePasswordChange(iat, user.passwordChangedAt)) {
            throw new UnauthorizedException('Session expired. Please sign in again.');
        }

        return user;
    }
}
