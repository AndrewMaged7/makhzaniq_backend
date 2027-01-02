import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, AuthUser, Meta, RequestMeta } from '../../common/context';
import { Public, RateLimit, UserRoute } from '../../common/decorators';
import { EmailDto, GoogleLoginDto, LoginDto, RefreshDto, RegisterDto, ResendOtpDto, ResetPasswordDto, VerifyOtpDto } from './auth.dto';
import { AuthService } from './auth.service';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public() @RateLimit(10, 3600) @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public() @RateLimit(30, 900) @Post('verify-otp') @HttpCode(200)
  verify(@Body() dto: VerifyOtpDto, @Meta() meta: RequestMeta) {
    return this.auth.verifyEmail(dto.challengeId, dto.code, meta);
  }

  @Public() @RateLimit(10, 900) @Post('resend-otp') @HttpCode(200)
  resend(@Body() dto: ResendOtpDto) {
    return this.auth.resendVerification(dto.email, dto.challengeId);
  }

  @Public() @RateLimit(30, 900) @Post('login') @HttpCode(200)
  login(@Body() dto: LoginDto, @Meta() meta: RequestMeta) {
    return this.auth.login(dto, meta);
  }

  @Public() @RateLimit(30, 900) @Post('google') @HttpCode(200)
  google(@Body() dto: GoogleLoginDto, @Meta() meta: RequestMeta) {
    return this.auth.googleLogin(dto, meta);
  }

  @Public() @RateLimit(20, 900) @Post('admin/verify-otp') @HttpCode(200)
  adminVerify(@Body() dto: VerifyOtpDto, @Meta() meta: RequestMeta) {
    return this.auth.adminSecondFactor(dto.challengeId, dto.code, meta);
  }

  @Public() @RateLimit(120, 900) @Post('refresh') @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @UserRoute() @Post('logout') @HttpCode(200)
  logout(@Auth() user: AuthUser) {
    return this.auth.logout(user.sessionId);
  }

  @UserRoute() @Post('logout-all') @HttpCode(200)
  logoutAll(@Auth() user: AuthUser) {
    return this.auth.logoutAll(user.userId);
  }

  @Public() @RateLimit(10, 900) @Post('forgot-password') @HttpCode(200)
  forgot(@Body() dto: EmailDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Public() @RateLimit(20, 900) @Post('reset-password') @HttpCode(200)
  reset(@Body() dto: ResetPasswordDto, @Meta() meta: RequestMeta) {
    return this.auth.resetPassword(dto.challengeId, dto.code, dto.newPassword, meta);
  }
}
