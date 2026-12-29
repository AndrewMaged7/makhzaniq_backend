import { AllowLapsed } from '../../common/decorators';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth, AuthUser, Meta, RequestMeta, Tenant, TenantContext } from '../../common/context';
import { Can, Public, RateLimit, UserRoute } from '../../common/decorators';
import { UuidPipe } from '../../common/pagination';
import { InvitationsService } from './invitations.service';
import { InvitationQuery, InvitationTokenDto, InviteDto, MemberQuery, UpdateMemberDto } from './members.dto';
import { MembersService } from './members.service';

@ApiTags('Members')
@Controller('members')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Can('employee.read') @Get()
  list(@Tenant() t: TenantContext, @Query() q: MemberQuery) {
    return this.members.list(t, q);
  }

  @Can('employee.read') @Get(':id')
  get(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string) {
    return this.members.get(t, id);
  }

  @AllowLapsed() @Can('employee.update') @Patch(':id')
  update(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Body() dto: UpdateMemberDto, @Meta() m: RequestMeta) {
    return this.members.update(t, id, dto, m);
  }
}

@ApiTags('Invitations')
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Can('employee.invite') @Get()
  list(@Tenant() t: TenantContext, @Query() q: InvitationQuery) {
    return this.invitations.list(t, q);
  }

  @Can('employee.invite') @Post()
  invite(@Tenant() t: TenantContext, @Body() dto: InviteDto, @Meta() m: RequestMeta) {
    return this.invitations.invite(t, dto, m);
  }

  @Can('employee.invite') @Post(':id/resend') @HttpCode(200)
  resend(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.invitations.resend(t, id, m);
  }

  @AllowLapsed() @Can('employee.invite') @Post(':id/cancel') @HttpCode(200)
  cancel(@Tenant() t: TenantContext, @Param('id', UuidPipe) id: string, @Meta() m: RequestMeta) {
    return this.invitations.cancel(t, id, m);
  }

  @Public() @RateLimit(30, 900) @Post('preview') @HttpCode(200)
  preview(@Body() dto: InvitationTokenDto) {
    return this.invitations.preview(dto.token);
  }

  @UserRoute() @RateLimit(30, 900) @Post('accept') @HttpCode(200)
  accept(@Auth() u: AuthUser, @Body() dto: InvitationTokenDto, @Meta() m: RequestMeta) {
    return this.invitations.accept(u, dto.token, m);
  }
}
