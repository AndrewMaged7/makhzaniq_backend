import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { Idempotent } from '../../common/idempotency';
import { UuidPipe } from '../../common/pagination';
import { CreatePoDto, PoQuery, ReceivePoDto, ReturnPoDto, UpdatePoDto } from './purchasing.dto';
import { PurchasingService } from './purchasing.service';

type T = TenantContext;
type M = RequestMeta;

@ApiTags('Purchase Orders')
@Controller('purchase-orders')
export class PurchasingController {
  constructor(private readonly orders: PurchasingService) {}

  @Can('purchase_order.read') @Get()
  list(@Tenant() t: T, @Query() q: PoQuery) { return this.orders.list(t, q); }

  @Can('purchase_order.create') @Idempotent() @Post()
  create(@Tenant() t: T, @Body() dto: CreatePoDto, @Meta() m: M) { return this.orders.create(t, dto, m); }

  @Can('purchase_order.read') @Get(':id')
  get(@Tenant() t: T, @Param('id', UuidPipe) id: string) { return this.orders.get(t, id); }

  @Can('purchase_order.create') @Patch(':id')
  update(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: UpdatePoDto, @Meta() m: M) { return this.orders.update(t, id, dto, m); }

  @Can('purchase_order.create') @Post(':id/submit') @HttpCode(200)
  submit(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.orders.submit(t, id, m); }

  @Can('purchase_order.approve') @Post(':id/approve') @HttpCode(200)
  approve(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.orders.approve(t, id, m); }

  @Can('purchase_order.approve') @Post(':id/reject') @HttpCode(200)
  reject(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.orders.reject(t, id, m); }

  @Can('purchase_order.create') @Post(':id/cancel') @HttpCode(200)
  cancel(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.orders.cancel(t, id, m); }

  @Can('purchase_order.approve') @Post(':id/close') @HttpCode(200)
  close(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.orders.close(t, id, m); }

  @Can('purchase_order.receive') @Idempotent() @Post(':id/receive')
  receive(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReceivePoDto, @Meta() m: M) { return this.orders.receive(t, id, dto, m); }

  @Can('purchase_order.approve') @Idempotent() @Post(':id/return')
  returnGoods(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReturnPoDto, @Meta() m: M) { return this.orders.returnGoods(t, id, dto, m); }
}
