import { ArrayUnique, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Permission, PERMISSIONS } from './permissions';

export class CreateRoleDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsBoolean() allWarehouses?: boolean;
  @IsArray() @ArrayUnique() @IsIn(PERMISSIONS as unknown as string[], { each: true }) permissions: Permission[];
}

export class UpdateRoleDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsBoolean() allWarehouses?: boolean;
  @IsOptional() @IsArray() @ArrayUnique() @IsIn(PERMISSIONS as unknown as string[], { each: true }) permissions?: Permission[];
}
