import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { IsPercent, IsPrice, IsQuantity } from '../../common/validators';

export class PoLineDto {
  @IsUUID() productId: string;
  @IsQuantity() quantity: number;
  @IsPrice() unitPrice: number;
  @IsOptional() @IsPercent() discountPercent?: number;
  @IsOptional() @IsPercent() taxPercent?: number;
}
export class CreatePoDto {
  @IsUUID() supplierId: string;
  @IsUUID() warehouseId: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique((l: PoLineDto) => l.productId) @ValidateNested({ each: true }) @Type(() => PoLineDto) lines: PoLineDto[];
  @IsOptional() @IsISO8601() expectedDate?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  /** true = submit for approval right away; otherwise saved as a draft. */
  @IsOptional() @IsBoolean() submit?: boolean;
}
export class UpdatePoDto extends CreatePoDto {
  @IsInt() @Min(1) version: number;
}
export class ReceiptLineDto {
  @IsUUID() lineId: string;
  @IsQuantity() quantity: number;
  @IsOptional() @IsUUID() locationId?: string;
}
export class ReceivePoDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique((l: ReceiptLineDto) => l.lineId) @ValidateNested({ each: true }) @Type(() => ReceiptLineDto) lines: ReceiptLineDto[];
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}
export class ReturnPoDto extends ReceivePoDto {
  @IsString() @MinLength(2) @MaxLength(300) reason: string;
}
export const PO_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const;
export class PoQuery extends PageQuery {
  @IsOptional() @IsIn(PO_STATUSES) status?: (typeof PO_STATUSES)[number];
  @IsOptional() @IsUUID() supplierId?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}
