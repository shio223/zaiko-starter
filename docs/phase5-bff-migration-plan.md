# フェーズ5予定: 残 BFF 移行とセキュリティ仕上げ

フェーズ4では管理者端末管理を優先。以下は未完了のまま残す。

## 実装状況（ローカル）

業務データのブラウザ直アクセス（`createBrowserSupabaseClient().from/rpc/storage`）は
ログイン／ログアウト／ゲート判定以外から除去し、専用 BFF へ移行済み。

追加 BFF 例: schedule-day-info / schedule-emergencies / inventory-* /
stock-movements / monthly-movements / paper-scans / keyence/import-check /
schedules/capabilities / schedules/scanned

## 残課題（本番切替まで）

- 020・028 未適用（本番 SQL 禁止のためローカル準備のみ）
- 旧ログイン迂回（`DEVICE_AUTH_DISABLE_LEGACY_BYPASS` 未設定の併用期間）
- 非公開 Storage へのロック素材本番配置（配信 API は実装済み）
- 実業務アカウントでのパスワード解除確認
- 本番ロック経路の実機再確認

詳細手順: `docs/phase5-cutover-checklist.md`

## 注意

- 既存業務機能を壊さないこと
- service_role 利用時はサーバー側で権限を明示検証
- 本番 SQL / Storage / Vercel 変更は別承認後
- 汎用 RPC プロキシは作らない
