import { AllowLapsed } from '../../common/decorators';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, AuthUser, Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can, PlatformRoute } from '../../common/decorators';
import { Errors } from '../../common/errors';
import { UuidPipe } from '../../common/pagination';
import { REPORT_TYPES, ReportQuery, ReportType } from '../reports/reports.dto';
import { CreatePlanDto, OrgQuery, OverrideSubscriptionDto, PlanFields, PlatformAuditQuery, StatusChangeDto, SubscriptionQuery, SupportGrantDto, UserQuery } from './platform.dto';
import { PlatformService } from './platform.service';
import { SupportAccessService } from './support-access.service';

const TypePipe = new ParseEnumPipe(Object.fromEntries(REPORT_TYPES.map((t) => [t, t])), { exceptionFactory: () => Errors.notFound() });

@ApiTags('Platform administration')
@PlatformRoute()
@Controller('platform')
export class PlatformController {
  constructor(private readonly platform: PlatformService, private readonly support: SupportAccessService) {}

  @Get('dashboard')
  dashboard() {
    return this.platform.dashboard();
  }

  @Get('organizations')
  organizations(@Query() q: OrgQuery) {
    return this.platform.organizations(q);
  }

  @Get('organizations/:id')
  organization(@Param('id', UuidPipe) id: string) {
    return this.platform.organization(id);
  }

  @Patch('organizations/:id/status')
  organizationStatus(@Auth() u: AuthUser, @Param('id', UuidPipe) id: string, @Body() dto: StatusChangeDto, @Meta() m: RequestMeta) {
    return this.platform.setOrganizationStatus(u.userId, id, dto, m);
  }

  @Patch('organizations/:id/subscription')
  subscription(@Auth() u: AuthUser, @Param('id', UuidPipe) id: string, @Body() dto: OverrideSubscriptionDto, @Meta() m: RequestMeta) {
    return this.platform.overrideSubscription(u.userId, id, dto, m);
  }

  @Get('organizations/:id/reports/:type')
  supportReport(@Auth() u: AuthUser, @Param('id', UuidPipe) id: string, @Param('type', TypePipe) type: ReportType, @Query() q: ReportQuery, @Meta() m: RequestMeta) {
    return this.support.report(u.userId, id, type, q, m);
  }

  @Get('users')
  users(@Query() q: UserQuery) {
    return this.platform.users(q);
  }

  @Patch('users/:id/status')
  userStatus(@Auth() u: AuthUser, @Param('id', UuidPipe) id: string, @Body() dto: StatusChangeDto, @Meta() m: RequestMeta) {
    return this.platform.setUserStatus(u.userId, id, dto, m);
  }

  @Get('plans')
  plans() {
    return this.platform.plans();
  }

  @Post('plans')
  createPlan(@Auth() u: AuthUser, @Body() dto: CreatePlanDto, @Meta() m: RequestMeta) {
    return this.platform.createPlan(u.userId, dto, m);
  }

  @Patch('plans/:id')
  updatePlan(@Auth() u: AuthUser, @Param('id', UuidPipe) id: string, @Body() dto: PlanFields, @Meta() m: RequestMeta) {
    return this.platform.updatePlan(u.userId, id, dto, m);
  }

  @Get('subscriptions')
  subscriptions(@Query() q: SubscriptionQuery) {
    return this.platform.subscriptions(q);
  }

  @Get('audit-logs')
  auditLogs(@Query() q: PlatformAuditQuery) {
    return this.platform.auditLogs(q);
  }
}

@ApiTags('Support access')
@Controller('organizations/current/support-access')
export class SupportAccessController {
  constructor(private readonly support: SupportAccessService) {}

  @Can('organization.update') @Get()
  list(@Tenant() t: TenantContext) {
    return this.support.list(t);
  }

  @AllowLapsed() @Can('organization.update') @Post()
  grant(@Tenant() t: TenantContext, @Body() dto: SupportGrantDto, @Meta() m: RequestMeta) {
    return this.support.grant(t, dto, m);
  }

  @AllowLapsed() @Can('organization.update') @Delete(':id') @HttpCode(200)
  revoke(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.support.revoke(t, id, m);
  }
}
