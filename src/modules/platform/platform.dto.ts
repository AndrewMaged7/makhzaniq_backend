import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class OrgQuery extends PageQuery {
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'PENDING_DELETION', 'DELETED']) status?: 'ACTIVE' | 'SUSPENDED' | 'PENDING_DELETION' | 'DELETED';
}

export class UserQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING', 'ACTIVE', 'SUSPENDED']) status?: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
}

export class StatusChangeDto {
  @IsIn(['ACTIVE', 'SUSPENDED']) status: 'ACTIVE' | 'SUSPENDED';
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class PlanFields {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) priceMonthly?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) priceYearly?: number;
  /** null = unlimited */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(0) maxWarehouses?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(1) maxMembers?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt() @Min(0) maxProducts?: number | null;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class CreatePlanDto extends PlanFields {
  @Matches(/^[A-Z][A-Z0-9_]{1,29}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(60) declare name: string;
  @IsInt() @Min(0) @Max(100_000_000) declare priceMonthly: number;
  @IsInt() @Min(0) @Max(1_000_000_000) declare priceYearly: number;
}

export class OverrideSubscriptionDto {
  @IsString() @MaxLength(30) planCode: string;
  @IsIn(['TRIALING', 'ACTIVE', 'CANCELLED', 'EXPIRED']) status: 'TRIALING' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
  /** Omit for no end date. */
  @IsOptional() @IsISO8601() currentPeriodEnd?: string;
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
}

export class SupportGrantDto {
  @IsString() @MinLength(5) @MaxLength(500) reason: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(72) hours: number;
}

export class SubscriptionQuery extends PageQuery {
  @IsOptional() @IsIn(['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED']) status?: 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED';
  @IsOptional() @IsString() @MaxLength(30) planCode?: string;
}

export class PlatformAuditQuery extends PageQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsUUID() organizationId?: string;
  @IsOptional() @IsUUID() actorUserId?: string;
  @IsOptional() @IsString() @MaxLength(60) action?: string;
}
