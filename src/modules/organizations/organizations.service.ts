import { Injectable } from '@nestjs/common';
import { Organization } from '@prisma/client';
import { RequestMeta, TenantContext } from '../../common/context';
import { Errors } from '../../common/errors';
import { lockOrganization, PrismaService, Tx } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { FilesService } from '../files/files.service';
import { RolesRepository } from '../roles/roles.repository';
import { CreateOrganizationDto, OrganizationSettingsDto, SetupStepDto, TransferOwnershipDto, UpdateOrganizationDto } from './organizations.dto';
import { OrganizationsRepository } from './organizations.repository';
import { readSettings } from './settings';
import { TenantResolver } from './tenant.resolver';

/** Lets later modules (billing) take part in the creation transaction without this module knowing them. */
export type TrialDevice = { userId: string; platform: string; deviceId: string };
type CreationHook = (organizationId: string, tx: Tx, device?: TrialDevice) => Promise<void>;

const MAX_OWNED = Number(process.env.MAX_ORGANIZATIONS_PER_USER ?? 5);

@Injectable()
export class OrganizationsService {
  private readonly creationHooks: CreationHook[] = [];

  constructor(
    private readonly db: PrismaService,
    private readonly repo: OrganizationsRepository,
    private readonly roles: RolesRepository,
    private readonly tenants: TenantResolver,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly files: FilesService,
  ) {}

  onCreate(hook: CreationHook) {
    this.creationHooks.push(hook);
  }

  /** Tax details are only shown to people who may edit the organization. */
  private view(o: Organization, permissions: ReadonlySet<string>) {
    const { settings, taxNumber, createdById, ...rest } = o;
    return { ...rest, ...(permissions.has('organization.update') ? { taxNumber } : {}) };
  }

  async listMine(userId: string) {
    const memberships = await this.repo.membershipsOf(userId);
    // Scoped members are told how many warehouses they can work in, not how many exist.
    const counts = await Promise.all(
      memberships.map((m) =>
        m.role.allWarehouses
          ? this.db.warehouse.count({ where: { organizationId: m.organizationId, status: { not: 'ARCHIVED' } } })
          : this.db.membershipWarehouse.count({ where: { organizationId: m.organizationId, membershipId: m.id } }),
      ),
    );
    return memberships.map((m, i) => ({
      organizationId: m.organizationId, name: m.organization.name, status: m.organization.status,
      logoUrl: m.organization.logoFileId && m.organization.status === 'ACTIVE' ? this.files.signedUrl(m.organization.logoFileId) : null,
      role: m.role.name, roleKey: m.role.key, warehouseCount: counts[i],
    }));
  }

  async create(userId: string, dto: CreateOrganizationDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      // Lock the user so parallel requests cannot bypass the cap (and farm free trials).
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId}::uuid FOR UPDATE`;
      if ((await tx.organization.count({ where: { createdById: userId } })) >= MAX_OWNED) {
        throw Errors.conflict('ORGANIZATION_LIMIT', 'You reached the maximum number of organizations per account');
      }
      const { deviceId, platform, ...fields } = dto;
      const org = await tx.organization.create({ data: { ...fields, createdById: userId } });
      const roleId = await this.roles.seedSystemRoles(org.id, tx);
      const membership = await tx.membership.create({ data: { organizationId: org.id, userId, roleId } });
      for (const hook of this.creationHooks) await hook(org.id, tx, deviceId && platform ? { userId, platform, deviceId } : undefined);
      await this.audit.log({ organizationId: org.id, actorUserId: userId, action: 'organization.created', entity: 'organization', entityId: org.id }, meta, tx);
      return { organizationId: org.id, name: org.name, membershipId: membership.id, role: 'Owner', setupStep: 0, setupCompleted: false };
    });
  }

  async context(userId: string, organizationId: string) {
    const t = await this.tenants.resolve(userId, organizationId);
    const org = await this.repo.find(organizationId);
    return {
      organization: this.view(org, t.permissions), membershipId: t.membershipId, role: t.roleKey,
      permissions: [...t.permissions], warehouseIds: t.warehouseIds,
    };
  }

  async details(t: TenantContext) {
    const [org, members, owners] = await Promise.all([
      this.repo.find(t.organizationId),
      this.db.membership.count({ where: { organizationId: t.organizationId, status: 'ACTIVE' } }),
      this.db.membership.findMany({ where: { organizationId: t.organizationId, status: 'ACTIVE', role: { key: 'owner' } }, select: { user: { select: { name: true } } } }),
    ]);
    return { ...this.view(org, t.permissions), memberCount: members, owners: owners.map((o) => o.user.name) };
  }

  async update(t: TenantContext, dto: UpdateOrganizationDto, meta: RequestMeta) {
    if ((dto.taxNumber !== undefined || dto.currency !== undefined) && t.roleKey !== 'owner') {
      throw Errors.forbidden('Only an owner can change legal or currency details');
    }
    return this.db.$transaction(async (tx) => {
      const org = await this.repo.update(t.organizationId, { ...dto }, tx);
      await this.audit.log({ organizationId: org.id, actorUserId: t.userId, action: 'organization.updated', entity: 'organization', entityId: org.id, metadata: { fields: Object.keys(dto) } }, meta, tx);
      return this.view(org, t.permissions);
    });
  }

  async settings(t: TenantContext) {
    return readSettings((await this.repo.find(t.organizationId)).settings);
  }

  async updateSettings(t: TenantContext, dto: OrganizationSettingsDto, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const before = readSettings((await this.repo.find(t.organizationId, tx)).settings);
      const after = { ...before, ...dto };
      await this.repo.update(t.organizationId, { settings: after }, tx);
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'organization.settings_updated', entity: 'organization', entityId: t.organizationId, metadata: { before: { ...before }, after: { ...after } } }, meta, tx);
      return after;
    });
  }

  async setup(t: TenantContext, dto: SetupStepDto) {
    const org = await this.repo.update(t.organizationId, { setupStep: dto.step, setupCompleted: dto.completed });
    return { setupStep: org.setupStep, setupCompleted: org.setupCompleted };
  }

  async transferOwnership(t: TenantContext, dto: TransferOwnershipDto, meta: RequestMeta) {
    if (t.roleKey !== 'owner') throw Errors.forbidden('Only an owner can transfer ownership');
    if (dto.membershipId === t.membershipId) throw Errors.invalid('SAME_MEMBER', 'Choose another member');
    await this.auth.confirmPassword(t.userId, dto.password);
    return this.db.$transaction(async (tx) => {
      await lockOrganization(tx, t.organizationId);
      const target = await tx.membership.findFirst({ where: { id: dto.membershipId, organizationId: t.organizationId, status: 'ACTIVE' } });
      if (!target) throw Errors.notFound();
      const roles = await tx.role.findMany({ where: { organizationId: t.organizationId, key: { in: ['owner', 'admin'] } } });
      const id = (key: string) => roles.find((r) => r.key === key)!.id;
      // The actor must still be an owner once the lock is held.
      const self = await tx.membership.findFirst({ where: { id: t.membershipId, status: 'ACTIVE', roleId: id('owner') } });
      if (!self) throw Errors.forbidden();
      if (self.id === target.id) throw Errors.invalid('SAME_MEMBER', 'Choose another member');
      await tx.membership.update({ where: { id: target.id }, data: { roleId: id('owner') } });
      await tx.membership.update({ where: { id: self.id }, data: { roleId: id('admin') } });
      await this.audit.log({ organizationId: t.organizationId, actorUserId: t.userId, action: 'organization.ownership_transferred', entity: 'membership', entityId: target.id }, meta, tx);
      return { ownerMembershipId: target.id };
    });
  }
}
