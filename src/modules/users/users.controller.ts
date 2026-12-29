import 'multer';
import { Body, Controller, Delete, Get, HttpCode, Patch, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import { Auth, AuthUser, Meta, RequestMeta } from '../../common/context';
import { RateLimit, UserRoute } from '../../common/decorators';
import { ChangeEmailDto, ChangePasswordDto, UpdateProfileDto, VerifyOtpDto } from '../auth/auth.dto';
import { AuthService } from '../auth/auth.service';
import { AvatarService } from './avatar.service';
import { UserPreferencesDto } from './users.dto';
import { UsersService } from './users.service';

@ApiTags('Profile')
@Controller('me')
export class UsersController {
  constructor(private readonly users: UsersService, private readonly auth: AuthService, private readonly avatars: AvatarService) {}

  @UserRoute() @Get()
  profile(@Auth() u: AuthUser) {
    return this.users.profile(u.userId);
  }

  @UserRoute() @Patch()
  update(@Auth() u: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.users.update(u.userId, dto);
  }

  @UserRoute() @RateLimit(10, 900) @Post('avatar') @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 0 } }))
  setAvatar(@Auth() u: AuthUser, @UploadedFile() file: Express.Multer.File) {
    return this.avatars.set(u.userId, file);
  }

  @UserRoute() @Delete('avatar')
  removeAvatar(@Auth() u: AuthUser) {
    return this.avatars.remove(u.userId);
  }

  @UserRoute() @Put('preferences')
  preferences(@Auth() u: AuthUser, @Body() dto: UserPreferencesDto) {
    return this.users.setPreferences(u.userId, dto);
  }

  @UserRoute() @RateLimit(10, 900) @Post('change-password') @HttpCode(200)
  changePassword(@Auth() u: AuthUser, @Body() dto: ChangePasswordDto, @Meta() meta: RequestMeta) {
    return this.auth.changePassword(u.userId, u.sessionId, dto.currentPassword, dto.newPassword, meta);
  }

  @UserRoute() @RateLimit(5, 900) @Post('email') @HttpCode(200)
  changeEmail(@Auth() u: AuthUser, @Body() dto: ChangeEmailDto) {
    return this.auth.requestEmailChange(u.userId, dto.newEmail, dto.password);
  }

  @UserRoute() @RateLimit(20, 900) @Post('email/confirm') @HttpCode(200)
  confirmEmail(@Auth() u: AuthUser, @Body() dto: VerifyOtpDto, @Meta() meta: RequestMeta) {
    return this.auth.confirmEmailChange(u.userId, u.sessionId, dto.challengeId, dto.code, meta);
  }
}
