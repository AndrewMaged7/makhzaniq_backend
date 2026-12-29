import { IsIn, ValidateIf, IsBoolean, IsEmail, IsInt, IsOptional, IsString, IsTimeZone, IsUrl, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

class OrganizationFields {
  @IsOptional() @IsString() @MaxLength(80) businessType?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @Matches(/^\+?[0-9 ]{7,20}$/) phone?: string;
  @IsOptional() @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @MaxLength(200) website?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @IsOptional() @IsTimeZone() timezone?: string;
  @IsOptional() @IsString() @MaxLength(50) taxNumber?: string;
}

export class CreateOrganizationDto extends OrganizationFields {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  /** Android ID or iOS identifierForVendor. Without it the organization gets no free trial. */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(200) deviceId?: string;
  @ValidateIf((o: CreateOrganizationDto) => o.deviceId !== undefined) @IsIn(['android', 'ios']) platform?: 'android' | 'ios';
}

export class UpdateOrganizationDto extends OrganizationFields {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
}

export class SwitchOrganizationDto {
  @IsUUID() organizationId: string;
}

export class OrganizationSettingsDto {
  @IsOptional() @IsBoolean() allowNegativeStock?: boolean;
  @IsOptional() @IsBoolean() requireTransferApproval?: boolean;
  @IsOptional() @IsBoolean() requireAdjustmentApproval?: boolean;
  @IsOptional() @IsBoolean() preventSelfApproval?: boolean;
}

export class SetupStepDto {
  @IsInt() @Min(0) @Max(10) step: number;
  @IsOptional() @IsBoolean() completed?: boolean;
}

export class TransferOwnershipDto {
  @IsUUID() membershipId: string;
  @IsString() @MaxLength(128) password: string;
}
