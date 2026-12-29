import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, NotEquals, ValidateNested } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { IsPrice, IsQuantity } from '../../common/validators';

export class StockLineDto {
  @IsUUID() productId: string;
  @IsQuantity() quantity: number;
  @IsOptional() @IsUUID() locationId?: string;
}
export class StockInLineDto extends StockLineDto {
  @IsOptional() @IsPrice() unitCost?: number;
}
class MovementDto {
  @IsUUID() warehouseId: string;
  @IsOptional() @IsString() @MaxLength(100) reference?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsOptional() @IsISO8601() occurredAt?: string;
}
export class StockInDto extends MovementDto {
  @IsOptional() @IsUUID() supplierId?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => StockInLineDto) lines: StockInLineDto[];
}
export class StockOutDto extends MovementDto {
  @IsString() @MinLength(2) @MaxLength(200) reason: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => StockLineDto) lines: StockLineDto[];
}
export class RelocateDto {
  @IsUUID() warehouseId: string;
  @IsUUID() productId: string;
  @IsQuantity() quantity: number;
  @IsOptional() @IsUUID() fromLocationId?: string;
  @IsOptional() @IsUUID() toLocationId?: string;
}
export class ReasonDto {
  @IsString() @MinLength(2) @MaxLength(500) reason: string;
}

export class OverviewQuery extends PageQuery {
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsIn(['LOW_STOCK', 'OUT_OF_STOCK', 'IN_STOCK']) status?: string;
}
export const TX_TYPES = ['OPENING', 'STOCK_IN', 'STOCK_OUT', 'TRANSFER_DISPATCH', 'TRANSFER_RECEIPT', 'TRANSFER_RETURN', 'ADJUSTMENT', 'COUNT', 'PURCHASE_RECEIPT', 'PURCHASE_RETURN', 'RELOCATION', 'REVERSAL'] as const;
export class TransactionQuery extends PageQuery {
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsIn(TX_TYPES) type?: (typeof TX_TYPES)[number];
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}

export class ApprovalQuery extends PageQuery {
  @IsOptional() @IsIn(['TRANSFER', 'ADJUSTMENT', 'STOCK_COUNT', 'PURCHASE_ORDER']) type?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
}

export class AdjustmentDto {
  @IsUUID() warehouseId: string;
  @IsUUID() productId: string;
  @IsOptional() @IsUUID() locationId?: string;
  /** Signed difference to apply. */
  @IsNumber({ maxDecimalPlaces: 3 }) @NotEquals(0) @Min(-1_000_000_000) @Max(1_000_000_000) quantity: number;
  @IsString() @MinLength(2) @MaxLength(200) reason: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}
export class AdjustmentQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING', 'POSTED', 'REJECTED', 'CANCELLED']) status?: 'PENDING' | 'POSTED' | 'REJECTED' | 'CANCELLED';
  @IsOptional() @IsUUID() warehouseId?: string;
}

export class TransferLineDto {
  @IsUUID() productId: string;
  @IsQuantity() quantity: number;
}
export class CreateTransferDto {
  @IsUUID() sourceWarehouseId: string;
  @IsUUID() destinationWarehouseId: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique((l: TransferLineDto) => l.productId) @ValidateNested({ each: true }) @Type(() => TransferLineDto) lines: TransferLineDto[];
}
export class ReceiveTransferDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique((l: TransferLineDto) => l.productId) @ValidateNested({ each: true }) @Type(() => TransferLineDto) lines: TransferLineDto[];
}
export const TRANSFER_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED', 'REJECTED', 'CANCELLED'] as const;
export class TransferQuery extends PageQuery {
  @IsOptional() @IsIn(TRANSFER_STATUSES) status?: (typeof TRANSFER_STATUSES)[number];
  @IsOptional() @IsUUID() warehouseId?: string;
}

export class CreateCountDto {
  @IsUUID() warehouseId: string;
  /** Empty = every product that has a balance in the warehouse. */
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) productIds?: string[];
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(50) @IsUUID('all', { each: true }) assigneeMembershipIds?: string[];
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}
export class CountLineDto {
  @IsUUID() lineId: string;
  @IsQuantity(0) countedQuantity: number;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}
export class SaveCountDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => CountLineDto) lines: CountLineDto[];
  @IsOptional() @IsBoolean() submit?: boolean;
}
export class CountQuery extends PageQuery {
  @IsOptional() @IsIn(['DRAFT', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'CANCELLED']) status?: 'DRAFT' | 'IN_PROGRESS' | 'SUBMITTED' | 'APPROVED' | 'CANCELLED';
  @IsOptional() @IsUUID() warehouseId?: string;
}
