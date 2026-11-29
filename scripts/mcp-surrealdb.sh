#!/usr/bin/env bash
# Connects Claude Code to the MCP server built into this repo's SurrealDB Cloud
# instance. Invoked by Claude Code as the `surrealdb` MCP server's command
# (see ../.mcp.json) — never run by hand.
#
# WHY NOT THE DOCKER IMAGE ANY MORE. We used to run surrealdb/surrealmcp:latest.
# That repo is archived (last push 2026-07-31) and will not get fixes, including
# the MCP statement-injection fix (GHSA-cr79-9p8r-p5wx) that shipped only in the
# built-in server. Since SurrealDB 3.1 every running server answers MCP itself
# at POST /mcp, authenticated like /sql (HTTP Basic, plus surreal-ns/surreal-db
# for a database-level user). Docs:
#   https://surrealdb.com/docs/integrate/ai-agents/mcp/embedded
#
# Claude Code speaks HTTP MCP natively, but its .mcp.json can only read the URL
# and credentials from the launching shell's environment, not from our .env.
# So this script stays a stdio command and bridges to the instance's /mcp with
# mcp-remote (pinned below). The credentials go to mcp-remote through its
# environment; the header argument holds the literal ${SURREAL_MCP_AUTH}, which
# mcp-remote expands itself, so the password never appears in the process list.
#
# Sources .env relative to this script's own location (not $PWD) so it works
# regardless of which directory `claude` was started from, and independent
# of whether the launching shell happens to have SURREAL_* already exported.
# .env is gitignored; nothing here reads or writes secrets to a committed file.
#
# Auth level: the SDK code signs in with username/password and no namespace or
# database, i.e. as a root-level user, and Basic auth here does the same. If
# SURREAL_USER is ever a database-level user, /mcp (like /sql) also needs
# `surreal-auth-ns` and `surreal-auth-db` headers, or it answers 401.
#
# STATUS: the /mcp request shape (Basic auth, surreal-ns/surreal-db, `query`
# tool) was checked with curl against local 3.2.0 and 4.0.1 servers. The
# mcp-remote bridge itself and the Cloud instance were NOT exercised (Cloud
# answered 503 when this was written). Things to watch on first use:
#   - the instance must run SurrealDB 3.1 or later, or /mcp does not exist;
#   - the built-in server rejects a non-loopback Host with
#     `403 Forbidden: Host header is not allowed` unless the server sets
#     SURREAL_MCP_ALLOWED_HOSTS. If Cloud does not set it for us, use the hosted
#     server instead (https://surrealdb.com/docs/integrate/ai-agents/mcp):
#       claude mcp add --transport http surrealdb https://mcp.surrealdb.com
#     It signs in with your Surreal ID in a browser, so nothing goes in a file.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/../.env"

if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

required=(SURREAL_URL SURREAL_NS SURREAL_DB SURREAL_USER SURREAL_PASS)
for var in "${required[@]}"; do
  if [ -z "${!var:-}" ]; then
    echo "mcp-surrealdb.sh: missing $var (checked $ENV_FILE)" >&2
    exit 1
  fi
done

# SURREAL_URL is the SDK's WebSocket endpoint (wss://<host>/rpc). /mcp lives
# on the same host over HTTP(S).
base="${SURREAL_URL%/}"
base="${base%/rpc}"
case "$base" in
  wss://*) base="https://${base#wss://}" ;;
  ws://*)  base="http://${base#ws://}" ;;
esac
MCP_URL="${SURREAL_MCP_URL:-$base/mcp}"

SURREAL_MCP_AUTH="Basic $(printf '%s:%s' "$SURREAL_USER" "$SURREAL_PASS" | base64 | tr -d '\n')"
export SURREAL_MCP_AUTH SURREAL_NS SURREAL_DB

# Pinned rather than @latest, so an upstream release cannot change what runs
# against the canonical layer without a commit here.
MCP_REMOTE_VERSION="0.17.2"

# Single-quoted on purpose: mcp-remote, not bash, expands these.
# shellcheck disable=SC2016
exec npx -y "mcp-remote@${MCP_REMOTE_VERSION}" "$MCP_URL" \
  --transport http-only \
  --header 'Authorization:${SURREAL_MCP_AUTH}' \
  --header 'surreal-ns:${SURREAL_NS}' \
  --header 'surreal-db:${SURREAL_DB}'

# --- Fallback: the archived surrealmcp image ---------------------------------
# Kept until the launcher above is confirmed against the Cloud instance. To use
# it, comment out the `exec npx` block above and uncomment this one.
#
# exec docker run --rm -i --pull always \
#   -e SURREALDB_URL="$SURREAL_URL" \
#   -e SURREALDB_NS="$SURREAL_NS" \
#   -e SURREALDB_DB="$SURREAL_DB" \
#   -e SURREALDB_USER="$SURREAL_USER" \
#   -e SURREALDB_PASS="$SURREAL_PASS" \
#   surrealdb/surrealmcp:latest start
