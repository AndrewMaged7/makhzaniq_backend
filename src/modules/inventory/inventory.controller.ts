import { Paged } from '../../common/http';
import { skipTake } from '../../common/pagination';
import { ApprovalQuery } from './inventory.dto';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { Idempotent } from '../../common/idempotency';
import { UuidPipe } from '../../common/pagination';
import { AdjustmentsService } from './adjustments.service';
import { ApprovalsService } from './approvals.service';
import { CountsService } from './counts.service';
import { AdjustmentDto, AdjustmentQuery, CountQuery, CreateCountDto, CreateTransferDto, OverviewQuery, ReasonDto, ReceiveTransferDto, RelocateDto, SaveCountDto, StockInDto, StockOutDto, TransactionQuery, TransferQuery } from './inventory.dto';
import { InventoryService } from './inventory.service';
import { TransfersService } from './transfers.service';

type T = TenantContext;
type M = RequestMeta;

@ApiTags('Inventory')
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService, private readonly approvals: ApprovalsService) {}

  @Can('inventory.read') @Get()
  overview(@Tenant() t: T, @Query() q: OverviewQuery) { return this.inventory.overview(t, q); }

  @Can('inventory.stock_in') @Idempotent() @Post('stock-in')
  stockIn(@Tenant() t: T, @Body() dto: StockInDto, @Meta() m: M) { return this.inventory.stockIn(t, dto, m); }

  @Can('inventory.stock_out') @Idempotent() @Post('stock-out')
  stockOut(@Tenant() t: T, @Body() dto: StockOutDto, @Meta() m: M) { return this.inventory.stockOut(t, dto, m); }

  @Can('location.manage') @Idempotent() @Post('relocate')
  relocate(@Tenant() t: T, @Body() dto: RelocateDto, @Meta() m: M) { return this.inventory.relocate(t, dto, m); }

  @Can('inventory.read') @Get('pending-approvals')
  async pending(@Tenant() t: T, @Query() q: ApprovalQuery) {
    const all = (await this.approvals.pending(t, q.warehouseId)).filter((a) => !q.type || a.type === q.type);
    const { skip, take } = skipTake(q);
    return new Paged(all.slice(skip, skip + take), { page: q.page, limit: q.limit, total: all.length });
  }

  @Can('inventory.adjust.approve') @Get('reconciliation')
  reconcile(@Tenant() t: T) { return this.inventory.reconcile(t); }
}

@ApiTags('Transactions')
@Controller('transactions')
export class TransactionsController {
  constructor(private readonly inventory: InventoryService) {}

  @Can('inventory.read') @Get()
  list(@Tenant() t: T, @Query() q: TransactionQuery) { return this.inventory.transactions(t, q); }

  @Can('inventory.read') @Get(':id')
  get(@Tenant() t: T, @Param('id', UuidPipe) id: string) { return this.inventory.transaction(t, id); }

  @Can('inventory.adjust.approve') @Idempotent() @Post(':id/reverse')
  reverse(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.inventory.reverse(t, id, dto.reason, m); }
}

@ApiTags('Adjustments')
@Controller('adjustments')
export class AdjustmentsController {
  constructor(private readonly adjustments: AdjustmentsService) {}

  @Can('inventory.read') @Get()
  list(@Tenant() t: T, @Query() q: AdjustmentQuery) { return this.adjustments.list(t, q); }

  @Can('inventory.adjust') @Idempotent() @Post()
  create(@Tenant() t: T, @Body() dto: AdjustmentDto, @Meta() m: M) { return this.adjustments.create(t, dto, m); }

  @Can('inventory.adjust.approve') @Post(':id/approve') @HttpCode(200)
  approve(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.adjustments.approve(t, id, m); }

  @Can('inventory.adjust.approve') @Post(':id/reject') @HttpCode(200)
  reject(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.adjustments.decline(t, id, 'REJECTED', dto.reason, m); }

  @Can('inventory.adjust') @Post(':id/cancel') @HttpCode(200)
  cancel(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.adjustments.decline(t, id, 'CANCELLED', dto.reason, m); }
}

@ApiTags('Transfers')
@Controller('transfers')
export class TransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Can('inventory.read') @Get()
  list(@Tenant() t: T, @Query() q: TransferQuery) { return this.transfers.list(t, q); }

  @Can('inventory.read') @Get(':id')
  get(@Tenant() t: T, @Param('id', UuidPipe) id: string) { return this.transfers.get(t, id); }

  @Can('inventory.transfer.create') @Idempotent() @Post()
  create(@Tenant() t: T, @Body() dto: CreateTransferDto, @Meta() m: M) { return this.transfers.create(t, dto, m); }

  @Can('inventory.transfer.approve') @Post(':id/approve') @HttpCode(200)
  approve(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.transfers.approve(t, id, m); }

  @Can('inventory.transfer.approve') @Post(':id/reject') @HttpCode(200)
  reject(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.transfers.reject(t, id, dto.reason, m); }

  @Can('inventory.transfer.create') @Post(':id/cancel') @HttpCode(200)
  cancel(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.transfers.cancel(t, id, dto.reason, m); }

  @Can('inventory.transfer.dispatch') @Idempotent() @Post(':id/dispatch')
  dispatch(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.transfers.dispatch(t, id, m); }

  @Can('inventory.transfer.receive') @Idempotent() @Post(':id/receive')
  receive(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReceiveTransferDto, @Meta() m: M) { return this.transfers.receive(t, id, dto, m); }

  @Can('inventory.transfer.approve') @Idempotent() @Post(':id/return-remaining')
  returnRemaining(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.transfers.returnRemaining(t, id, dto.reason, m); }
}

@ApiTags('Stock Counts')
@Controller('counts')
export class CountsController {
  constructor(private readonly counts: CountsService) {}

  @Can('inventory.count') @Get()
  list(@Tenant() t: T, @Query() q: CountQuery) { return this.counts.list(t, q); }

  @Can('inventory.count') @Get(':id')
  get(@Tenant() t: T, @Param('id', UuidPipe) id: string) { return this.counts.get(t, id); }

  @Can('inventory.count.manage') @Post()
  create(@Tenant() t: T, @Body() dto: CreateCountDto, @Meta() m: M) { return this.counts.create(t, dto, m); }

  @Can('inventory.count') @Post(':id/start') @HttpCode(200)
  start(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.counts.start(t, id, m); }

  @Can('inventory.count') @Patch(':id/lines')
  save(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: SaveCountDto, @Meta() m: M) { return this.counts.save(t, id, dto, m); }

  @Can('inventory.count.manage') @Idempotent() @Post(':id/approve')
  approve(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.counts.approve(t, id, m); }

  @Can('inventory.count.manage') @Post(':id/reject') @HttpCode(200)
  reject(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Body() dto: ReasonDto, @Meta() m: M) { return this.counts.reject(t, id, dto.reason, m); }

  @Can('inventory.count.manage') @Post(':id/cancel') @HttpCode(200)
  cancel(@Tenant() t: T, @Param('id', UuidPipe) id: string, @Meta() m: M) { return this.counts.cancel(t, id, m); }
}
