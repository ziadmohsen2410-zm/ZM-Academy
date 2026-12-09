#!/bin/bash
cd /tmp/zma
DB=/tmp/zma/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/a3fca646a736ed88a2047f83686efe81e28087bd3756ff6141094067da74ae10.sqlite
killport () { pid=$(ss -ltnp 2>/dev/null | grep ":$1 " | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1); [ -n "$pid" ] && kill "$pid" 2>/dev/null; }
start () {
  : > /tmp/wrp.log
  nohup npx wrangler dev --local --port 8787 --var AI_API_KEY:dummy > /tmp/wrp.log 2>&1 &
  for i in $(seq 1 20); do sleep 1; c=$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/api/public/settings); [ "$c" = "200" ] && return 0; done
  return 1
}
sqlq () { python3 -c "
import sqlite3,sys
c=sqlite3.connect('$DB')
print(c.execute(sys.argv[1]).fetchall())
" "$1"; }
killport 8787; sleep 1
python3 -c "
import sqlite3
c=sqlite3.connect('$DB')
c.execute(\"DELETE FROM platform_settings WHERE key LIKE 'schema_ready%'\"); c.commit()
cols=[r[1] for r in c.execute('pragma table_info(materials)')]
if 'is_archived' not in cols: c.execute('ALTER TABLE materials ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0'); c.commit()
print('marker cleared; is_archived present:', 'is_archived' in [r[1] for r in c.execute('pragma table_info(materials)')])
"
echo "--- run A: cold, no marker"
start && echo "A ready"; killport 8787; sleep 1
echo "markers: $(sqlq "select key from platform_settings where key like 'schema_ready%'")"
python3 -c "
import sqlite3
c=sqlite3.connect('$DB'); c.execute('ALTER TABLE materials DROP COLUMN is_archived'); c.commit()
print('dropped is_archived for the skip test')
"
echo "--- run B: cold, marker present (bootstrap must be skipped)"
start && echo "B ready"; killport 8787; sleep 1
echo "is_archived after B: $(sqlq "select count(*) from pragma_table_info('materials') where name='is_archived'")"
echo "--- run C: marker deleted (bootstrap must run again)"
python3 -c "
import sqlite3
c=sqlite3.connect('$DB'); c.execute(\"DELETE FROM platform_settings WHERE key LIKE 'schema_ready%'\"); c.commit(); print('marker deleted')
"
start && echo "C ready"; killport 8787; sleep 1
echo "is_archived after C: $(sqlq "select count(*) from pragma_table_info('materials') where name='is_archived'")"
echo "--- run D: parallel load on the fixed code"
start && echo "D ready"
pids=()
for i in $(seq 1 12); do ( curl -s -m 10 -o /dev/null -w "%{http_code} " "http://127.0.0.1:8787/api/public/ads?placement=home" ) & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done; echo " <- ads x12"
pids=()
for i in $(seq 1 12); do ( curl -s -m 10 -o /dev/null -w "%{http_code} " "http://127.0.0.1:8787/api/public/settings" ) & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done; echo " <- settings x12"
pids=()
for i in $(seq 1 12); do ( curl -s -m 10 -o /dev/null -w "%{http_code} " "http://127.0.0.1:8787/api/public/sponsored-posts" ) & pids+=($!); done
for p in "${pids[@]}"; do wait "$p"; done; echo " <- sponsored x12"
killport 8787
echo END
