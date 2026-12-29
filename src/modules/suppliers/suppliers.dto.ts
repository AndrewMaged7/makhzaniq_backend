import { IsISO8601 } from 'class-validator';
import { IsEmail, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

class SupplierFields {
  @IsOptional() @IsString() @MaxLength(150) companyName?: string;
  @IsOptional() @Matches(/^\+?[0-9 ]{7,20}$/) phone?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsString() @MaxLength(50) taxNumber?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}
export class CreateSupplierDto extends SupplierFields {
  @IsString() @MinLength(2) @MaxLength(150) name: string;
}
export class UpdateSupplierDto extends SupplierFields {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}
export class SupplierQuery extends PageQuery {
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}

export class SupplierHistoryQuery extends PageQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}
