/**
 * Grants or revokes platform administrator rights. Server access is the only way to do this: there is
 * no API for it. The person first registers and verifies their email like any user.
 *
 *   node dist/scripts/create-platform-admin.js <email> [--revoke]
 */
import { Client } from 'pg';

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  const grant = !process.argv.includes('--revoke');
  const url = process.env.DATABASE_URL;
  if (!url || !email) throw new Error('Usage: DATABASE_URL=... node dist/scripts/create-platform-admin.js <email> [--revoke]');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    await db.query('BEGIN');
    const { rows } = await db.query(
      `UPDATE "User" SET "isPlatformAdmin" = $2, "updatedAt" = now() AT TIME ZONE 'UTC' WHERE email = $1 AND status = 'ACTIVE' RETURNING id`,
      [email, grant],
    );
    if (!rows.length) throw new Error('No active, verified account with this email');
    // Existing sessions must sign in again with the new rights.
    await db.query(`UPDATE "Session" SET "revokedAt" = now() AT TIME ZONE 'UTC' WHERE "userId" = $1 AND "revokedAt" IS NULL`, [rows[0].id]);
    await db.query(
      `INSERT INTO "AuditLog" (id, "actorUserId", action, entity, "entityId", "createdAt") VALUES (gen_random_uuid(), $1::uuid, $2, 'user', $3, now() AT TIME ZONE 'UTC')`,
      [rows[0].id, grant ? 'platform.admin_granted' : 'platform.admin_revoked', rows[0].id],
    );
    await db.query('COMMIT');
    console.log(`${grant ? 'Granted' : 'Revoked'} platform administrator: ${email}`);
  } finally {
    await db.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
