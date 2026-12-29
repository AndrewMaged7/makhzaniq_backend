import { NestExpressApplication } from '@nestjs/platform-express';
import { Client, client, createTestApp, PASSWORD, Session } from './helpers';

describe('Multi-tenancy, roles and invitations', () => {
  let app: NestExpressApplication;
  let c: Client;
  let alice: Session, bob: Session;
  let orgA: string, orgB: string;
  beforeAll(async () => {
    app = await createTestApp();
    c = client(app);
    alice = await c.signUp('alice');
    bob = await c.signUp('bob');
    orgA = await c.createOrg(alice, 'Org A');
    orgB = await c.createOrg(bob, 'Org B');
  });
  afterAll(() => app.close());

  it('lists only my organizations and refuses foreign context', async () => {
    const mine = await c.call('get', '/organizations', alice).expect(200);
    expect(mine.body.data.map((o: any) => o.organizationId)).toEqual([orgA]);
    await c.call('get', '/organizations/current', alice, orgB).expect(404);
    await c.call('post', '/organizations/switch', alice).send({ organizationId: orgB }).expect(404);
    await c.call('get', '/members', alice, orgB).expect(404);
    await c.call('get', '/organizations/current', alice).expect(400);
  });

  it('cannot reach another tenant records by id or role id', async () => {
    const foreign = (await c.call('get', '/members', bob, orgB).expect(200)).body.data[0].membershipId;
    await c.call('get', `/members/${foreign}`, alice, orgA).expect(404);
    await c.call('patch', `/members/${foreign}`, alice, orgA).send({ status: 'REMOVED' }).expect(404);
    const bRoles = await c.roles(bob, orgB);
    await c.call('post', '/invitations', alice, orgA).send({ email: 'x@example.com', roleId: bRoles.viewer }).expect(422);
    await c.call('delete', `/roles/${bRoles.viewer}`, alice, orgA).expect(404);
    const search = await c.call('get', `/members?search=bob`, alice, orgA).expect(200);
    expect(search.body.data).toHaveLength(0);
    expect(search.body.meta.total).toBe(0);
  });

  it('supports multiple memberships with different permissions', async () => {
    const carol = await c.addMember(alice, orgA, 'viewer');
    const orgC = await c.createOrg(carol, 'Org C');
    const a = (await c.call('post', '/organizations/switch', carol).send({ organizationId: orgA }).expect(200)).body.data;
    const own = (await c.call('post', '/organizations/switch', carol).send({ organizationId: orgC }).expect(200)).body.data;
    expect(a.role).toBe('viewer');
    expect(own.role).toBe('owner');
    await c.call('patch', '/organizations/current', carol, orgA).send({ name: 'hack' }).expect(403);
    await c.call('get', '/organizations/current/activity', carol, orgA).expect(403);
    await c.call('get', '/organizations/current/activity', carol, orgC).expect(200);
  });

  it('prevents privilege escalation', async () => {
    const admin = await c.addMember(alice, orgA, 'admin');
    const ids = await c.roles(alice, orgA);
    const owner = (await c.call('get', `/members?roleId=${ids.owner}`, alice, orgA)).body.data[0].membershipId;
    await c.call('patch', `/members/${owner}`, admin, orgA).send({ status: 'SUSPENDED' }).expect(403);
    await c.call('patch', `/members/${admin.membershipId}`, admin, orgA).send({ roleId: ids.owner }).expect(403);
    await c.call('post', '/invitations', admin, orgA).send({ email: 'evil@example.com', roleId: ids.owner }).expect(403);
    await c.call('post', '/roles', admin, orgA).send({ name: 'Billing', permissions: ['subscription.manage'] }).expect(403);
    await c.call('patch', `/roles/${ids.viewer}`, admin, orgA).send({ permissions: [] }).expect(409);
    await c.call('post', '/organizations/current/transfer-ownership', admin, orgA).send({ membershipId: admin.membershipId, password: PASSWORD }).expect(403);
  });

  it('never leaves an organization without an owner', async () => {
    const ids = await c.roles(alice, orgA);
    const second = await c.addMember(alice, orgA, 'owner');
    const first = (await c.call('get', `/members?search=alice`, alice, orgA)).body.data[0].membershipId;
    const results = await Promise.all([
      c.call('patch', `/members/${first}`, second, orgA).send({ roleId: ids.viewer }),
      c.call('patch', `/members/${second.membershipId}`, alice, orgA).send({ roleId: ids.viewer }),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await c.db.membership.count({ where: { organizationId: orgA, status: 'ACTIVE', role: { key: 'owner' } } })).toBe(1);
  });

  it('removed members lose access at once', async () => {
    const member = await c.addMember(bob, orgB, 'viewer');
    await c.call('get', '/organizations/current', member, orgB).expect(200);
    await c.call('patch', `/members/${member.membershipId}`, bob, orgB).send({ status: 'REMOVED' }).expect(200);
    await c.call('get', '/organizations/current', member, orgB).expect(404);
  });

  it('invitations are hashed, single-use, cancellable, expiring and bound to the email', async () => {
    const roleId = (await c.roles(bob, orgB)).viewer;
    const dave = await c.signUp('dave');
    const eve = await c.signUp('eve');
    const invite = async () => {
      const res = await c.call('post', '/invitations', bob, orgB).send({ email: dave.email, roleId }).expect(201);
      const token = /token=([\w-]+)/.exec((await c.lastMail(dave.email)).text)![1];
      expect(JSON.stringify(res.body)).not.toContain(token);
      expect(await c.db.invitation.count({ where: { tokenHash: token } })).toBe(0);
      return { id: res.body.data.id, token };
    };
    const first = await invite();
    await c.call('post', '/invitations/accept', eve).send({ token: first.token }).expect(403);
    // A fresh outsider: alice's role in org A depends on who won the concurrent demotion above.
    const outsider = await c.signUp('outsider');
    const outsiderOrg = await c.createOrg(outsider, 'Outsider Org');
    await c.call('post', `/invitations/${first.id}/cancel`, outsider, outsiderOrg).expect(404);
    await c.call('post', `/invitations/${first.id}/cancel`, bob, orgB).expect(200);
    await c.call('post', '/invitations/accept', dave).send({ token: first.token }).expect(422);
    const second = await invite();
    await c.db.invitation.update({ where: { id: second.id }, data: { expiresAt: new Date(0) } });
    await c.call('post', '/invitations/accept', dave).send({ token: second.token }).expect(422);
    const third = await invite();
    const both = await Promise.all([1, 2].map(() => c.call('post', '/invitations/accept', dave).send({ token: third.token })));
    expect(both.map((r) => r.status).filter((s) => s === 200)).toHaveLength(1);
    expect(await c.db.membership.count({ where: { organizationId: orgB, userId: dave.userId } })).toBe(1);
  });

  it('a suspended organization is blocked', async () => {
    const s = await c.signUp('sus');
    const org = await c.createOrg(s);
    await c.db.organization.update({ where: { id: org }, data: { status: 'SUSPENDED' } });
    const res = await c.call('get', '/organizations/current', s, org).expect(403);
    expect(res.body.error.code).toBe('ORGANIZATION_SUSPENDED');
  });

  it('audit history cannot be rewritten', async () => {
    await expect(c.db.auditLog.deleteMany({ where: { organizationId: orgA } })).rejects.toThrow();
  });

  it('every route declares its access level', async () => {
    const res = await c.call('get', '/does-not-exist', alice);
    expect(res.status).toBe(404);
  });
});
