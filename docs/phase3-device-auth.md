# フェーズ3: 端末登録・フォークリフトロック認証

ローカル実装の設計・切替手順。**本番 Supabase / Vercel / Storage への適用は別承認後。**

## 1. 構成概要

| 層 | 内容 |
|---|---|
| 端末登録 | `zaiko_device` HttpOnly Cookie（90日・利用で延長） |
| ロック解除 | `X-Unlock-Token`（メモリのみ。再読込で再ロック）。5回失敗後は既存 ID・パスワード |
| 登録コード | 管理者発行・5分・一回限り・ハッシュ保存 |
| 正解判定 | サーバー専用 env（`FORKLIFT_TARGET_*`） |
| 業務 API | BFF + `requireAppApiUser`（端末解除 or 既存 is_app_user） |

## 2. 追加 SQL

- `supabase/migrations/025_device_auth_and_lock.sql`
- 適用前: `supabase/migrations/025_precheck.sql`
- 適用後: `supabase/migrations/025_postcheck.sql`
- 戻し: `supabase/rollback/025_rollback.sql`

前提: `019` 適用済み。`020`（anon 遮断）は本番切替時に段階適用。

## 3. 環境変数（サーバー専用・`NEXT_PUBLIC_` 禁止）

`.env.device-auth.example` を参照。

必須:

- `DEVICE_AUTH_PEPPER`（32文字以上）
- `FORKLIFT_TARGET_X/Y/RX/RY`

ローカル検証のみ:

- `DEVICE_AUTH_DEV_STORE=1`（メモリ店舗。本番禁止）

## 4. 解除セッション期限（推奨値）

| 項目 | 推奨 | 理由 |
|---|---|---|
| アイドル | 120分 | 倉庫業務の昼休み・移動を踏まえつつ、放置端末を抑える |
| 絶対上限 | 12時間 | 始業〜終業をカバー。翌日は再解除を強制 |
| 端末登録 | 90日 | 仕様どおり。正常解除利用で延長 |
| 登録コード | 5分 | 口頭伝達の暫定値 |
| イラスト解除失敗 | 5回で ID・パスワード画面へ（待機なし） | 急ぎの業務利用に配慮。失敗回数はサーバー管理 |
| パスワード解除制限 | 8回 / 15分 | 推測対策。Auth Cookie は端末に残さない |
| 登録失敗ロック | 8回 / 15分 | コード推測対策 |

## 5. Storage（ロック素材）方針

本番は**非公開 bucket**（例: `lock-assets`）を想定。

配置候補:

- `building.png` / `forklift.png` / `delivery-truck.svg` / `kei-truck.svg` / `pallets.svg`

取得経路: 登録済み端末のみ `/api/auth/device/asset/[name]`。

**赤印の正解位置画像は配信しない。**  
今回はローカル `data/lock-assets/`（gitignore）と API 経路のみ。本番 Storage は変更しない。

## 6. 本番切替（段階）

1. プレビュー環境へ env 設定（本番 Vercel はまだ変えない）
2. 検証 DB に `025` → 必要なら `020`
3. 管理者1名を `app_allowed_users.role='admin'` に明示設定
4. 登録コード発行 API（管理者）で試験登録
5. 業務 BFF とロック解除の結合確認
6. **併用期間**: 既存 `/login` + `is_app_user` は残る（**認証の迂回経路**）
7. 全員が端末登録できてから共有ログインを縮小し、最後に `020` で anon 直接アクセスを遮断

注意: ローカル実装だけでは本番 DB の直接アクセスは遮断されない。

## 7. 残作業（フェーズ4想定）

- 管理者向け端末管理 UI
- 残りの supabase ブラウザ直アクセスの BFF 化完了
- QR 登録
- 本番 Storage 連携
- 旧ログイン停止の最終判断

## 8. ブラウザ制約

- `beforeunload` だけではタブ単位ロックを保証できない → 解除トークンをメモリ保持し、再読込で必ず再ロック
- 表示済み DOM / メモリ上データの完全回収は不可
- BFCache 復帰は `pageshow` でトークン破棄
