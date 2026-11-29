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
| 1 | Read production's server version (read-only) and record it here | DB-version agent | Open |
| 2 | Inventory `DEFINE ACCESS` methods that carry signing keys | DB-version agent | Open |
| 3 | Rehearse export → local restore, and list what goes missing | DB-version agent | Open |
| 4 | Run `upgrade-check` from 3.3.5 against the restored copy | DB-version agent | Open |
| 5 | Bump `surrealdb` to 2.2.2 in all three packages; tests green on 3.x | Code agent | Open |
| 6 | Replace the archived MCP image with the built-in or hosted MCP server | Code agent | Open |
| 7 | Add `ORDER BY` to the three `LIMIT 1` queries | Code agent | Open |
| 8 | CI job against 4.0.1, with the test database at compatibility level 3 | Code agent | Open |
| 9 | Move production to 3.3.5 if below it, **with operator sign-off** | Operator | Open |
| 10 | Upgrade a copy to 4.0, then production, **with operator sign-off**; rebuild B-tree indexes | Operator | Blocked on 1–8 |

Production is never upgraded by an agent. Steps 9 and 10 need an explicit go-ahead.

## Related

- [[Grilling-on-DB-Resolver--Future-Versions]]
- `corpora-builder/context-v/issues/SurrealDB-4-Is-The-Floor-For-The-W4-Index-Layer.md`
