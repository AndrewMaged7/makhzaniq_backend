import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { env } from '../config/env';
import { AuthController } from './auth/auth.controller';
import { AuthRepository } from './auth/auth.repository';
import { AuthService } from './auth/auth.service';
import { GoogleVerifier } from './auth/google.verifier';
import { InvitationsService } from './members/invitations.service';
import { InvitationsController, MembersController } from './members/members.controller';
import { MembersRepository } from './members/members.repository';
import { MembersService, WarehouseAssignments } from './members/members.service';
import { OrganizationsController } from './organizations/organizations.controller';
import { OrganizationsRepository } from './organizations/organizations.repository';
import { OrganizationsService } from './organizations/organizations.service';
import { TenantResolver } from './organizations/tenant.resolver';
import { RolesController } from './roles/roles.controller';
import { RolesRepository } from './roles/roles.repository';
import { RolesService } from './roles/roles.service';
import { AvatarService } from './users/avatar.service';
import { AvatarsController } from './users/avatars.controller';
import { UsersController } from './users/users.controller';
import { UsersRepository } from './users/users.repository';
import { UsersService } from './users/users.service';
import { PrismaWarehouseAssignments } from './warehouses/warehouse-assignments';

/** Phases 1 and 2: authentication, tenancy, roles, members. Everything else builds on this. */
@Global()
@Module({
  imports: [JwtModule.register({ secret: env.jwtSecret, signOptions: { algorithm: 'HS256', expiresIn: '15m', issuer: 'wms' }, verifyOptions: { algorithms: ['HS256'], issuer: 'wms' } })],
  controllers: [AuthController, AvatarsController, UsersController, OrganizationsController, RolesController, MembersController, InvitationsController],
  providers: [
    AuthService, AuthRepository, GoogleVerifier, UsersService, UsersRepository, AvatarService, OrganizationsService, OrganizationsRepository, TenantResolver,
    RolesService, RolesRepository, MembersService, MembersRepository, InvitationsService,
    { provide: WarehouseAssignments, useClass: PrismaWarehouseAssignments },
  ],
  exports: [JwtModule, AuthService, OrganizationsService, OrganizationsRepository, TenantResolver, InvitationsService],
})
export class IdentityModule {}
