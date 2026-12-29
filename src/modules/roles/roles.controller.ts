import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can } from '../../common/decorators';
import { UuidPipe } from '../../common/pagination';
import { PERMISSIONS } from './permissions';
import { CreateRoleDto, UpdateRoleDto } from './roles.dto';
import { RolesService } from './roles.service';

@ApiTags('Roles & Permissions')
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Can('employee.read') @Get()
  list(@Tenant() t: TenantContext) {
    return this.roles.list(t);
  }

  @Can('role.manage') @Get('permissions')
  catalog() {
    return PERMISSIONS;
  }

  @Can('role.manage') @Post()
  create(@Tenant() t: TenantContext, @Body() dto: CreateRoleDto, @Meta() m: RequestMeta) {
    return this.roles.create(t, dto, m);
  }

  @Can('role.manage') @Patch(':id')
  update(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: UpdateRoleDto, @Meta() m: RequestMeta) {
    return this.roles.update(t, id, dto, m);
  }

  @Can('role.manage') @Delete(':id')
  remove(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.roles.remove(t, id, m);
  }
}
