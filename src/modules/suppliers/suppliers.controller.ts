import { SupplierHistoryQuery } from './suppliers.dto';
import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { PageQuery, UuidPipe } from '../../common/pagination';
import { CreateSupplierDto, SupplierQuery, UpdateSupplierDto } from './suppliers.dto';
import { SuppliersService } from './suppliers.service';

@ApiTags('Suppliers')
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Can('supplier.read') @Get()
  list(@Tenant() t: TenantContext, @Query() q: SupplierQuery) {
    return this.suppliers.list(t, q);
  }
  @Can('supplier.manage') @Post()
  create(@Tenant() t: TenantContext, @Body() dto: CreateSupplierDto, @Meta() m: RequestMeta) {
    return this.suppliers.create(t, dto, m);
  }
  @Can('supplier.read') @Get(':id')
  details(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Query() q: SupplierHistoryQuery) {
    return this.suppliers.details(t, id, q);
  }
  @Can('supplier.manage') @Patch(':id')
  update(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: UpdateSupplierDto, @Meta() m: RequestMeta) {
    return this.suppliers.update(t, id, dto, m);
  }
}
