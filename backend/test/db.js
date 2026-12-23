// Each test gets its own schema in the TEST database, dropped when the test ends,
// so test files can run side by side and never touch the real data.
import crypto from 'node:crypto';
import { ensureBetBurgerSchema } from '../src/projects/betburger/index.js';
import { openDb } from '../src/common/db/portal.js';

export async function testDb(t) {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!name.endsWith('_test')) throw new Error(`Refusing to run tests on database "${name}": TEST_DATABASE_URL must name a *_test database`);
  const schema = `t_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  const db = await openDb(url, schema);
  t.after(async () => {
    await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await db.end();
  });
  await ensureBetBurgerSchema(db);
  return db;
}
