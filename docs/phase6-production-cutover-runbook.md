# 本番切替手順書（フェーズ6準備・一操作ずつ）

**この文書は手順の準備です。本番 SQL / Vercel / Storage / commit / push は別承認後に実行してください。**

対象アプリ: Zaiko STARTER（在庫・スケジュール）。古物ノートは対象外。

**本番URL（2026-12 単一化）:** `https://zaiko-starter.vercel.app` のみ。  
`zaiko-starter-blau` は廃止予定（Git 切断済み・公開停止は実機確認後）。運用詳細: `docs/production-single-url.md`。  
本文中の「両 Vercel」は歴史的記述です。新規作業は **zaiko-starter のみ** を対象にしてください。

---

## 0. 前提・依存関係（SQL）

| 番号 | 内容 | 本番での位置づけ |
|---|---|---|
| **025** | 端末登録・解除セッション・管理者ロール・監査 | **必須・先に適用**（020 より前でも可。019 が前提） |
| **026** | 社員マスタ追加（衣笠・蔵元・深澤・社長） | **適用済み**（再実行不要） |
| **027** | `entry_type=other`（その他の予定） | BFF デプロイ後、スケジュール「その他」利用前に適用 |
| **020** | anon の業務テーブル直アクセス遮断 | **両本番 Vercel が BFF 対応版になった後のみ** |
| **028** | authenticated の業務テーブル／業務 RPC 直アクセス遮断 | **020 適用＋両本番 Vercel で BFF 動作確認後のみ** |

### 検証 Vercel だけでは 020・028 を適用しない

- 020 / 028 は **DB 側の権限変更** です。接続先が本番 DB なら、検証 Vercel だけ更新しても **本番側の旧コード（ブラウザ直アクセス）が即死** します。
- **ゲート条件（必須）**: 本番 DB に 020 / 028 を流す前に、**両方の本番向け Vercel プロジェクト**がフェーズ5 BFF 完了版をデプロイ済みであり、それぞれで商品・入出庫・スケジュール等が BFF 経由で動くこと。
- 検証 Vercel のみ BFF・試験中の段階では、本番 DB の anon / authenticated 直アクセスは **遮断しない**。

### 推奨適用順（依存を踏まえた安全順）

1. **§1 バックアップ**（最初に必ず実施）
2. **§0-A で Supabase が同一か独立かを判定**（両 Vercel の `NEXT_PUBLIC_SUPABASE_URL` を突き合わせ）
3. **検証 Vercel** にフェーズ5 BFF 完了版＋必要 env を投入
4. **本番向け Vercel 両方**に同じ BFF 完了版をデプロイ（まだ旧 `/login` 併用。020/028 はまだ流さない）
5. **025** 事前確認 → 本体 → 事後確認 → **管理者アカウント設定**
6. **非公開 Storage へロック素材配置**（§5。ロック実機テストより前）
7. **027**（その他予定を使うなら）
8. 端末登録・ロック実機・管理者 UI・既存業務の試験（§6〜7）
9. **両本番 Vercel が BFF 動作確認済み**であることを再確認してから **020**
10. **028**
11. 全端末登録完了後、`DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1`

026 は触らない。

### 0-A. 検証環境と本番環境の Supabase（同一か独立か）

切替前に次を行い、結果をこの欄に記録する。

| 確認 | 操作 |
|---|---|
| Vercel A | Project Settings → Environment Variables → `NEXT_PUBLIC_SUPABASE_URL` を控える |
| Vercel B | 同様に控える |
| 判定 | URL（プロジェクト ref）が **一致 → 同一 DB** / **不一致 → 独立 DB** |

**判定結果の扱い:**

| 判定 | 意味 | 020 / 028 の扱い |
|---|---|---|
| **同一** | 検証 Vercel も本番 Vercel も同じ本番 Supabase を見ている | 検証だけ更新した状態で 020/028 **禁止**。両本番 Vercel が BFF になってから本番 DB に適用 |
| **独立** | 検証用に別 Supabase がある | 検証 DB では先に 025→027→020→028 を試験可。**本番 DB** への 020/028 は、本番向け両 Vercel が BFF になってから |

**現状の文書上の前提:** 2つの Vercel プロジェクトがあり、**同一の本番 Supabase を共有している可能性が高い**（分離済みとは未確認）。承認後の作業開始時に §0-A で必ず突き合わせる。同一と判明したら、検証専用の破壊的 SQL（020/028）は本番影響になるため、順序ゲートを厳守する。

### 025 の適用時期と管理者登録

- **いつ**: 端末認証・管理者画面を使う直前。BFF デプロイと同時期が望ましい。020 / 028 より前でよい。
- **前提**: `019`（`app_allowed_users` / `is_app_user`）適用済み。
- **管理者の作り方**（025 適用後）:
  1. 既存の業務用ユーザーが `app_allowed_users` にいることを確認
  2. SQL Editor で **明示的に** 1名だけ admin にする（推測で増やさない）:

```sql
UPDATE public.app_allowed_users
SET role = 'admin'
WHERE user_id = '<対象ユーザーの UUID>';
-- 確認
SELECT user_id, role FROM public.app_allowed_users WHERE role = 'admin';
```

  3. そのユーザーのメール／パスワードで `/admin/login` にログインできることを確認
  4. DEV 専用 Cookie（`DEVICE_AUTH_DEV_*`）は本番では絶対に有効にしない

### 028 適用後も動く認証（確認済み設計）

| 機能 | 経路 | 028 後 |
|---|---|---|
| パスワード解除（5回失敗後） | サーバーが anon クライアントで `signInWithPassword` → `is_app_user` RPC → 解除セッション発行（service_role） | **動作する**（`is_app_user` は authenticated に EXECUTE 維持。業務テーブル直アクセスは不要） |
| 管理者ログイン | Supabase Auth + `is_app_admin` | **動作する**（`is_app_admin` も EXECUTE 維持） |
| 業務 API | BFF + `requireAppApiUser` + service_role | **動作する** |
| ブラウザからの PostgREST 直 | authenticated / anon | **拒否される（意図どおり）** |

---

## 1. 切替前バックアップ（最初に行う具体手順）

**承認後の切替作業は、ここから開始する。** SQL・Vercel・Storage の変更より前。

詳細な手動バックアップ手順（無料プラン・CLI）: **`docs/phase6-manual-backup.md`**

### 1-0. 現状メモ（確認済み前提）

- 両 Vercel 本番コミット: `c0bcf44`
- 両 Vercel は **同一 Supabase**
- 無料プランのため **自動バックアップ不可** → 手動必須
- blau 側 `SUPABASE_SERVICE_ROLE_KEY` 未設定は切替時の別課題（バックアップ取得自体は DB パスワードで実施）

### 1-1. ロールバック先の記録

1. 本番向け Vercel プロジェクト A を開く
2. Deployments から **現在 Production のデプロイ** を開き、コミットハッシュ／デプロイ ID を控える
3. 本番向け Vercel プロジェクト B でも同様に控える
4. 控えた値を作業メモに「ロールバック先」として残す（現状コミットは `c0bcf44`）

### 1-2. Vercel 環境変数の控取

1. 各 Vercel プロジェクト → Settings → Environment Variables
2. Production（必要なら Preview）の一覧を画面保存または値を伏せてキー名一覧を控える
3. 特に `NEXT_PUBLIC_SUPABASE_URL` を両プロジェクトで比較し、**§0-A の判定結果**を確定する（現状: 同一）
4. `SUPABASE_SERVICE_ROLE_KEY` 等の秘密値そのものはチャットや Git に貼らない
5. blau 側に SERVICE_ROLE が無いことをメモし、BFF 切替前に設定する（020/028 より前のアプリ側ゲート）

### 1-3. Supabase 自動バックアップ

無料プランでは Dashboard の日次バックアップ／PITR は使えない。**§1-4 の手動取得が必須。**

### 1-4. 手動論理バックアップ（Homebrew + pg_dump・Docker なし）

保存先（Git 外・決定）:

```text
~/Documents/zaiko-starter-backups/YYYYMMDD-HHMM/
```

最短の取得物:

1. **必須** `public.dump` … 取得済み想定  
2. **推奨** `auth-users.sql`（`auth.users` + `auth.identities` の data-only）  
3. **Storage** `paper-scans` 等の **画像本体**（メタは任意）  
4. 既存 `supabase/rollback/*.sql` は維持  

手順全文: `docs/phase6-manual-backup.md`（§4-B / 4-C）。

### 1-5. バックアップ完了ゲート

次が揃うまで §2 以降（デプロイ・025 本体・Storage 変更）に進まない。

- [ ] 両 Vercel の現行デプロイ ID / コミットを記録した（`c0bcf44`）
- [ ] 両 Vercel の env キー一覧を控えた（blau の SERVICE_ROLE 欠落を含む）
- [ ] §0-A: **同一 Supabase** と確定済み
- [ ] `public.dump` 取得・`pg_restore -l` 検証済み
- [ ] `auth-users.sql` 取得済み
- [ ] 必要な Storage ファイル本体を控えた（`paper-scans` 等）

---

## 2. 正式本番 Vercel（zaiko-starter）への対応

**対象は `zaiko-starter` のみ。** `zaiko-starter-blau` は新規デプロイ対象外（`docs/production-single-url.md`）。

| 順序 | 操作 |
|---|---|
| 2-1 | 本番 DB（`NEXT_PUBLIC_SUPABASE_URL`）を確認済みであること |
| 2-2 | 検証用（あれば）にフェーズ5 BFF 完了版をデプロイ |
| 2-3 | 検証用にサーバー env を設定（§3）。`DEVICE_AUTH_DEV_STORE` は付けない |
| 2-4 | **zaiko-starter** へ BFF 完了版をデプロイ（まだ旧ログイン併用） |
| 2-5 | zaiko-starter へ env を段階投入（§3）。`DEVICE_AUTH_DISABLE_LEGACY_BYPASS` は最後 |
| 2-6 | 正式URLで BFF 経由の商品・入出庫・スケジュールが動くことを確認 |
| 2-7 | **ここまで完了するまで 020 / 028 は実行しない** |

本番を止めないため、デプロイ直後は **旧 `/login` 併用**（`DEVICE_AUTH_DISABLE_LEGACY_BYPASS` 未設定）で業務継続可能。

---

## 3. Vercel 環境変数の設定順

**zaiko-starter Production。**`NEXT_PUBLIC_` に秘密を載せない。

| 順 | 変数 | いつ |
|---|---|---|
| A | 既存 `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | 維持 |
| B | `DEVICE_AUTH_PEPPER`（32文字以上の新規ランダム） | 025 利用開始前 |
| C | `FORKLIFT_TARGET_X/Y/RX/RY`（本番座標。example の仮値をそのまま使わない） | ロック実機テスト前 |
| D | 任意調整: `DEVICE_REGISTRATION_*`, `UNLOCK_*`, `PASSWORD_UNLOCK_*` | 必要なら |
| E | （Storage 配置後）ロック bucket 名など | Storage 切替時 |
| F | `DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1` | **全端末登録＋必須確認完了後のみ** |

禁止: `DEVICE_AUTH_DEV_STORE=1`, `DEVICE_AUTH_DEV_ADMIN_*` を本番に入れない。

設定後、対象プロジェクトを再デプロイして env を読み込ませる。

---

## 4. SQL を一操作ずつ

各 migration ディレクトリの `*_precheck.sql` → 本体 → `*_postcheck.sql` を **SQL Editor で手動実行**。

### 4-A. 025

1. `supabase/migrations/025_precheck.sql` を実行し結果を保存
2. `supabase/migrations/025_device_auth_and_lock.sql` を実行
3. `supabase/migrations/025_postcheck.sql` でテーブル／関数存在を確認
4. §0 の管理者 `role='admin'` 更新を実行
5. `/admin/login` で管理者ログイン試験

ロールバック: `supabase/rollback/025_rollback.sql`（影響範囲を読んでから）

### 4-B. ロック素材 Storage（SQL の合間・ロック試験より前）

§5 をこの時点で完了させる。**ロック画面の実機テストより前。**

### 4-C. 027

1. `027_precheck.sql`
2. `027_schedule_entry_type_other.sql`
3. `027_postcheck.sql`
4. 今日の配置で「＋ その他」保存試験（項目名・担当者）

### 4-D. 020（両本番 Vercel が BFF 済みのゲート後のみ）

1. **ゲート再確認**: 本番向け Vercel 両方で BFF 経由業務が動いている
2. 検証 Vercel だけの更新状態ではないことを確認
3. 020 冒頭コメントどおり、旧 anon 直アクセスコードが残っていないことを確認
4. `020_restrict_anon_access.sql` 実行
5. anon キーでの REST 直アクセスが失敗することを確認
6. 両本番 Vercel で業務画面の再確認

### 4-E. 028

1. BFF＋020 後の業務動作を両本番 Vercel で再確認
2. `028_precheck.sql`
3. `028_lockdown_direct_access.sql`
4. `028_postcheck.sql`（anon/authenticated の業務テーブル権限が 0 行）
5. **必須再確認**:
   - 登録端末でイラスト解除
   - 5回失敗後の ID・パスワード解除
   - 管理者ログイン
   - KEYENCE 取込（解除済み端末から）

---

## 5. ロック画像（非公開 Storage）— ロック実機テストより前

詳細: `docs/phase3-storage-lock-assets.md`

**順序の原則:** Storage 配置 →（必要なら配信切替デプロイ）→ その後にロック画面の実機テスト。配置前に本番ロック試験を始めない。

1. Supabase Storage で private bucket `lock-assets` を作成（Public off）
2. 次のみアップロード（正解位置の参考画像は置かない）  
   `building.png` / `forklift.png` / `delivery-truck.svg` / `kei-truck.svg` / `pallets.svg`
3. 配信は既存の `/api/auth/device/asset/[name]`（登録端末 Cookie 必須・allowlist）のみ
4. 紙スキャン用 `paper-scans` とは bucket 分離のまま
5. コードが local `data/lock-assets/` フォールバックから Storage 読取へ切り替わる変更がある場合は、Storage 配置後の別承認デプロイで行う
6. 配置・配信確認後に §6 のロック実機へ進む

公開 GitHub 確認（現状）:

- `data/` は `.gitignore`
- `.env` / `.env*.local` は ignore
- 正解座標はサーバー env（`FORKLIFT_TARGET_*`）。example に仮値あり（本番値ではない）
- 本番 pepper / service_role をリポジトリに含めない

---

## 6. 端末登録の試験運用（本番止めない）

前提: §5 のロック素材配置が完了していること。

1. 管理者で登録コード／QR を発行
2. 試験端末3台まで登録（個人＝外線番号／共用＝名称）
3. イラスト解除 → 業務画面 → 再読込で再ロック → 通常遷移で解除維持を確認
4. 登録解除後に業務 API が 401/403 になることを確認
5. この間、未登録の既存利用者は **旧 `/login` 併用** で業務継続可能

---

## 7. 正式切替前の必須確認（実機）

以下が揃うまで `DEVICE_AUTH_DISABLE_LEGACY_BYPASS` を立てない。また **020 / 028 前**に可能な範囲で先に実施し、適用後にも再確認する。

- [ ] 実業務アカウントでのパスワード解除（5回失敗後）
- [ ] QR／登録コードによる端末登録
- [ ] KEYENCE 連続読取・取込（解除済み端末）
- [ ] OCR・紙スキャン保存
- [ ] 商品／棚／入出庫／棚卸／月別移動／未登録／スケジュール（その他含む）
- [ ] 管理者ログイン・端末解除・コード発行
- [ ] PC / iPad / スマートフォン表示
- [ ] 開発例外 env が本番に無いこと
- [ ] **両本番 Vercel** で上記の業務確認が取れていること（020/028 前ゲート）

---

## 8. 旧ログイン迂回の停止

1. 必須確認がすべて完了
2. 全常用端末が登録済み
3. **両**本番 Vercel に `DEVICE_AUTH_DISABLE_LEGACY_BYPASS=1` を追加して再デプロイ
4. `/login` だけでは業務画面・BFF に入れないことを確認
5. パスワード解除（登録済み端末）と管理者ログインは継続利用可能であることを確認

---

## 9. 問題発生時の復旧（早い順）

1. **env**: `DEVICE_AUTH_DISABLE_LEGACY_BYPASS` を削除して再デプロイ → 旧ログイン併用に戻る
2. **アプリ**: §1-1 で控えた安定デプロイへ Rollback（両 Vercel）
3. **028**: `supabase/rollback/028_rollback.sql`（authenticated 権限を戻す）
4. **020**: 原則ロールバックしない（anon 復活は危険）。やむを得ない場合のみ rollback を読み実行
5. **027**: other 行が無ければ `027_rollback.sql`
6. **025**: 端末認証を完全に止める場合のみ `025_rollback.sql`（管理者 role 列など影響大。手順を読んでから）

---

## 10. KEYENCE 通信の安全な考え方（service_role だけでは不十分）

現状の安全条件:

1. ブラウザ／外部からの取込は **`POST /api/keyence/import` のみ**（テーブル直ではない）
2. `requireAppApiUser` 必須 → 未ログイン・未解除は **401**
3. 更新系は Same-Origin 必須 → 外部 Origin は **403**
4. service_role は **サーバー内だけ**。クライアントに載せない
5. 既存ハンディ連携は「ログファイルをアプリに取り込み → 上記 API」のまま維持（ハンディが Supabase に直接書きに行かない）

切替後の運用:

- KEYENCE 取込画面は **登録済み＋解除済み端末**（または切替前の旧ログイン併用期間）から操作
- API キーをハンディに埋め込んで直叩きする方式は採用しない

---

## 11. 本 runbook で「まだやってはいけないこと」

- 本番 DB への SQL 実行
- 本番 Vercel env 変更
- 本番 Storage 変更
- commit / push / 本番反映

承認後、§1（バックアップ）から番号順に実行する。
