import { IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CategoryDto {
  @IsString() @MinLength(1) @MaxLength(100) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
export class DeleteCategoryQuery {
  @IsOptional() @IsUUID() reassignTo?: string;
}
