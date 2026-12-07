# ブラウザからの Supabase 直接アクセス残存一覧（フェーズ3時点）

BFF 化済み:

- `src/lib/supabase/client.ts`（products）
- `src/lib/supabase/shelves.ts`
- `src/lib/supabase/schedules.ts` の主要 read/write（紙スキャン RPC と red_note プローブは一部直アクセス）

未移行（ブラウザ `createBrowserSupabaseClient` 残存）:

- `inventory-transactions.ts`（※入出庫 POST は既存 `/api/inventory/transactions`）
- `inventory-counts.ts`
- `stock-movements.ts`
- `monthly-movements.ts`
- `paper-scans.ts` / `scan-corrections.ts`
- `schedule-day-info.ts`
- `schedule-emergencies.ts`
- `schedule-dictionary.ts`（存在する場合）
- `unregistered-entries.ts`
- `src/lib/utils/keyence-import.ts`（※本体 import は `/api/keyence/import`）
- 認証 UI: `LoginForm` / `LogoutButton` / `AppAuthGate` の旧セッション確認

注意:

- 020 未適用のため、anon キーによる直接アクセスは本番でもまだ可能な状態
- ローカル実装だけでは本番 DB の直接遮断は未完了
