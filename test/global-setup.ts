import { Client } from 'pg';
import { migrate } from '../scripts/migrate';
import './env';

export default async function () {
  const url = new URL(process.env.DATABASE_URL!);
  const name = url.pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error('Refusing to reset a database whose name does not end with _test');
  const admin = new URL(url.toString());
  admin.pathname = '/postgres';
  const db = new Client({ connectionString: admin.toString() });
  await db.connect();
  await db.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await db.query(`CREATE DATABASE "${name}"`);
  await db.end();
  await migrate(url.toString());
}
