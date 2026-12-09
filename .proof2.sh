#!/bin/bash
cd /tmp/zma
DB=/tmp/zma/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/a3fca646a736ed88a2047f83686efe81e28087bd3756ff6141094067da74ae10.sqlite
killport () { pid=$(ss -ltnp 2>/dev/null | grep ":$1 " | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$pid" ] && kill "$pid" 2>/dev/null; }
killport 8787; sleep 1
: > /tmp/wrp.log
nohup npx wrangler dev --local --port 8787 --var AI_API_KEY:dummy > /tmp/wrp.log 2>&1 &
for i in $(seq 1 40); do sleep 1; c=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/public/settings); [ "$c" = "200" ] && break; done
echo "ready=$c"
python3 -c "
import sqlite3
c=sqlite3.connect('$DB')
print('is_archived re-added:', c.execute(\"select count(*) from pragma_table_info('materials') where name='is_archived'\").fetchone()[0])
print('markers:', c.execute(\"select key from platform_settings where key like 'schema_ready%'\").fetchall())
"
pids=()
for i in $(seq 1 12); do ( curl -s -m 10 -o /dev/null -w "%{http_code} " "http://127.0.0.1:8787/api/public/ads?placement=home" ) & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done; echo " <- ads x12"
pids=()
for i in $(seq 1 12); do ( curl -s -m 10 -o /dev/null -w "%{http_code} " "http://127.0.0.1:8787/api/public/settings" ) & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done; echo " <- settings x12"
pids=()
for i in $(seq 1 12); do ( curl -s -m 10 -o /dev/null -w "%{http_code} " "http://127.0.0.1:8787/api/public/sponsored-posts" ) & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done; echo " <- sponsored x12"
grep -icE "error|locked|busy" /tmp/wrp.log | sed 's/^/log error lines: /'
killport 8787
echo END
