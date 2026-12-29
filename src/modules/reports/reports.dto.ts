import { IsIn, IsISO8601, IsOptional, IsUUID } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export const REPORT_TYPES = ['inventory', 'movements', 'warehouses', 'purchases', 'suppliers', 'low-stock', 'transactions'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export class ReportFilters {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() supplierId?: string;
}
export class ReportQuery extends PageQuery {
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @IsOptional() @IsUUID() productId?: string;
  @IsOptional() @IsUUID() supplierId?: string;
}
export class ExportDto extends ReportFilters {
  @IsIn(['xlsx', 'pdf']) format: 'xlsx' | 'pdf';
}
export class DashboardQuery {
  @IsOptional() @IsIn(['7', '30', '90']) days?: string;
}
