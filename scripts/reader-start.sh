#!/usr/bin/env bash
# The hosted instance on Fly (fly.toml, docs/runbooks/hosted-read.md): one instance, two doors (R-S192-1).
# The reader listens on 127.0.0.1 only. The HTTP front (packages/mcp --transport http) listens on PORT, serves
# POST /mcp and relays GET /read and GET /ready to the reader. If either process exits, the other is stopped
# and the script exits non-zero, so the machine restarts.
# Every variable below is a Fly secret, set by Fly, or set in fly.toml; none is in the repo.
set -euo pipefail

: "${READER_ARBITRUM_RPC_URL:?}" "${READER_ARBITRUM_GROUNDING_RPC_URL:?}"
: "${READER_BASE_RPC_URL:?}" "${READER_BASE_GROUNDING_RPC_URL:?}" "${READER_POLYGON_RPC_URL:?}" "${READER_POLYGON_GROUNDING_RPC_URL:?}" "${READER_OPTIMISM_RPC_URL:?}" "${READER_OPTIMISM_GROUNDING_RPC_URL:?}" "${READER_LINEA_RPC_URL:?}" "${READER_LINEA_GROUNDING_RPC_URL:?}"
: "${MCP_CLIENT_IP_HEADER:?set it to the client-IP header the edge overwrites}"
: "${DATABASE_URL:?}" "${PORT:?}" "${FLY_IMAGE_REF:?}"
export PONDER_TELEMETRY_DISABLED=true
READER_PORT=42069
# The deployment's image tag (registry.fly.io/<app>:deployment-<id>), one per deploy; Ponder allows 45 characters.
ref=${FLY_IMAGE_REF%%@*}
SCHEMA=${READER_SCHEMA:-$(printf '%s' "${ref##*:}" | tr 'A-Z' 'a-z' | cut -c1-45)}
# READER_SCHEMA resumes an existing schema; Ponder refuses it unless the build id matches (R-S202-4, S202)

# An index build under a spend budget (packages/reader/lib/build-guard.ts). READER_BUILD_BUDGET_UNITS is the one setting:
# the most compute units the whole build may use on the metered (grounding) legs, over every restart. Set, even to an
# empty value, every metered request goes through the guard, which counts it first. When the guard ends, for any reason,
# the build is stopped and this script exits 0, so an on-failure restart policy leaves the machine stopped.
# Unset: no guard, and nothing below changes.
GUARD_PID=
stay_stopped() {
  echo "build guard: the build is stopped and stays stopped" >&2
  kill $(jobs -p) 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -z "$(jobs -pr)" ] && break; sleep 1; done
  kill -9 $(jobs -p) 2>/dev/null || true
  exit 0
}
if [ -n "${READER_BUILD_BUDGET_UNITS+set}" ]; then
  GUARD_PORT=42070
  BUILD_SCHEMA="$SCHEMA" node --experimental-strip-types --disable-warning=ExperimentalWarning packages/reader/scripts/build-guard.ts "$GUARD_PORT" &
  GUARD_PID=$!
  until (exec 3<>"/dev/tcp/127.0.0.1/$GUARD_PORT") 2>/dev/null; do
    kill -0 "$GUARD_PID" 2>/dev/null || stay_stopped
    sleep 0.2
  done
  for v in $(compgen -e | grep -E '^READER_[A-Z]+_GROUNDING_RPC_URL$'); do export "$v=http://127.0.0.1:$GUARD_PORT/$v"; done
fi

# Row C: every RPC leg is checked before Ponder starts; a leg that does not answer is named in a warning, and the start goes on.
# R-S211-1: a leg refused on credentials (HTTP 401/403) exits the check 78 instead, and set -e ends the start here.
node --experimental-strip-types --disable-warning=ExperimentalWarning packages/reader/scripts/check-rpc.ts

# A schema per deployment, as Ponder's guide for hosted deploys sets it, so a redeploy indexes beside the running one; the
# views schema "reader" always points at the live deployment. Ponder reads PORT before --port, so it is unset
# for the reader: PORT is the front's.
(cd packages/reader && exec env -u PORT node_modules/.bin/ponder start --schema "$SCHEMA" --views-schema reader --hostname 127.0.0.1 --port "$READER_PORT") &
# The reader's PID (the subshell execs into it): the front's GET /live watches the process, not its event loop (R-S194-15).
NABLAZ_READER_PID=$! NABLAZ_READER_URL="http://127.0.0.1:$READER_PORT" node --experimental-strip-types --disable-warning=ExperimentalWarning packages/mcp/src/main.ts --transport http &

status=0
ended=
wait -n -p ended || status=$?
if [ -n "$GUARD_PID" ] && { [ "$ended" = "$GUARD_PID" ] || ! kill -0 "$GUARD_PID" 2>/dev/null; }; then stay_stopped; fi
kill $(jobs -p) 2>/dev/null || true
wait || true
exit $((status == 0 ? 1 : status))
