#!/usr/bin/env bash
# probe-db-host.sh — S255, read-only. For nablaz-reader-next and nablaz-reader-v3, reads DATABASE_URL inside the
# running machine and prints true/false facts about its HOST and its port only. Never prints the URL, the host,
# the user, the password or the database name. Changes nothing.
# The -C string carries no backslash (flyctl splits it with shell-word rules).
set -euo pipefail
set +x
export FLY_NO_UPDATE_CHECK=1
fly version | grep -qE 'v0\.5\.(32|35)( |$)' || { echo "STOP: fly version is not v0.5.32 or v0.5.35" >&2; exit 1; }

for APP in nablaz-reader-next nablaz-reader-v3; do
  OUT=$(fly ssh console -a "$APP" -C "node -e \"const v=process.env.DATABASE_URL; if(!v){console.log('NZPROBE set=false');process.exit(0)} const u=new URL(v); const h=u.hostname; console.log('NZPROBE set=true pooler_host='+h.startsWith('pgbouncer.')+' direct_host='+h.startsWith('direct.')+' flympg_net='+h.endsWith('.flympg.net')+' cluster_zp2wjrelx350dn4q='+h.includes('zp2wjrelx350dn4q')+' cluster_nvwq9oz34g4r3kl1='+h.includes('nvwq9oz34g4r3kl1')+' port='+(u.port||'unset_means_5432'))\"") \
    || { echo "$APP: STOP: the read failed (nothing printed from it)"; continue; }
  LINE=$(printf '%s\n' "$OUT" | tr -d '\r' | sed -n 's/^NZPROBE //p')
  [ -n "$LINE" ] && echo "$APP $LINE" || echo "$APP: STOP: no NZPROBE line"
done
