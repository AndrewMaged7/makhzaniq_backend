import { ArrayMaxSize, ArrayUnique, IsArray, IsEmail, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { NormalizedEmail } from '../auth/auth.dto';

export class MemberQuery extends PageQuery {
  @IsOptional() @IsUUID() roleId?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'REMOVED']) status?: 'ACTIVE' | 'SUSPENDED' | 'REMOVED';
}

export class UpdateMemberDto {
  @IsOptional() @IsUUID() roleId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'REMOVED']) status?: 'ACTIVE' | 'SUSPENDED' | 'REMOVED';
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(200) @IsUUID('all', { each: true }) warehouseIds?: string[];
}

export class InviteDto {
  @NormalizedEmail() @IsEmail() @MaxLength(254) email: string;
  @IsUUID() roleId: string;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(200) @IsUUID('all', { each: true }) warehouseIds?: string[];
  @IsOptional() @IsString() @MaxLength(500) message?: string;
}

export class InvitationQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING', 'ACCEPTED', 'CANCELLED', 'REVOKED']) status?: 'PENDING' | 'ACCEPTED' | 'CANCELLED' | 'REVOKED';
}

export class InvitationTokenDto {
  @IsString() @MaxLength(200) token: string;
}
