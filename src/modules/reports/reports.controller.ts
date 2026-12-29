import { AllowLapsed } from '../../common/decorators';
import { Body, Controller, Get, Param, ParseEnumPipe, Post, Query } from '@nestjs/common';
import { ApiParam, ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can, RateLimit } from '../../common/decorators';
import { Errors } from '../../common/errors';
import { PageQuery, UuidPipe } from '../../common/pagination';
import { DashboardService } from './dashboard.service';
import { DashboardQuery, ExportDto, REPORT_TYPES, ReportQuery, ReportType } from './reports.dto';
import { ReportsService } from './reports.service';

const TypePipe = new ParseEnumPipe(Object.fromEntries(REPORT_TYPES.map((t) => [t, t])), { exceptionFactory: () => Errors.notFound() });

@ApiTags('Dashboard')
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Can('organization.read', 'inventory.read') @Get()
  get(@Tenant() t: TenantContext, @Query() q: DashboardQuery) {
    return this.dashboard.get(t, Number(q.days ?? 30));
  }
}

@ApiTags('Reports')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Can('report.view') @Get()
  overview() {
    return { types: REPORT_TYPES, formats: ['xlsx', 'pdf'] };
  }

  @AllowLapsed() @Can('report.export') @Get('exports')
  exports(@Tenant() t: TenantContext, @Query() q: PageQuery) {
    return this.reports.exports(t, q);
  }

  @AllowLapsed() @Can('report.export') @Get('exports/:id')
  exportStatus(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.reports.exportStatus(t, id);
  }

  @Can('report.view') @Get(':type') @ApiParam({ name: 'type', enum: REPORT_TYPES })
  view(@Tenant() t: TenantContext, @Param('type', TypePipe) type: ReportType, @Query() q: ReportQuery) {
    return this.reports.view(t, type, q);
  }

  @AllowLapsed() @Can('report.export') @RateLimit(30, 3600) @Post(':type/exports') @ApiParam({ name: 'type', enum: REPORT_TYPES })
  export(@Tenant() t: TenantContext, @Param('type', TypePipe) type: ReportType, @Body() dto: ExportDto, @Meta() m: RequestMeta) {
    return this.reports.requestExport(t, type, dto, m);
  }
}
