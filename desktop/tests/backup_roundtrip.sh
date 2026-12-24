#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
base="$PWD"
r=$(mktemp -d /tmp/ppbackup-test-XXXXXX)
lib="$HOME/Applications/PlanPilot.app/Contents/Resources/local"
pg="$lib/native/bin"
export PYTHONPATH="$PWD/scripts/standalone:$lib/api"
export SECRET_KEY=$(openssl rand -hex 32) PYTHONDONTWRITEBYTECODE=1
mkdir -p "$r/Workspace"; cd "$r/Workspace"
if [ ! -e database ];then "$pg/initdb" -D database --locale=C -E UTF8 -A trust -U localdb > /dev/null; fi
"$pg/pg_ctl" -D database -l "$r/db.log" -o "-k $r -h '' -p 39499" start
trap '"$pg/pg_ctl" -D database stop && /usr/bin/trash "$r"' EXIT
export DATABASE_URL="postgresql+asyncpg://localdb@/postgres?host=$r&port=39499"
"$lib/python/bin/python" -m alembic -c "$lib/api/alembic.ini" upgrade head >"$r/migrate" 2>&1
"$lib/python/bin/python" "$base/tests/backup_roundtrip.py"
