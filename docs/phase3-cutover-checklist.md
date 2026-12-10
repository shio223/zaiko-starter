# フェーズ3 本番切替チェックリスト（未実施）

## 適用前確認

```sql
-- 025_precheck.sql を実行
```

- [ ] 019 適用済み
- [ ] 020 未適用でも業務は動くこと（現状）を把握
- [ ] バックアップ取得
- [ ] プレビュー環境で先に検証

## SQL 適用順（本番は承認後）

1. `025_device_auth_and_lock.sql`
2. `025_postcheck.sql` で確認
3. 管理者1名だけ `role='admin'` に更新
4. （全員端末登録後）`020_restrict_anon_access.sql`

## 環境変数（Vercel: 正式本番 `zaiko-starter` のみ）

- `DEVICE_AUTH_PEPPER`
- `FORKLIFT_TARGET_*`
- 任意: TTL / 試行回数系
- **`DEVICE_AUTH_DEV_STORE` は設定しない**
- 本番URL運用: `docs/production-single-url.md`

## 併用期間の迂回経路

- 既存 `/login` + `is_app_user` は残る
- ログイン済みブラウザはロック画面をバイパスする（移行期間仕様）
- 端末未登録でも旧ログインで業務可能 → **正式セキュリティ完了とはみなさない**

## ロールバック

1. アプリを旧認証のみに戻す（端末ゲート無効化デプロイ）
2. `supabase/rollback/025_rollback.sql`
3. env の端末認証キーを削除

## 禁止事項（今回）

- 本番 SQL 実行しない
- 本番 Storage / Vercel / 環境変数を変えない
- commit / push しない
