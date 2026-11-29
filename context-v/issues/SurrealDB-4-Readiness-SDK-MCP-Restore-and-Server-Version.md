---
title: "SurrealDB 4.0 readiness: SDK, MCP launcher, restore path and server version"
type: Issues
lede: "4.0 is out and one-way. Our SDK would refuse it, our MCP image is archived, our restore path drops access keys, and nobody has recorded which version production runs."
date_created: 2026-11-28
date_modified: 2026-11-28
date_authored_initial_draft: 2026-11-28
date_authored_current_draft: 2026-11-28
authors:
  - Michael Staton
augmented_with:
  - Claude Code on Claude Opus 5.5
semantic_version: 0.0.0.1
status: Open
tags:
  - Issue
  - Augment-It
  - SurrealDB
  - Breaking-Changes
  - Model-Context-Protocol
  - Canonical-Entity-Registry
site_uuid: 0ae15db2-6d56-4cf2-b7c5-b191f9291a82
hex_code: rs3lhx
publish: true
---

# SurrealDB 4.0 Readiness

## Why this exists

SurrealDB 4.0.0 shipped 2026-11-03 and 4.0.1 on 2026-11-09. Our SurrealDB Cloud instance holds the canonical layer every client shares (persons, organizations, affiliations, observations), so the upgrade is high-stakes. The upgrade from 3.x is experimental, opt-in and one-way: once 4.0 opens a datastore, no 3.x release will start on it.

We read the full [3.x to 4.0 guide](https://surrealdb.com/docs/operate/upgrading/3x-to-4x) (revised 2026-11-24) and the [4.0 release notes](https://surrealdb.com/releases/4.0) on 2026-11-28. The longer write-up is the keeping-up post *SurrealDB 4.0 — A Major Release for Our Canonical Layer* in `content/lost-in-public/keeping-up/`. This issue tracks the work in this repo.

**Decision so far: don't upgrade production to 4.0 yet.** Everything below can be done first, and most of it should be.

## Problems

### 1. We don't know which server version production runs

No blueprint, skill or config records it. The `ORDER BY` note in the SurrealDB skill calls itself a "SurrealDB 2.x requirement," while CI tests against 3.2.0. If production is below 3.3.0, it is exposed to the critical cross-tenant advisory [GHSA-w5v9-jc5f-5rmc](https://github.com/surrealdb/surrealdb/security/advisories/GHSA-w5v9-jc5f-5rmc), and it needs to move to 3.3.x regardless of 4.0. The 4.0 upgrade also expects to start from the latest 3.3, which is **3.3.5** (2026-10-29).

### 2. The JS SDK would refuse a 4.0 server

All three packages declare `surrealdb@^2.0.4` (root, `apps/person-enrichment`, `services/record-surrealdb-resolver`), and the lockfile holds **2.0.4**. SDK releases before 2.1 refuse a 4.0 server. **2.2.2** (2026-11-04) is current. It speaks CBOR v2 and 4.0's new types, and the guide says 4.0-era SDKs work against 3.x servers too, so this bump can ship on its own.

### 3. The MCP launcher runs an archived image

`scripts/mcp-surrealdb.sh` runs `surrealdb/surrealmcp:latest` with `--pull always`. The [`surrealmcp`](https://github.com/surrealdb/surrealmcp) repo is **archived**: last push 2026-07-31, last tag the v0.4.0 pre-release from 2025-09. Since 3.1, MCP has been built into the server, through `surreal db mcp` over stdio and `/mcp` over HTTP, and Cloud has a hosted MCP server. A High-rated MCP statement-injection advisory, [GHSA-cr79-9p8r-p5wx](https://github.com/surrealdb/surrealdb/security/advisories/GHSA-cr79-9p8r-p5wx), was fixed only in the built-in server in 4.0. The archived image won't receive fixes.

### 4. `LIMIT 1` without `ORDER BY`

On 4.0, a scan can split across threads, so `LIMIT` without `ORDER BY` returns *some* match rather than the first by id. Three call sites rely on the old order: `findPairEdge` in `org-relations.ts`, the `has_tag` check, and the LinkedIn lookup in `person-resolver.ts`. That's harmless when only one row can match, but duplicate persons do slip through.

### 5. Our rollback path is weaker than assumed

The only way back from a bad 4.0 upgrade is restoring an export, and the guide says:
- `DEFINE ACCESS` with a signing key **is not restored**. It has to be defined again by hand.
- `POST /import` now answers `422` on a partial import (it answered `200` on 3.x), and an import continues past failed statements.
- Table values such as `type::table('user')` in a 3.x dump are lost.
- `surreal export` against HTTP/2 endpoints "such as SurrealDB Cloud" was failing, with the fix in 4.0. It's unconfirmed whether a 4.0 CLI can export from a 3.x server.

We have never rehearsed a restore.

### 6. CI on 4.0 would run under different schema rules

A new 4.0 datastore starts its databases at **compatibility level 4**, where a `SCHEMAFULL` table holding records refuses a field change without `MIGRATE EXISTING ROWS`. An upgraded datastore stays at **level 3**. The resolver tests spawn a fresh in-memory server, so on 4.0 they would test rules production won't have.

### 7. Statements and indexes to check after any 4.0 move

- `setClientBrief` in `resolver.ts` runs `UPSERT relevance_briefs … WHERE client = $client`. 4.0 changed how `UPSERT … WHERE` decides whether to create a record, and an `UPSERT` that creates a record now reports schema errors. Expected to behave the same, but test it.
- The `observations.subject_predicate_time` index ends in a datetime (`observed_at`). Indexes built by 3.x keep text order, where a whole second sorts after its own fractions, so rebuild it after upgrading.
- A `VIEWER` user whose write would implicitly create a table now gets an IAM error. This matters for any scoped MCP role.

## Plan

| # | Step | Owner | Status |
|---|---|---|---|
| 1 | Read production's server version (read-only) and record it here | DB-version agent | **Blocked**: instance unreachable (see below) |
| 2 | Inventory `DEFINE ACCESS` methods that carry signing keys | DB-version agent | **Blocked**, same cause |
| 3 | Rehearse export → local restore, and list what goes missing | DB-version agent | Rehearsed on synthetic data; production export blocked |
| 4 | Verify the export, then start 4.0.1 with the opt-in flag on a *copy* of the datastore (`upgrade-check` doesn't exist; tooling is planned for 4.1) | DB-version agent | Rehearsed on synthetic data |
| 5 | Bump `surrealdb` to 2.2.2 in all three packages; tests green on 3.x | Code agent | Done on `fix/surrealdb-4-readiness` (`f7f62c8`) |
| 6 | Replace the archived MCP image with the built-in or hosted MCP server | Code agent | Written (`64543f3`); **never run** |
| 7 | Add `ORDER BY` to the `LIMIT 1` queries that can match more than one row | Code agent | Done (`6976840`); 13 sites |
| 8 | CI job against 4.0.1, with the test database at compatibility level 3 | Code agent | Done (`2b6e836`, `62e8aa5`); the 3.x job now runs on 3.3.5 |
| 9 | Move production to 3.3.5 if below it, **with operator sign-off** | Operator | Open |
| 10 | Upgrade a copy to 4.0, then production, **with operator sign-off**; rebuild B-tree indexes | Operator | Blocked on 1–8 |

Production is never upgraded by an agent. Steps 9 and 10 need an explicit go-ahead.

## Findings, 2026-11-28

### Production didn't respond

Read-only probes around 00:24–00:27 UTC got no answer:

- `GET /version` and `GET /health` returned **503**, over both HTTP/2 and HTTP/1.1, including after six retries 15 seconds apart.
- The WebSocket upgrade to `/rpc` returned **403**.
- The JS SDK 2.0.4 timed out.
- `surreal export` failed on `/health` with the 3.3.5 CLI and the 4.0.1 CLI alike.

The likeliest cause is that Cloud paused the instance. Resuming it is a Studio action, and an agent may not take it. **Next step: the operator checks the instance status in SurrealDB Studio and resumes it.** Then rerun rows 1–3, which are scripted and quick.

Whether a 4.0 CLI can export from this 3.x server is still unknown, because both CLIs failed before reaching the export.

### `upgrade-check` doesn't exist

The 3.3.5 and 4.0.1 binaries and Surreal CLI 1.0.0 all answer `unrecognized subcommand 'upgrade-check'`. That matches the guide, which says upgrade tooling is planned for 4.1. Row 4 is reworded to fit.

### Restore rehearsal on synthetic data

A local 3.3.5 datastore was built with a `SCHEMAFULL` table, a `UNIQUE` index, a datetime-ended index, a keyed JWT access method and a RECORD access method. It held no client data.

- **The export redacts every signing key as `KEY '[REDACTED]'`.** That includes the key a RECORD access method generates for itself, so **every record access counts as keyed**, not only JWT methods with an explicit key.
- **4.0.1 refuses the 3.x datastore without the flag**, as documented, and leaves it untouched.
- **With `SURREAL_EXPERIMENTAL_UPGRADE_FROM_3X=true` on a copy, 4.0.1 starts.** Counts came through intact, both access methods survived, and the database reported `compatibility: 3`.
- **Importing the 3.3.5 dump into a fresh 4.0.1 database fails partway**: "names the redaction placeholder as its key". The data was restored, but the database came back with **zero access methods**.

**What this means:** a rollback that restores from an export loses every access method, record access included. An upgrade-in-place on a copy keeps them. Before any 4.0 move, keep every `DEFINE ACCESS` definition, with its real key, somewhere outside the dump.

### CI pin

`.github/workflows/ci.yml` pinned `v3.2.0`, which is below 3.3.0 and so exposed to GHSA-w5v9-jc5f-5rmc. The fix branch moves the 3.x job to `v3.3.5`.

### Code fixes on `fix/surrealdb-4-readiness` (not merged)

- **Tests:** the resolver suite passed 26/26 on 3.2.0, 3.3.5 and 4.0.1, and person-enrichment passed 22/22 on 3.2.0 and 3.3.5. There were no API breaks from SDK 2.0.4 to 2.2.2. `pnpm typecheck` still fails on an existing `e2e` problem: it's missing `@types/node`. That failure came before this branch.
- **The `ORDER BY` projection rule still holds on 3.2.0.** There, `SELECT k … ORDER BY id` is a parse error, so `id` was added to those projections. 3.3.5 and 4.0.1 don't need it.
- **On 4.x, the test helper sets the database to compatibility level 3.** A dedicated test proves the setting takes effect: without it, 4.0.1 asks for `MIGRATE EXISTING ROWS`.
- **`setClientBrief`'s `UPSERT … WHERE` behaves the same on all three versions**, and a new test now pins that behaviour.
- **The MCP launcher** bridges stdio to `https://<host>/mcp` through `mcp-remote@0.17.2`, with credentials passed through the environment. The request shape was checked with curl against local 3.2.0 and 4.0.1 servers, but the bridge itself never ran, and nothing ran against Cloud. Two things could fail on first use. If production is below 3.1, it has no `/mcp`. If Cloud rejects the Host header, use the hosted server at `https://mcp.surrealdb.com` instead.
- **Side finding:** on 3.2 and later, `getClientBrief` throws if `relevance_briefs` has never been written. That's harmless in production, and it was left unchanged.

## Related

- [[Grilling-on-DB-Resolver--Future-Versions]]
- `corpora-builder/context-v/issues/SurrealDB-4-Is-The-Floor-For-The-W4-Index-Layer.md`
