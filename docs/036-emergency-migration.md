# 036 突発対応：origin / started_at / status 設計（承認前・未適用）

**対象本番:** `zaiko-starter` のみ（blau は再開・デプロイしない）  
**適用:** 本ドキュメントと SQL の**明示承認後**のみ。承認前は本番 DB に適用しない。

関連ファイル:

- `supabase/migrations/036_emergency_origin_and_start.sql`
- `supabase/migrations/036_precheck.sql`
- `supabase/migrations/036_postcheck.sql`
- `supabase/rollback/036_rollback.sql`
- `scripts/backup-schedule-emergencies-json.mjs`
- `scripts/verify-036-status-model.mjs`（DB 非依存の状態モデル検証）

---

## 1. 目的

| 課題 | 方針 |
|------|------|
| 「＋その他」と既存予定からの区別 | `origin`（`standalone` / `from_schedule` / `unknown`）※ステータスではない |
| 未対応・対応中・帰社済 | **`status` 列**（`not_started` / `in_progress` / `returned`） |
| 実開始時刻 | `started_at`（分かるときだけ。偽の時刻は入れない） |
| standalone 取消で土台が残る | `origin=standalone` は突発＋土台を削除（series 付きは拒否） |
| 既存予定からの取消 | 突発のみ削除。元予定は消さない |
| 既存データの誤判定 | `origin` は推定しない → 既存はすべて `unknown` |

---

## 2. 状態モデル（origin と分離）

| 状態 | `status` | 意味 | `started_at` |
|------|----------|------|--------------|
| 未対応 | `not_started` | 登録のみ・開始前 | 必ず NULL |
| 対応中 | `in_progress` | 対応中 | 実時刻 or NULL（不明） |
| 帰社済 | `returned` | 帰社済み | 実時刻 or NULL（不明） |

**禁止:** `origin=unknown AND started_at IS NULL` を「対応中」とみなすこと。  
対応開始取消（`unbegin`）は `status=not_started` にするので、origin が unknown のままでも未対応になる。

既存行の backfill:

- `origin = 'unknown'`
- `started_at` は **変更しない（NULL のまま）**
- 未帰社 → `status='in_progress'`（当時の画面どおり対応中）
- 帰社済 → `status='returned'`

---

## 3. 保存元（standalone の整合）

| origin | 編集の正 | 土台 `schedules` |
|--------|----------|------------------|
| `standalone` | `schedule_emergencies` | save/create/begin で内容・担当・`case_owner` を同期 |
| `from_schedule` / `unknown` | `schedule_emergencies`（突発オーバーレイ） | **上書きしない** |

月間予定・閲覧専用は土台 `schedules`（＋ハンコ `case_owner`）を見るため、standalone は同期必須。

---

## 4. RPC（service_role のみ）

| RPC | 役割 |
|-----|------|
| `start_schedule_emergency` | 既存から。`origin=from_schedule`。有効な現場担当のみ引き継ぎ。**1人以上→`in_progress` / 0人→`not_started`（新アプリは担当選択必須）** |
| `create_standalone_emergency` | ＋その他。`origin=standalone`, `status=not_started`, `received_at=NOW()`, `case_owner` 可 |
| `begin_schedule_emergency` | 対応開始。担当≥1（有効な現場担当のみ）。`status=in_progress` |
| `unbegin_schedule_emergency` | 開始取消。`status=not_started`, `started_at=NULL` |
| `save_schedule_emergency` | 内容・担当。**対応中は担当≥1**。`received_at` は変更しない。standalone は土台同期 |
| `set_schedule_emergency_returned` | 帰社／取消。`not_started` の帰社は拒否。**帰社取消は `returned` のときだけ `in_progress`（未対応は変えない）** |
| `cancel_schedule_emergency` | origin 分岐取消 |

担当検証: NULL・不存在・`is_active=false`・事務所勤務名（衣笠/蔵元/深澤/塩田）を拒否。

`received_at`（受付日時）は作成時のみ。編集・担当変更・繰り越し表示では変えない（`started_at` とは別）。

**繰り越し（アプリ）:** `status=not_started` かつ受付日(JST) &lt; 表示日の突発を「今日の配置」一番下へ表示。DB に毎日新規行は作らない。月間は受付日の土台のみ。

**翌日の対応記録:** 繰り越し行で対応開始／帰社した日は、土台の `schedule_date` が受付日のままでも、その日の「今日の配置」に残す（`started_at` / `returned_at` の JST 日付＝表示日）。対応開始後は未対応繰り越し対象から除外。30秒 revision もこの範囲を含む。

---

## 5. 旧アプリ互換と適用順

036 適用〜新アプリデプロイの間:

| 操作 | 旧アプリ | 結果 |
|------|----------|------|
| 既存予定から突発 start | ○ | 担当あり→`in_progress` / 担当0人→`not_started`（旧互換で 0 人でも作成可。新アプリは担当選択必須） |
| ＋その他（土台作成→start） | ○ | `origin=from_schedule` になる（standalone ではない）。取消は突発のみ。土台「突発」が残る可能性あり（現状どおり） |
| 編集 save | ○ | 突発フィールド更新。旧経路は土台非同期 |
| 帰社 / 帰社取消 | ○ | `in_progress` なら `started_at` 無しでも可。trigger が status 同期 |
| 取消 | ○ | 突発のみ削除（from_schedule） |

**安全な適用順（推奨）:**

1. JSON（または pg_dump）バックアップ  
2. `036_precheck.sql`  
3. `036_emergency_origin_and_start.sql`  
4. `036_postcheck.sql`  
5. 新アプリを `zaiko-starter` のみデプロイ（create_standalone / status UI）  

ロールバック: 新アプリを戻してから `036_rollback.sql`（またはその逆で、新アプリが旧 RPC 前提なら先にアプリ戻し）。

---

## 6. バックアップ

### JSON（推奨・パスワード不要）

```bash
node scripts/backup-schedule-emergencies-json.mjs
```

出力: `$HOME/Documents/zaiko-starter-backups/<timestamp>-036-json/`  
（emergencies / emergency_assignments / schedules / schedule_assignments）

### pg_dump（DB URL がある場合）

```bash
umask 077
read -s DB_URL
BACKUP_DIR="$HOME/Documents/zaiko-starter-backups/$(date +%Y%m%d-%H%M)-036"
mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
/opt/homebrew/opt/libpq/bin/pg_dump "$DB_URL" --format=custom --schema=public --no-owner \
  --table=public.schedule_emergencies \
  --table=public.schedule_emergency_assignments \
  --table=public.schedules \
  --table=public.schedule_assignments \
  -f "$BACKUP_DIR/schedule-emergency-036.dump"
unset DB_URL
```

---

## 7. 孤立 `site_name='突発'` 予定

emergency 未紐付けの土台が残っている場合がある（旧＋その他経路）。  
**036 では削除しない。**

対象を特定した場合の手動削除（036 に含めない）:

- `supabase/manual/036_delete_orphan_test_emergency_schedule.sql`
- 対象 ID: `9e791167-49ac-42fc-9464-19918089226b`（テスト／突発）のみ

---

## 8. ローカル検証（本番非接続）

Homebrew PostgreSQL は本環境でインストール不可だったため、**PGlite（Postgres 互換・完全ローカル）**で検証する。

```bash
node scripts/verify-036-local-pg.mjs   # 036 適用/ロールバック/突発フロー 38 断言
node scripts/verify-036-status-model.mjs
```
