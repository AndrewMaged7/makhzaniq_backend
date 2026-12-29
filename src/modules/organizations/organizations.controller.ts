import { Body, Controller, Get, HttpCode, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, AuthUser, Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can, UserRoute } from '../../common/decorators';
import { AuditQuery } from '../audit/audit.dto';
import { AuditService } from '../audit/audit.service';
import { CreateOrganizationDto, OrganizationSettingsDto, SetupStepDto, SwitchOrganizationDto, TransferOwnershipDto, UpdateOrganizationDto } from './organizations.dto';
import { OrganizationsService } from './organizations.service';

@ApiTags('Organizations')
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly orgs: OrganizationsService, private readonly audit: AuditService) {}

  @UserRoute() @Get()
  mine(@Auth() u: AuthUser) {
    return this.orgs.listMine(u.userId);
  }

  @UserRoute() @Post()
  create(@Auth() u: AuthUser, @Body() dto: CreateOrganizationDto, @Meta() m: RequestMeta) {
    return this.orgs.create(u.userId, dto, m);
  }

  @UserRoute() @Post('switch') @HttpCode(200)
  switch(@Auth() u: AuthUser, @Body() dto: SwitchOrganizationDto) {
    return this.orgs.context(u.userId, dto.organizationId);
  }

  @Can('organization.read') @Get('current')
  details(@Tenant() t: TenantContext) {
    return this.orgs.details(t);
  }

  @Can('organization.update') @Patch('current')
  update(@Tenant() t: TenantContext, @Body() dto: UpdateOrganizationDto, @Meta() m: RequestMeta) {
    return this.orgs.update(t, dto, m);
  }

  @Can('organization.read') @Get('current/settings')
  settings(@Tenant() t: TenantContext) {
    return this.orgs.settings(t);
  }

  @Can('organization.update') @Patch('current/settings')
  updateSettings(@Tenant() t: TenantContext, @Body() dto: OrganizationSettingsDto, @Meta() m: RequestMeta) {
    return this.orgs.updateSettings(t, dto, m);
  }

  @Can('organization.update') @Patch('current/setup')
  setup(@Tenant() t: TenantContext, @Body() dto: SetupStepDto) {
    return this.orgs.setup(t, dto);
  }

  @Can('audit.read') @Get('current/activity')
  activity(@Tenant() t: TenantContext, @Query() q: AuditQuery) {
    return this.audit.list(t.organizationId, q);
  }

  @Can('role.manage') @Post('current/transfer-ownership') @HttpCode(200)
  transfer(@Tenant() t: TenantContext, @Body() dto: TransferOwnershipDto, @Meta() m: RequestMeta) {
    return this.orgs.transferOwnership(t, dto, m);
  }
}
