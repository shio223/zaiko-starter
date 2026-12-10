# フェーズ6: 3工程切替（短縮版）

完了済みは繰り返さない: バックアップ / 025 precheck / 同一 Supabase / Vercel `c0bcf44` 控取。

**本番URL（2026-12 単一化）:** `https://zaiko-starter.vercel.app` のみ。  
blau は Git 切断済み・公開停止は実機確認後。詳細は `docs/production-single-url.md`。

| 工程 | 内容 | ゲート |
|---|---|---|
| **①** | DB・環境準備（025・027・管理者・lock Storage・**zaiko-starter** env） | **本工程の承認後のみ実行** |
| **②** | commit / push / **zaiko-starter** 反映 / 既存＋新機能確認 | ①完了＋②承認後。**020/028 はまだ禁止** |
| **③** | 020・028・端末登録・旧迂回停止 | **zaiko-starter** の BFF 動作確認後のみ 020/028。端末登録完了前に旧迂回を止めない |

ロールバック確保: `public.dump` / Auth / Storage バックアップ、Vercel を `c0bcf44` へ戻す、`supabase/rollback/025|027|028`。

---

## ① DB・環境準備 — 最短手順（承認後）

**やること:** 025 → 一括確認 → 管理者1名 → 027 → 一括確認 → lock-assets 配置 → **zaiko-starter** に必須 env（再デプロイは②で可）  
**やらない:** 020 / 028 / commit / push / 本番コード入替 / `DEVICE_AUTH_DISABLE_LEGACY_BYPASS`

### 手動操作（あなた）= 4 回だけ

1. SQL Editor で **パック A**（025 本体）を実行  
2. SQL Editor で **パック B**（確認＋管理者。UUID を1箇所だけ書き換え）を実行  
3. SQL Editor で **パック C**（027 本体＋確認）を実行  
4. Dashboard で **lock-assets** 作成＋5ファイル upload、および **zaiko-starter** の Environment Variables を投入  

（pepper / 座標 / SERVICE_ROLE は手元で用意。チャットに貼らない）

### パック A — 025 本体

ファイル: `supabase/migrations/025_device_auth_and_lock.sql`  
全文を SQL Editor に貼って実行（precheck 済みのため再実行不要）。

失敗したらここで停止。ロールバック: `supabase/rollback/025_rollback.sql`（別承認）。

### パック B — 025 確認＋管理者（1本）

`<ADMIN_USER_UUID>` だけ実値に置換して実行。

```sql
-- 025 postcheck 相当 + 管理者1名（読み取り＋ admin 1行更新のみ）
SELECT to_regclass('public.registered_devices') AS registered_devices,
       to_regclass('public.device_registration_codes') AS device_registration_codes,
       to_regclass('public.device_unlock_sessions') AS device_unlock_sessions,
       to_regprocedure('public.is_app_admin()') AS is_app_admin;

SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'app_allowed_users' AND column_name = 'role';

-- 候補確認（メールは出さず UUID のみ見る運用でも可）
SELECT user_id, role, is_active, display_name
FROM public.app_allowed_users
ORDER BY display_name;

UPDATE public.app_allowed_users
SET role = 'admin'
WHERE user_id = '<ADMIN_USER_UUID>'
  AND is_active = true;

SELECT user_id, role, is_active, display_name
FROM public.app_allowed_users
WHERE role = 'admin';
```

正常: 3テーブルと `is_app_admin` が非 NULL、`role` 列あり、admin が **意図した1名のみ**。

### パック C — 027 本体＋確認（1本に連結）

1. 先に `supabase/migrations/027_schedule_entry_type_other.sql` 全文を実行  
2. 続けて次を実行（または同一セッションで連結）:

```sql
SELECT pg_get_constraintdef(c.oid) AS entry_type_check
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
WHERE n.nspname = 'public' AND t.relname = 'schedules' AND c.contype = 'c'
  AND pg_get_constraintdef(c.oid) LIKE '%entry_type%';

SELECT entry_type, COUNT(*) AS cnt
FROM public.schedules
GROUP BY entry_type
ORDER BY entry_type;
```

正常: 制約定義に `other` が含まれる。既存 `exam` / `training` 等の件数は維持。

ロールバック: `supabase/rollback/027_rollback.sql`（other 行が無ければ安全）。

### Storage（lock 素材）— 手動最小

1. Storage → New bucket → 名前 `lock-assets` → **Public off**  
2. 次だけ upload（正解赤印画像は置かない）  
   `building.png` / `forklift.png` / `delivery-truck.svg` / `kei-truck.svg` / `pallets.svg`  
   置き場所: ローカル `data/lock-assets/`（gitignore）から。無ければ手元の確定素材を使用  
3. `paper-scans` は触らない（バックアップ済み）

※現行の `/api/auth/device/asset` は **`data/lock-assets` のみ読取**（gitignoreのため Vercel には乗らない）。  
①で Storage に置くのは正しい準備。**②のコード反映前に** asset API を service_role で `lock-assets` から読む短い修正が必要（未コミット実装の延長。①承認と同時または②直前に実施）。Storage 未配線のまま②するとロック画像が 404 になる。

### zaiko-starter 環境変数（①で入れる・再デプロイは②）

正式本番 **zaiko-starter** Production に追加／不足補完。**`DEVICE_AUTH_DISABLE_LEGACY_BYPASS` は入れない。**  
`DEVICE_AUTH_DEV_*` は入れない。

| 変数 | 備考 |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | BFF に必須（正式URL側で維持） |
| `DEVICE_AUTH_PEPPER` | 32文字以上のランダム（既存値を勝手に変えない） |
| `FORKLIFT_TARGET_X/Y/RX/RY` | 本番座標（example の仮値を使わない） |
| 既存 `NEXT_PUBLIC_SUPABASE_*` | 維持 |

任意（省略時はコード既定値）: `DEVICE_REGISTRATION_*` / `UNLOCK_*` / `PASSWORD_UNLOCK_*`

投入後: 値のキー名だけ画面で目視。秘密はチャット・Git に出さない。  
**コードの Production 入替は②**（env だけ先に入れておき、②のデプロイで読み込み）。

### ① 完了ゲート（これだけ）

- [ ] 025 適用成功（パック B で3テーブル＋`is_app_admin`＋admin 1名）  
- [ ] 027 適用成功（制約に `other`）  
- [ ] `lock-assets` に5ファイル  
- [ ] **zaiko-starter** に pepper / FORKLIFT_* / SERVICE_ROLE 設定済み  
- [ ] 020・028・LEGACY_BYPASS・commit/push **未実施**

承認メッセージ例: 「①を実行してよい」→ 実行 → 「①完了」報告 → ②の承認待ち。

---

## ②③（予告のみ・まだ実行しない）

**②** commit/push → **zaiko-starter** が新コード＋env で Production → 在庫/予定/KEYENCE/OCR/管理者/ロックの確認。旧 `/login` 併用のまま。  
**③** zaiko-starter の BFF 確認後に 020→028 → 端末登録 → 最後に `DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1`。
