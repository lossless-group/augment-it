// A throwaway in-memory SurrealDB for canonical-CRUD tests.
//
// Spawns `surreal start … memory` (the CLI already on the box) on a random
// local port, connects the repo's own surrealdb SDK, applies the resolver's
// schema DDL, and returns the db handle plus a stop(). The process is
// in-memory and killed in teardown — ZERO persistent data, and it never
// touches the shared cloud instance (the harness only ever dials
// 127.0.0.1). Verified 2026-07-30: the installed v3 server and the repo's
// v2.0.4 SDK interoperate, including the array::union semantics createDomain
// relies on — no SurrealDB upgrade required.
//
// The schema DDL below mirrors ensureDomainSchema() in
// services/record-surrealdb-resolver/src/domains.ts (which is module-private
// and process-flag-guarded, so it can't be reused directly against a second
// fresh DB in one worker). If that DDL changes, mirror it here.
//
// On a 4.x server the test database is created at compatibility level 3, the
// level an upgraded production database keeps (see pinCompatibilityLevel3).

import { spawn, type ChildProcess } from 'node:child_process';
import { Surreal } from 'surrealdb';

const SCHEMA_DDL = `
  DEFINE TABLE IF NOT EXISTS domains SCHEMALESS;
  DEFINE INDEX IF NOT EXISTS domain_type_slug ON domains FIELDS type, slug UNIQUE;
  DEFINE TABLE IF NOT EXISTS sources SCHEMALESS;
  DEFINE INDEX IF NOT EXISTS source_norm_url ON sources FIELDS normalized_url UNIQUE;
  DEFINE TABLE IF NOT EXISTS source_usages SCHEMALESS;
  DEFINE INDEX IF NOT EXISTS usage_lookup ON source_usages FIELDS client_slug, domain_type, domain_slug;
  DEFINE TABLE IF NOT EXISTS tag_vocab SCHEMALESS;
  DEFINE INDEX IF NOT EXISTS tag_vocab_uq ON tag_vocab FIELDS client_slug, tag UNIQUE;
`;

export type EphemeralSurreal = { db: Surreal; stop: () => Promise<void> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pick a pseudo-random high port. Collisions are rare and surface as a
 *  failed health poll, which the caller retries by spawning again. */
function randomPort(): number {
  return 18000 + Math.floor((process.pid * 7 + Date.now()) % 20000);
}

async function waitForHealth(port: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) });
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await sleep(150);
  }
  throw new Error(`ephemeral surreal never became healthy on :${port}`);
}

/** Major version of the server the SDK is connected to (e.g. 4 for
 *  "surrealdb-4.0.1"). */
async function serverMajor(db: Surreal): Promise<number> {
  const v = await db.version();
  const raw = typeof v === 'string' ? v : String((v as { version?: string }).version ?? '');
  const m = /(\d+)\.\d+\.\d+/.exec(raw);
  if (!m) throw new Error(`could not read a server version from ${JSON.stringify(v)}`);
  return Number(m[1]);
}

/** On 4.x, create the test database at compatibility level 3 before using it.
 *
 *  A database that SurrealDB 4.0 creates starts at level 4, where a SCHEMAFULL
 *  table holding records refuses a field change without MIGRATE EXISTING ROWS.
 *  Production, once upgraded from 3.x, keeps its databases at level 3. Without
 *  this the 4.x CI job would test schema rules production does not have.
 *  3.x has no COMPATIBILITY clause, and every database there already behaves
 *  as level 3, so this is a no-op below 4. */
async function pinCompatibilityLevel3(db: Surreal, database: string): Promise<void> {
  if ((await serverMajor(db)) < 4) return;
  await db.query(
    `DEFINE NAMESPACE IF NOT EXISTS test; USE NS test; DEFINE DATABASE IF NOT EXISTS ${database} COMPATIBILITY 3;`,
  );
}

export async function startEphemeralSurreal(): Promise<EphemeralSurreal> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const port = randomPort() + attempt;
    const proc: ChildProcess = spawn(
      'surreal',
      ['start', '--user', 'root', '--pass', 'root', '--bind', `127.0.0.1:${port}`, 'memory'],
      { stdio: 'ignore' },
    );
    try {
      await waitForHealth(port);
      const db = new Surreal();
      await db.connect(`ws://127.0.0.1:${port}/rpc`);
      await db.signin({ username: 'root', password: 'root' });
      await pinCompatibilityLevel3(db, `t${port}`);
      await db.use({ namespace: 'test', database: `t${port}` });
      await db.query(SCHEMA_DDL);
      const stop = async () => {
        try {
          await db.close();
        } catch {
          // ignore
        }
        proc.kill('SIGKILL');
      };
      return { db, stop };
    } catch (err) {
      lastErr = err;
      proc.kill('SIGKILL');
      await sleep(100);
    }
  }
  throw new Error(`could not start ephemeral surreal after 3 attempts: ${String(lastErr)}`);
}
