# フェーズ6: 手動バックアップ（Homebrew + pg_dump・最短）

**準備と手順案内のみ。** 本番 DB 書き込み・パスワードリセット・SQL 適用・commit / push・Vercel 変更は禁止。  
`supabase/rollback/*.sql` は**触らない**（既存のロールバック SQL を維持）。ロールバック SQL はスキーマ戻し用であり、**データバックアップの代替ではない**。

対象: Zaiko STARTER。古物ノートは対象外。Docker Desktop / Supabase CLI dump は使わない。

---

## 方針（最短・安全）

| 優先 | 内容 |
|---|---|
| 1 | **業務の命**: `public` のスキーマ＋データ（RLS・権限・関数・トリガー込み） |
| 2 | **任意・機密**: `auth` のデータのみ（ユーザー行。管理スキーマの構造は取らない） |
| 3 | **任意**: `storage` のメタデータ＋ファイル本体は別途 |
| 避ける | Docker、フル Postgres サーバ導入、`backup_reader` 作成（本番書き込みになる）、管理スキーマ全体の schema dump |

接続ユーザーは Dashboard 既存の **`postgres`（Database password）**。パスワードリセットはしない。

---

## 0. このマシンの現状

| ツール | 状態 |
|---|---|
| Homebrew | **未導入**（`/opt/homebrew` なし） |
| `pg_dump` | **未導入** |
| Docker | 使わない |

→ 必要最小限は **Homebrew → `libpq` のみ**（クライアント。サーバは入れない）。

---

## 1. 最小インストール（ユーザーのターミナルで実施）

**Cursor チャットにパスワードを貼らない。** 下記は手元の Terminal.app / iTerm で実行。

### 1-1. Homebrew（未導入のため一度だけ）

公式手順: https://brew.sh  
インストール後、表示された `echo 'eval "$(/opt/homebrew/bin/brew shellenv)"'` を実行し、シェルを開き直す。

```bash
brew --version
```

### 1-2. libpq のみ（pg_dump 用）

```bash
brew install libpq
echo 'export PATH="$(brew --prefix libpq)/bin:$PATH"' >> ~/.zprofile
export PATH="$(brew --prefix libpq)/bin:$PATH"
pg_dump --version
```

`pg_dump` のメジャーは Supabase 側 Postgres 以上であること（Dashboard → Database の version、または後述の接続後確認）。足りなければ `brew install postgresql@17` のクライアントを使い、その `bin` を PATH に載せる。

---

## 2. 接続（秘密を残さない）

1. Supabase Dashboard → **Connect**  
2. **Session pooler**（ポート **5432**）を使う  
   - Direct（`db.<ref>.supabase.co`）は IPv6 専用のことがあり失敗しやすい  
   - **Transaction pooler（6543）は使わない**（dump が失敗しやすい）  
3. ユーザーは `postgres.<プロジェクトref>`（pooler 表記）  
4. Database password は **既存のものを使用**（リセット禁止）

ターミナルだけで:

```bash
umask 077
read -s DB_URL
# Connect の URI を貼り付け → Enter（画面に出ない）
# 例の形のみ（パスワードは自分の値）:
# postgresql://postgres.<REF>:<PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres
```

終わったら `unset DB_URL`。

---

## 3. 保存先（Git 管理外・決定済み）

```bash
BACKUP_DIR="$HOME/Documents/zaiko-starter-backups/$(date +%Y%m%d-%H%M)"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
cd "$BACKUP_DIR"
```

リポジトリ配下には置かない。`supabase/rollback/` とは別物。

---

## 4. 取得コマンド（これだけ）

`--no-owner` は復元時のオーナー衝突回避。**`--no-privileges` は付けない**（GRANT / 権限を残す）。  
`--schema=public` により RLS ポリシー・関数・トリガー・テーブル定義がスキーマ側に入る。

### 4-A. 必須: public（スキーマ＋データ）※最短は custom 1 本

```bash
pg_dump "$DB_URL" \
  --format=custom \
  --schema=public \
  --no-owner \
  --verbose \
  -f "$BACKUP_DIR/public.dump"
```

テキストで分けたい場合（同等内容）:

```bash
pg_dump "$DB_URL" --schema=public --schema-only --no-owner \
  -f "$BACKUP_DIR/public-schema.sql"

pg_dump "$DB_URL" --schema=public --data-only --no-owner \
  -f "$BACKUP_DIR/public-data.sql"
```

### 4-B. Auth（必要最小限・構造は取らない）

管理スキーマ `auth` の CREATE 一式は取らない。アカウント復旧に効く最小は次の2テーブルのみ。

```bash
# 同じ BACKUP_DIR（public.dump があるディレクトリ）で実行
pg_dump "$DB_URL" \
  --data-only \
  --no-owner \
  --table=auth.users \
  --table=auth.identities \
  -f "$BACKUP_DIR/auth-users.sql"
```

検証（中身・メールをチャットに出さない）:

```bash
ls -lh "$BACKUP_DIR/auth-users.sql"
# 空でなければOK。開いて共有しない（パスワードハッシュ含む）
chmod 600 "$BACKUP_DIR/auth-users.sql"
```

| 含む | 含まない / 制約 |
|---|---|
| ユーザー行・identity（ハッシュ付き） | Auth の Dashboard 設定、API キー、メールテンプレ、セッション全履歴 |
| | **本番への上書き restore 禁止**。別プロジェクト検討用。通常障害は public.dump + rollback SQL 優先 |

（任意で `--schema=auth` 全体 data も可だが、セッション等まで入り肥大・機密が増える。最小は上記2テーブル。）

### 4-C. Storage 画像（必要最小限）

DB dump では **ファイル本体は戻らない**。このアプリで重要な bucket は主に **`paper-scans`**（OCR 紙スキャン）。`lock-assets` 未作成なら対象外。

**手順 A — 一覧確認（読取 SQL・任意）**  
SQL Editor で（結果のパスを外部共有しない）:

```sql
SELECT id, name, public FROM storage.buckets ORDER BY name;
SELECT bucket_id, count(*) AS files
FROM storage.objects
GROUP BY bucket_id
ORDER BY bucket_id;
```

**手順 B — メタデータ（任意・小さい）**

```bash
pg_dump "$DB_URL" \
  --data-only \
  --no-owner \
  --table=storage.buckets \
  --table=storage.objects \
  -f "$BACKUP_DIR/storage-meta.sql"
chmod 600 "$BACKUP_DIR/storage-meta.sql"
```

**手順 C — 画像本体（一括・読み取り専用スクリプト）**

126件などまとめて取る場合（service_role・Git 外保存）:

```bash
node scripts/backup-paper-scans-storage.mjs \
  --out "$HOME/Documents/zaiko-starter-backups/YYYYMMDD-HHMM/storage-files/paper-scans"
```

- `.env.local` の URL / `SUPABASE_SERVICE_ROLE_KEY` を使用（ログに鍵を出さない）
- オブジェクトパス（フォルダ構造）を維持して保存
- メタ: 同階層の `storage-files/_meta/`（objects JSON・ポリシー控え・SUMMARY）
- ライブ `pg_policies` が必要なら任意で `DATABASE_URL` / `SUPABASE_DB_URL` をターミナルだけに設定（未設定時は 021 抜粋を保存）
- `SUMMARY.txt` で `listed` / `downloaded_ok` / `failed` / `count_match` を確認

メタだけ取って画像を取らないと、OCR 履歴テーブルは残っても画像は欠ける。

### 4-D. 後始末

```bash
chmod 600 "$BACKUP_DIR"/* 2>/dev/null || true
unset DB_URL
```

`MANIFEST.txt`（パスワード・URI 全文は書かない）:

- 日時、プロジェクト ref（ホスト名のみ）  
- 取得ファイル名とバイト数  
- Vercel 両本番コミット `c0bcf44`  
- 「Homebrew libpq + pg_dump / Docker なし」

---

## 5. 何が入り、何が入らないか

| 対象 | `public.dump` | `auth-data.sql` | `storage-meta.sql` | 別途 |
|---|---|---|---|---|
| 業務テーブル・データ | ○ | | | |
| RLS / POLICY | ○ | | | |
| GRANT（権限） | ○（`--no-privileges` なし） | | | |
| 関数・トリガー（public） | ○ | | | |
| Auth ユーザー行 | | ○ | | |
| Auth 管理スキーマ構造 | ×（意図的に取らない） | | | |
| Storage メタデータ | | | ○ | |
| Storage ファイル本体 | | | × | ○ Dashboard 等 |
| クラスタロール全体 | × | | | 通常不要（Supabase 管理） |
| Vault 平文 | × | | | |
| 既存 `supabase/rollback/*.sql` | （リポジトリ内・維持） | | | データ退避ではない |

---

## 6. 管理スキーマ・復元時の注意

1. **`auth` / `storage` の schema-only dump を本番や新規 Supabase へ流さない**（プラットフォーム定義と衝突しやすい）  
2. **`public` の restore も本番へは流さない**（今回は取得のみ。復元は別承認・原則は別 DB）  
3. 障害時の第一手は Vercel Rollback と **既存** `supabase/rollback/025`〜`028`（適用済み変更の戻し）。データ消失時は `public.dump` を **検証用の別 DB** で試してから判断  
4. Auth を別プロジェクトへ戻す場合も、Dashboard の Auth 設定・キーは手動再設定  
5. Storage はメタデータだけ戻してもファイルが無ければアプリ上は欠けたまま  

---

## 7. 取得後の検証（読取のみ）

```bash
ls -lh "$BACKUP_DIR"
# public.dump が十分なサイズであること

# custom 形式の目次（接続不要）
pg_restore -l "$BACKUP_DIR/public.dump" | head -n 50
# TABLE / ACL / POLICY / FUNCTION / TRIGGER が見えること
# メールや行内容をチャットに貼らない
```

追加:

- `auth-data.sql` を取った場合: 空でないこと（中身は開いて共有しない）  
- Storage ファイルを取った場合: 件数・合計サイズを Dashboard と照合  
- `git status` にバックアップパスが出ないこと  

---

## 8. やらないこと（再掲）

- Docker Desktop 導入を前提にしない  
- 本番への書き込み、`backup_reader` 作成、パスワードリセット、マイグレーション  
- commit / push / バックアップの GitHub 追加  
- 秘密のチャット出力  
- 既存ロールバック SQL の改変  

---

## 9. 作業チェックリスト（実行順）

1. [ ] Homebrew 導入 → `brew --version`  
2. [ ] `brew install libpq` → `pg_dump --version`  
3. [ ] 保存先 `~/Documents/zaiko-starter-backups/…` 作成  
4. [ ] Connect（Session pooler :5432）の URI をターミナルだけに入力  
5. [ ] `public.dump` 取得  
6. [ ] （推奨）`auth-data.sql` 取得  
7. [ ] （必要なら）`storage-meta.sql` ＋ ファイル本体  
8. [ ] `pg_restore -l` とサイズ確認 → `unset DB_URL`  
