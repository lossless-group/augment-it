// setClientBrief runs `UPSERT relevance_briefs … WHERE client = $client`.
// SurrealDB 4.0 changed how UPSERT … WHERE decides whether to create a record,
// and an UPSERT that creates a record now reports schema errors. These tests
// pin the behaviour we rely on, so the 4.x CI job shows whether it still holds:
// the first set creates exactly one row per client, a second set updates that
// row in place, and clients never see each other's brief.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Surreal } from 'surrealdb';
import { getClientBrief, setClientBrief } from '../src/resolver';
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

async function rowsFor(client: string): Promise<number> {
  const r = await db.query('SELECT VALUE id FROM relevance_briefs WHERE client = $client', { client });
  return ((r?.[0] as unknown[]) ?? []).length;
}

describe('client.brief — UPSERT … WHERE', () => {
  test('the first set creates one row for the client', async () => {
    const got = await setClientBrief(db, { client: 'humain-vc', brief: '  first draft  ' });
    expect(got.brief).toBe('first draft');
    expect(got.updated_at).not.toBeNull();
    expect(await rowsFor('humain-vc')).toBe(1);
  });

  test('a second set updates that row instead of adding another', async () => {
    const got = await setClientBrief(db, { client: 'humain-vc', brief: 'second draft' });
    expect(got.brief).toBe('second draft');
    expect(await rowsFor('humain-vc')).toBe(1);
  });

  test('another client gets its own row and does not touch the first', async () => {
    await setClientBrief(db, { client: 'reach-edu', brief: 'reach brief' });
    expect(await rowsFor('reach-edu')).toBe(1);
    expect((await getClientBrief(db, 'humain-vc')).brief).toBe('second draft');
    expect((await getClientBrief(db, 'reach-edu')).brief).toBe('reach brief');
  });

  // Runs after a set on purpose: on 3.2+ a SELECT on a table nothing has
  // written yet raises "table does not exist" rather than returning [].
  test('a client with no brief reads null', async () => {
    const got = await getClientBrief(db, 'nobody');
    expect(got.brief).toBeNull();
    expect(got.updated_at).toBeNull();
  });
});
