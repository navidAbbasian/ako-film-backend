import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';
import { clientIp, rateLimit } from '../common/rate-limit';
import { CaptchaService } from './captcha.service';
import { AuthService } from './auth.service';
import { LoginDto, RegisterDto } from './dto/auth.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { CurrentUser } from './current-user.decorator';
import type { PublicUser } from '../users/user.entity';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly captcha: CaptchaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** A fresh image captcha: { id, svg }. */
  @Get('captcha')
  async newCaptcha(@Req() req: Request) {
    await rateLimit(this.redis, `captcha:${clientIp(req)}`, 30, 60);
    return this.captcha.create();
  }

  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request) {
    await rateLimit(this.redis, `register:${clientIp(req)}`, 5, 600);
    await this.captcha.verify(dto.captchaId, dto.captchaAnswer);
    return this.auth.register(dto);
  }

  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    await rateLimit(this.redis, `login:${clientIp(req)}`, 10, 300);
    await this.captcha.verify(dto.captchaId, dto.captchaAnswer);
    return this.auth.login(dto);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  me(@CurrentUser() user: PublicUser) {
    return user;
  }
}
