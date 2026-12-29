import { IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { IsQuantity } from '../../common/validators';

class WarehouseFields {
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) country?: string;
  @IsOptional() @IsString() @MaxLength(1000) description?: string;
  @IsOptional() @IsUUID() managerMembershipId?: string;
  @IsOptional() @Matches(/^\+?[0-9 ]{7,20}$/) phone?: string;
  @IsOptional() @IsEmail() email?: string;
}
export class CreateWarehouseDto extends WarehouseFields {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @Matches(/^[A-Za-z0-9_-]{1,30}$/) code: string;
}
export class UpdateWarehouseDto extends WarehouseFields {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9_-]{1,30}$/) code?: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
  @IsInt() @Min(1) version: number;
}
export class WarehouseQuery extends PageQuery {
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}

export const LOCATION_TYPES = ['ZONE', 'AISLE', 'RACK', 'SHELF', 'BIN'] as const;
export class CreateLocationDto {
  @IsOptional() @IsUUID() parentId?: string;
  @IsIn(LOCATION_TYPES) type: (typeof LOCATION_TYPES)[number];
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @Matches(/^[A-Za-z0-9_.-]{1,30}$/) code: string;
  @IsOptional() @IsQuantity(0) capacity?: number;
}
export class UpdateLocationDto {
  @ValidateIf((_, v) => v !== null) @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9_.-]{1,30}$/) code?: string;
  @IsOptional() @IsQuantity(0) capacity?: number;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
}
export class LocationQuery {
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
}
