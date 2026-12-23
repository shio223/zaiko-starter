#!/bin/zsh
# 本番 zaiko-starter 専用。054→055→056→057 を順に適用する。
# 既定では実行しない。承認後にだけ使う。
# パスワードは SUPABASE_DB_URL か ~/Documents/zaiko-starter-backups/.supabase-db-url。
# チャットにパスワードを貼らないこと。blau へは接続しない。
set -euo pipefail
export PATH="/opt/homebrew/opt/libpq/bin:/opt/homebrew/bin:$PATH"
ROOT="/Users/shiota/Desktop/Access＿zaiko"
URL_FILE="$HOME/Documents/zaiko-starter-backups/.supabase-db-url"

if [[ "${ZAIKO_CUTOVER_TARGET:-}" != "zaiko-starter" ]]; then
  echo "FAIL: ZAIKO_CUTOVER_TARGET=zaiko-starter が必要です。"
  exit 1
fi
if [[ "${1:-}" != "--execute" || "${ZAIKO_PRODUCTION_CUTOVER:-}" != "1" ]]; then
  echo "読み取り確認のみ。適用する場合は ZAIKO_PRODUCTION_CUTOVER=1 と --execute が必要です。"
  echo "順序: backup → 054 → 055 → 056 → 057"
  exit 0
fi

if [[ -n "${SUPABASE_DB_URL:-}" ]]; then
  DB="$SUPABASE_DB_URL"
elif [[ -f "$URL_FILE" ]]; then
  DB="$(head -n 1 "$URL_FILE" | tr -d '\r')"
else
  echo "FAIL: SUPABASE_DB_URL または $URL_FILE が必要です。"
  exit 1
fi

if [[ "$DB" == *"127.0.0.1"* || "$DB" == *"localhost"* ]]; then
  echo "FAIL: 隔離DBへは適用しません。"
  exit 1
fi
if [[ "$DB" != *"qpnbgxglazsrovsgemqi"* ]]; then
  echo "FAIL: 本番対象は qpnbgxglazsrovsgemqi だけです。"
  exit 1
fi

run() {
  local f="$1"
  echo "=== $(basename "$f") ==="
  psql "$DB" -v ON_ERROR_STOP=1 -f "$f"
}

echo "適用直前バックアップが終わっていることを確認してから Enter。中止は Ctrl+C"
read -r _
run "$ROOT/supabase/migrations/054_service_records.sql"
run "$ROOT/supabase/migrations/055_held_works_sales_status.sql"
run "$ROOT/supabase/migrations/056_excel_import_past_display.sql"
run "$ROOT/supabase/migrations/057_service_records_undated_import.sql"
echo "054-057 DONE"
