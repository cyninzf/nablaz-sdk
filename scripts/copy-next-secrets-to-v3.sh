#!/usr/bin/env bash
# copy-next-secrets-to-v3.sh — S255, CTO ruling: the Dec 4 form, values read inside the running
# nablaz-reader-next and written into nablaz-reader-v3. Run from ~/Developer/nablaz/_scratch/v3-fly
# on the founder's Mac, after step 4 (attach). Prints no value at any point.
#
# Copies EXACTLY these 11 names, by an explicit list (no pattern, no filter):
#   READER_{ARBITRUM,BASE,POLYGON,OPTIMISM,LINEA}_RPC_URL
#   READER_{ARBITRUM,BASE,POLYGON,OPTIMISM,LINEA}_GROUNDING_RPC_URL
#   MCP_CLIENT_IP_HEADER
# Sets NABLAZ_FEED=on and NABLAZ_TX=on itself. Never reads or copies DATABASE_URL (it comes from the attach).
# Never sets NABLAZ_SEARCH or SENTRY_DSN.
set -euo pipefail
set +x
export FLY_NO_UPDATE_CHECK=1
SRC=nablaz-reader-next
DST=nablaz-reader-v3

NAMES="READER_ARBITRUM_RPC_URL READER_BASE_RPC_URL READER_POLYGON_RPC_URL READER_OPTIMISM_RPC_URL READER_LINEA_RPC_URL READER_ARBITRUM_GROUNDING_RPC_URL READER_BASE_GROUNDING_RPC_URL READER_POLYGON_GROUNDING_RPC_URL READER_OPTIMISM_GROUNDING_RPC_URL READER_LINEA_GROUNDING_RPC_URL MCP_CLIENT_IP_HEADER"

fail() { echo "STOP: $1" >&2; exit 1; }

# 0. flyctl must be a version every form was read against: v0.5.32, or v0.5.35 (source compared S255).
fly version | grep -qE 'v0\.5\.(32|35)( |$)' || fail "fly version is not v0.5.32 or v0.5.35"

# 1. The destination must not already carry a name this script must never set.
#    (names and digests only; no value is in this answer)
DST_LIST=$(fly secrets list -a "$DST" --json) || fail "cannot read $DST secret names"
for bad in NABLAZ_SEARCH SENTRY_DSN; do
  grep -q "\"$bad\"" <<<"$DST_LIST" && fail "$DST already has $bad"
done
grep -q '"DATABASE_URL"' <<<"$DST_LIST" || fail "$DST has no DATABASE_URL: run the attach (step 4) first"
unset DST_LIST

# 2. Read the 11 values inside the running -next machine. The machine prints one line: a marker and the
#    NAME=VALUE lines base64-encoded, so no value appears as text; an unset or multi-line value prints
#    only its NAME (NZMISSING / NZMULTILINE) and exits non-zero. The name list here is the same explicit 11.
#    The -C string carries NO backslash: flyctl splits it with shell-word rules, under which a backslash
#    inside double quotes is dropped (S255: /[\r\n]/ arrived as /[rn]/). Newline and CR are
#    String.fromCharCode(10) and (13).
RAW=$(fly ssh console -a "$SRC" -C "node -e \"const n=['READER_ARBITRUM_RPC_URL','READER_BASE_RPC_URL','READER_POLYGON_RPC_URL','READER_OPTIMISM_RPC_URL','READER_LINEA_RPC_URL','READER_ARBITRUM_GROUNDING_RPC_URL','READER_BASE_GROUNDING_RPC_URL','READER_POLYGON_GROUNDING_RPC_URL','READER_OPTIMISM_GROUNDING_RPC_URL','READER_LINEA_GROUNDING_RPC_URL','MCP_CLIENT_IP_HEADER']; const nl=String.fromCharCode(10); const cr=String.fromCharCode(13); const unset=n.filter(k=>!process.env[k]); const multi=n.filter(k=>process.env[k]&&(process.env[k].includes(nl)||process.env[k].includes(cr))); if(unset.length||multi.length){console.log('NZMISSING:'+unset.join(','));console.log('NZMULTILINE:'+multi.join(','));process.exit(3)} console.log('NZB64:'+Buffer.from(n.map(k=>k+'='+process.env[k]).join(nl)+nl).toString('base64'))\"") \
  || { printf '%s\n' "$RAW" | tr -d '\r' | grep -E '^NZ(MISSING|MULTILINE):' >&2 || true; unset RAW; fail "the read inside $SRC failed (names only on the NZMISSING / NZMULTILINE lines above; no value is printed)"; }

B64=$(printf '%s\n' "$RAW" | tr -d '\r' | sed -n 's/^NZB64://p')
unset RAW
[ -n "$B64" ] || fail "no NZB64 line came back from $SRC"
LINES=$(printf '%s' "$B64" | base64 --decode) || fail "the answer from $SRC did not decode"
unset B64

# 3. Check the decoded names against the explicit list, in order, and count them. Names only.
GOT=$(printf '%s\n' "$LINES" | cut -d= -f1 | tr '\n' ' ' | sed 's/ $//')
[ "$GOT" = "$NAMES" ] || { unset LINES; fail "the names read back are not exactly the 11"; }
[ "$(printf '%s\n' "$LINES" | wc -l | tr -d ' ')" = 11 ] || { unset LINES; fail "not exactly 11 lines"; }

# 4. Stage the 11 copied values plus the two flags. Values go on stdin only (printf is a shell builtin:
#    no value is a process argument). --stage updates no Machine. Output discarded.
printf '%s\nNABLAZ_FEED=on\nNABLAZ_TX=on\n' "$LINES" | fly secrets import -a "$DST" --stage > /dev/null \
  || { unset LINES; fail "secrets import into $DST failed"; }
unset LINES

# 5. Read back: names and digests only.
fly secrets list -a "$DST"
