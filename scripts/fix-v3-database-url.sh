#!/usr/bin/env bash
# fix-v3-database-url.sh — S255. nablaz-reader-v3 ONLY. Replaces its DATABASE_URL (the pooled URL that
# fly mpg attach set: pgbouncer.<cluster>.flympg.net) with the same credentials on the DIRECT host
# (direct.<cluster>.flympg.net), built inside the running V3 machine from its own DATABASE_URL. No value is
# printed. Stages it, prints names and digests only, then binds it to the one machine with machine update.
# Never touches nablaz-reader-next, nablaz-reader or cluster zp2wjrelx350dn4q.
# Run only after probe-db-host.sh printed, for nablaz-reader-v3:
#   pooler_host=true direct_host=false flympg_net=true cluster_nvwq9oz34g4r3kl1=true and port unset or 5432.
set -euo pipefail
set +x
export FLY_NO_UPDATE_CHECK=1
DST=nablaz-reader-v3
MACHINE=8e0e0ea7496e28
ATTACH_DIGEST=feb916f9

fail() { echo "STOP: $1" >&2; exit 1; }
fly version | grep -qE 'v0\.5\.(32|35)( |$)' || fail "fly version is not v0.5.32 or v0.5.35"

# 1. Before: DATABASE_URL's row (name, digest, status). It must still be the attach's (digest feb916f9...).
BEFORE=$(fly secrets list -a "$DST" | grep -E '(^|[^A-Z_])DATABASE_URL([^A-Z_]|$)' || true)
[ -n "$BEFORE" ] || fail "$DST has no DATABASE_URL row"
echo "before: $BEFORE"
grep -q "$ATTACH_DIGEST" <<<"$BEFORE" || fail "DATABASE_URL on $DST is not the attach's ($ATTACH_DIGEST...): state differs from what was read"

# 2. Inside the V3 machine: take its own DATABASE_URL, check it is the pooled host of nvwq9oz34g4r3kl1 on port
#    unset or 5432, swap the host prefix pgbouncer. -> direct. (nothing else changes: user, password, database,
#    query), and print it base64-encoded behind a marker. On any other shape, print booleans only and exit.
#    No backslash in the -C string.
RAW=$(fly ssh console -a "$DST" -C "node -e \"const nl=String.fromCharCode(10); const cr=String.fromCharCode(13); const v=process.env.DATABASE_URL||''; const u=new URL(v||'postgres://x'); const h=u.hostname; const ok=v!=='' && !v.includes(nl) && !v.includes(cr) && h.startsWith('pgbouncer.') && h.endsWith('.flympg.net') && h.includes('nvwq9oz34g4r3kl1') && (u.port===''||u.port==='5432'); if(!ok){console.log('NZREFUSED set='+(v!=='')+' pooler_host='+h.startsWith('pgbouncer.')+' flympg_net='+h.endsWith('.flympg.net')+' cluster_nvwq9oz34g4r3kl1='+h.includes('nvwq9oz34g4r3kl1')+' port_ok='+(u.port===''||u.port==='5432'));process.exit(4)} u.hostname='direct.'+h.slice(10); console.log('NZB64:'+Buffer.from('DATABASE_URL='+u.toString()+nl).toString('base64'))\"") \
  || { printf '%s\n' "$RAW" | tr -d '\r' | grep '^NZREFUSED' >&2 || true; unset RAW; fail "the read inside $DST refused or failed (booleans only above); nothing staged"; }

B64=$(printf '%s\n' "$RAW" | tr -d '\r' | sed -n 's/^NZB64://p')
unset RAW
[ -n "$B64" ] || fail "no NZB64 line came back from $DST"
LINES=$(printf '%s' "$B64" | base64 --decode) || fail "the answer did not decode"
unset B64
[ "$(printf '%s\n' "$LINES" | wc -l | tr -d ' ')" = 1 ] || { unset LINES; fail "not exactly one line"; }
[ "$(printf '%s\n' "$LINES" | cut -d= -f1)" = DATABASE_URL ] || { unset LINES; fail "the line is not DATABASE_URL"; }

# 3. Stage it on nablaz-reader-v3 only, over stdin. Output discarded.
printf '%s\n' "$LINES" | fly secrets import -a "$DST" --stage > /dev/null || { unset LINES; fail "secrets import into $DST failed"; }
unset LINES

# 4. After: the row must have a new digest.
AFTER=$(fly secrets list -a "$DST" | grep -E '(^|[^A-Z_])DATABASE_URL([^A-Z_]|$)' || true)
echo "after:  $AFTER"
[ -n "$AFTER" ] && [ "$AFTER" != "$BEFORE" ] && ! grep -q "$ATTACH_DIGEST" <<<"$AFTER" || fail "DATABASE_URL digest did not change; machine not touched"

# 5. Bind: machine update (R-S194-14: staged secrets bind via fly machine update). With --yes flyctl sends the
#    app's latest secrets version (MinSecretsVersion) and replaces the machine. This restarts the one machine.
fly machine update "$MACHINE" -a "$DST" --yes
fly secrets list -a "$DST"
