#!/bin/zsh
# 036 precheck → migration → postcheck（本番・zaiko-starter 用 DB）
# パスワードは環境変数 SUPABASE_DB_URL、または
# ~/Documents/zaiko-starter-backups/.supabase-db-url（chmod 600）を使用。
# チャットにパスワードを貼らないこと。
set -euo pipefail
export PATH="/opt/homebrew/opt/libpq/bin:/opt/homebrew/bin:$PATH"
ROOT="/Users/shiota/Desktop/Access＿zaiko"
PRE="$ROOT/supabase/migrations/036_precheck.sql"
MIG="$ROOT/supabase/migrations/036_emergency_origin_and_start.sql"
POST="$ROOT/supabase/migrations/036_postcheck.sql"
URL_FILE="$HOME/Documents/zaiko-starter-backups/.supabase-db-url"

if [[ -n "${SUPABASE_DB_URL:-}" ]]; then
  DB="$SUPABASE_DB_URL"
elif [[ -f "$URL_FILE" ]]; then
  DB="$(head -n 1 "$URL_FILE" | tr -d '\r')"
else
  echo "FAIL: SUPABASE_DB_URL または $URL_FILE が必要です。"
  echo "Dashboard → Project Settings → Database → Connection string (URI) を1行で保存してください。"
  exit 1
fi

run() {
  local f="$1"
  echo ""
  echo "=== $(basename "$f") ==="
  /opt/homebrew/opt/libpq/bin/psql "$DB" -v ON_ERROR_STOP=1 -f "$f"
}

run "$PRE"
echo ""
echo "Precheck OK なら Enter で 036 を適用。中止は Ctrl+C"
read -r _
run "$MIG"
run "$POST"
echo ""
echo "036 DONE"
