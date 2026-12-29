import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { UuidPipe } from '../../common/pagination';
import { CreateLocationDto, CreateWarehouseDto, LocationQuery, UpdateLocationDto, UpdateWarehouseDto, WarehouseQuery } from './warehouses.dto';
import { WarehousesService } from './warehouses.service';

@ApiTags('Warehouses')
@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @Can('warehouse.read') @Get()
  list(@Tenant() t: TenantContext, @Query() q: WarehouseQuery) {
    return this.warehouses.list(t, q);
  }

  @Can('warehouse.create') @Post()
  create(@Tenant() t: TenantContext, @Body() dto: CreateWarehouseDto, @Meta() m: RequestMeta) {
    return this.warehouses.create(t, dto, m);
  }

  @Can('warehouse.read') @Get(':id')
  details(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.warehouses.details(t, id);
  }

  @Can('warehouse.update') @Patch(':id')
  update(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: UpdateWarehouseDto, @Meta() m: RequestMeta) {
    return this.warehouses.update(t, id, dto, m);
  }

  @Can('warehouse.update', 'warehouse.create') @Delete(':id')
  archive(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.warehouses.archive(t, id, m);
  }

  @Can('warehouse.read') @Get(':id/locations')
  locations(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Query() q: LocationQuery) {
    return this.warehouses.locations(t, id, q);
  }

  @Can('location.manage') @Post(':id/locations')
  createLocation(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: CreateLocationDto, @Meta() m: RequestMeta) {
    return this.warehouses.createLocation(t, id, dto, m);
  }

  @Can('warehouse.read') @Get(':id/locations/:locationId')
  location(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Param('locationId', UuidPipe) locationId: string) {
    return this.warehouses.location(t, id, locationId);
  }

  @Can('location.manage') @Patch(':id/locations/:locationId')
  updateLocation(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Param('locationId', UuidPipe) locationId: string, @Body() dto: UpdateLocationDto, @Meta() m: RequestMeta) {
    return this.warehouses.updateLocation(t, id, locationId, dto, m);
  }
}
