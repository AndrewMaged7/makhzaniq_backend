import { Transform } from 'class-transformer';
import { Equals, IsEmail, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

export const NormalizedEmail = () => Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value));

const Password = () => (target: object, key: string) => {
  IsString()(target, key);
  MinLength(10)(target, key);
  MaxLength(128)(target, key);
  Matches(/^(?=.*[A-Za-z\u0600-\u06FF])(?=.*\d).+$/, { message: 'password must contain at least one letter and one number' })(target, key);
};

export class RegisterDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @NormalizedEmail() @IsEmail() @MaxLength(254) email: string;
  @IsOptional() @Matches(/^\+?[0-9 ]{7,20}$/) phone?: string;
  @Password() password: string;
  @Equals(true) acceptTerms: boolean;
  @IsString() @MaxLength(20) termsVersion: string;
}

export class EmailDto {
  @NormalizedEmail() @IsEmail() @MaxLength(254) email: string;
}

export class ResendOtpDto extends EmailDto {
  /** The challengeId returned by register (or by the previous resend). */
  @IsUUID() challengeId: string;
}

export class VerifyOtpDto {
  @IsUUID() challengeId: string;
  @Matches(/^\d{6}$/) code: string;
}

export class LoginDto extends EmailDto {
  @IsString() @MaxLength(128) password: string;
}

export class GoogleLoginDto {
  @IsString() @MaxLength(4096) idToken: string;
  /** Needed the first time only, when the account is being created. */
  @IsOptional() @Equals(true) acceptTerms?: boolean;
  @IsOptional() @IsString() @MaxLength(20) termsVersion?: string;
}

export class RefreshDto {
  @IsString() @MinLength(20) @MaxLength(200) refreshToken: string;
}

export class ResetPasswordDto extends VerifyOtpDto {
  @Password() newPassword: string;
}

export class ChangePasswordDto {
  @IsString() @MaxLength(128) currentPassword: string;
  @Password() newPassword: string;
}

export class UpdateProfileDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @Matches(/^\+?[0-9 ]{7,20}$/) phone?: string;
}

export class ChangeEmailDto {
  @NormalizedEmail() @IsEmail() @MaxLength(254) newEmail: string;
  @IsString() @MaxLength(128) password: string;
}
