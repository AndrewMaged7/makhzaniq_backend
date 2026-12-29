import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { UuidPipe } from '../../common/pagination';
import { BarcodeQuery, CreateProductDto, ProductQuery, UpdateProductDto, WarehouseMinStockDto } from './products.dto';
import { ProductsService } from './products.service';

@ApiTags('Products')
@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Can('product.read') @Get()
  list(@Tenant() t: TenantContext, @Query() q: ProductQuery) {
    return this.products.list(t, q);
  }
  @Can('product.create') @Post()
  create(@Tenant() t: TenantContext, @Body() dto: CreateProductDto, @Meta() m: RequestMeta) {
    return this.products.create(t, dto, m);
  }
  @Can('product.read') @Get('barcode')
  barcode(@Tenant() t: TenantContext, @Query() q: BarcodeQuery) {
    return this.products.barcode(t, q);
  }
  @Can('product.read') @Get(':id')
  details(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Query('warehouseId', new ParseUUIDPipe({ optional: true })) warehouseId?: string) {
    return this.products.details(t, id, warehouseId);
  }
  @Can('product.update') @Patch(':id')
  update(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: UpdateProductDto, @Meta() m: RequestMeta) {
    return this.products.update(t, id, dto, m);
  }
  @Can('product.update') @Put(':id/warehouses/:warehouseId/min-stock')
  minStock(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Param('warehouseId', UuidPipe) warehouseId: string, @Body() dto: WarehouseMinStockDto, @Meta() m: RequestMeta) {
    return this.products.setWarehouseMinStock(t, id, warehouseId, dto.minStock, m);
  }
  @Can('product.delete') @Delete(':id')
  remove(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.products.remove(t, id, m);
  }
}
