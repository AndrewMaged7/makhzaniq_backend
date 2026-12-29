import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { IsPrice, IsQuantity } from '../../common/validators';

export class OpeningStockDto {
  @IsUUID() warehouseId: string;
  @IsQuantity() quantity: number;
  @IsOptional() @IsUUID() locationId?: string;
}

class ProductFields {
  @IsOptional() @Matches(/^[A-Za-z0-9._\-\/]{1,64}$/) barcode?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @ValidateIf((_, v) => v !== null) @IsOptional() @IsUUID() categoryId?: string | null;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(30) unit?: string;
  @IsOptional() @IsPrice() purchasePrice?: number;
  @IsOptional() @IsPrice() sellingPrice?: number;
  @IsOptional() @IsQuantity(0) minStock?: number;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(20) @IsUUID('all', { each: true }) supplierIds?: string[];
}
export class CreateProductDto extends ProductFields {
  @IsString() @MinLength(1) @MaxLength(200) name: string;
  @Matches(/^[A-Za-z0-9._\-\/]{1,64}$/) sku: string;
  @IsOptional() @ValidateNested() @Type(() => OpeningStockDto) openingStock?: OpeningStockDto;
}
export class UpdateProductDto extends ProductFields {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) name?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9._\-\/]{1,64}$/) sku?: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  @IsInt() @Min(1) version: number;
}
export class ProductQuery extends PageQuery {
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsUUID() supplierId?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE', 'ARCHIVED']) status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}
export class BarcodeQuery {
  @IsString() @MinLength(1) @MaxLength(64) code: string;
  @IsOptional() @IsUUID() warehouseId?: string;
}

export class WarehouseMinStockDto {
  /** null = go back to the product's default. */
  @ValidateIf((_, v) => v !== null) @IsQuantity(0) minStock: number | null;
}
