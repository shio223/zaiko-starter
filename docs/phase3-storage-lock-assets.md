# ロック画面素材の Storage 手順（本番は未実施）

## 方針

- 正式素材は Supabase **非公開** Storage で管理する
- 公開 GitHub / `public/` には建物・車両の本番素材を置かない
- 赤印の正解位置参考画像は **配信しない・アップロードしない**
- 紙スキャン等の業務画像とは bucket を分ける

## 想定 bucket

- 名前例: `lock-assets`
- Public: **off**
- 取得はサービスロール経由の BFF（`/api/auth/device/asset/[name]`）のみ
- 許可ファイル名の allowlist をサーバーで固定（任意パス禁止）

## アップロード手順（本番適用時）

**ロック画面の実機テストより前に完了させる。**（詳細順は `docs/phase6-production-cutover-runbook.md` §5）

1. Dashboard → Storage → New bucket → private
2. 以下のみアップロード  
   `building.png` / `forklift.png` / `delivery-truck.svg` / `kei-truck.svg` / `pallets.svg`
3. Vercel サーバー env に bucket 名を追加（将来）
4. ローカル `data/lock-assets/` からのフォールバックを無効化
5. `/api/auth/device/asset/[name]` で登録端末から取得できることを確認してからロック実機へ進む

工程①承認後は `scripts/phase1-apply.mjs` で `lock-assets` 作成・5ファイル upload を実施する。  
配信は `/api/auth/device/asset/[name]` が service_role で Storage 優先、開発時のみ local フォールバック。

## 配信の安全条件

- 未登録端末 → `/api/auth/device/asset/*` は 401
- ファイル名はサーバー allowlist のみ（パストラバーサル不可）
- 正解位置の赤印画像はアップロード・配信しない（座標は `FORKLIFT_TARGET_*` のみ）
- 紙スキャン画像（`paper-scans`）はロック解除前の端末から取得できない（BFF + `requireAppApiUser`）

## 公開リポジトリに含めないもの

- `data/lock-assets/`（`.gitignore` の `/data/`）
- `.env` / `.env*.local` / pepper / service_role
- 本番の `FORKLIFT_TARGET_*` 実値（example の仮座標とは別）

本番切替の操作順は `docs/phase6-production-cutover-runbook.md` §5 を参照。
