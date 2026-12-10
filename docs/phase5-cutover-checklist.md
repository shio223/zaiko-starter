# フェーズ5: 本番切替・ロールバック手順（案）

**この文書はローカル実装の手順書です。本番 SQL / Storage / Vercel 変更は別承認後に実施してください。**

## 依存関係を踏まえた適用順序（推奨）

番号順の機械適用はしない。詳細は `docs/phase6-production-cutover-runbook.md`。

1. **バックアップ**（正式本番 `zaiko-starter` の現行デプロイ控取・env 控取・Supabase PITR/export）
2. **Supabase 接続先を確認**（`NEXT_PUBLIC_SUPABASE_URL`）。本番は1プロジェクト（`docs/production-single-url.md`）
3. **アプリ（BFF 完了版）を正式本番 `zaiko-starter` に先にデプロイ**（検証のみ更新では不十分）
4. **025（端末認証・管理者）** … **必須・020より前可**（019前提）。直後に `app_allowed_users.role='admin'` を明示設定
5. **026** … **適用済み**（再実行不要）
6. **非公開 Storage へロック素材** … **ロック実機テストより前**
7. **027（other）** … 「その他」予定を使う前
8. **020（anon 遮断）** … **両本番 Vercel が BFF 動作確認済みの後のみ**
9. **028（authenticated 直アクセス遮断）** … 020 後。`is_app_user`/`is_app_admin` は残すためパスワード解除・管理者ログインは継続可
10. **`DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1`** … 全端末登録＋実機必須確認の後

## 旧ログイン迂回

| 状態 | 挙動 |
|---|---|
| 併用期間（既定） | `is_app_user` セッションでロック画面バイパス可。BFF も通る |
| 正式切替後 | `DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1` で UI／API とも迂回不可 |
| 代替認証 | 登録済み端末でイラスト5回失敗後の ID・パスワード解除は維持 |
| 管理者 | ロゴ3回押し → `/admin/login`（業務ロック解除には使わない） |

## ロールバック（概要）

1. `DEVICE_AUTH_DISABLE_LEGACY_BYPASS` を外す（旧ログイン併用に戻す）
2. 028 → `supabase/rollback/028_rollback.sql`（authenticated 権限を戻す）
3. 必要なら 020 ロールバック（anon 復活は危険。原則しない）
4. 027 に other 行が無ければ `027_rollback.sql`
5. アプリを前バージョンへ戻す

## 開発例外の本番無効化確認

- `DEVICE_AUTH_DEV_STORE=1` は `NODE_ENV===development` のときのみ有効
- 本番ビルドでメモリ店舗・DEV 管理者 Cookie は動かないこと
