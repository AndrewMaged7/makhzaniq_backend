import { IsBoolean, IsIn, IsOptional } from 'class-validator';

export class UserPreferencesDto {
  @IsOptional() @IsIn(['ar', 'en']) language?: 'ar' | 'en';
  @IsOptional() @IsIn(['light', 'dark', 'system']) theme?: string;
  @IsOptional() @IsBoolean() onboardingCompleted?: boolean;
}
