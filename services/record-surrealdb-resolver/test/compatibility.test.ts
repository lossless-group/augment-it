// The harness must give every test the schema rules production has. On a 4.x
// server it creates the test database at compatibility level 3 (an upgraded
// production database stays at 3); this proves it did. At level 4 the field
// change below is refused without MIGRATE EXISTING ROWS. At level 3, and on
// every 3.x server, it is accepted and the stored value is kept.

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Surreal } from 'surrealdb';
import { startEphemeralSurreal, type EphemeralSurreal } from './helpers/ephemeral-surreal';

let harness: EphemeralSurreal;
let db: Surreal;

beforeAll(async () => {
  harness = await startEphemeralSurreal();
  db = harness.db;
}, 30_000);

afterAll(async () => {
  await harness?.stop();
});

test('a field change existing records do not satisfy is accepted, as on 3.x', async () => {
  await db.query(`
    DEFINE TABLE compat_probe SCHEMAFULL;
    DEFINE FIELD n ON compat_probe TYPE string;
    CREATE compat_probe:one SET n = 'kept';
  `);
  await db.query('DEFINE FIELD OVERWRITE n ON compat_probe TYPE int;');
  const r = await db.query('SELECT VALUE n FROM ONLY compat_probe:one;');
  expect(r?.[0]).toBe('kept');
});
