# 本番URLの単一化（zaiko-starter）

**正式本番URL:** `https://zaiko-starter.vercel.app`  
**廃止予定:** `https://zaiko-starter-blau.vercel.app`（プロジェクト `zaiko-starter-blau`）

## 運用方針（厳守）

- 本番デプロイは **`zaiko-starter` のみ**。
- **`zaiko-starter-blau` へのデプロイは禁止**（Git 自動・CLI 手動の両方）。
- CLI 手動デプロイも **`zaiko-starter` のみ**（`--project zaiko-starter`）。
- blau の pause / 削除 / 設定変更は、**明示承認があるまで実行しない**。
- Cursor ルール: `.cursor/rules/production-zaiko-starter-only.mdc`

この文書は運用手順です。在庫データ・Auth・端末登録・020/028・旧ログイン迂回はここでは変更しません。

---

## 現状（実施済み／保留）

| 項目 | 状態 |
|---|---|
| 正式URLを `zaiko-starter` に決定 | 承認済み |
| `zaiko-starter` の GitHub 自動デプロイ | **維持**（`main` → Production） |
| `zaiko-starter-blau` の GitHub 連携 | **切断済み**（push しても blau は新規デプロイされない） |
| `zaiko-starter-blau` への CLI デプロイ | **禁止**（今後は実施しない） |
| blau の公開停止（`project pause`） | **実施済み**（2026-12-15・段階A。削除は未実施） |
| blau プロジェクト削除 | **未実施**（段階Cは別承認が必要） |
| SQL 020 / 028 / `DEVICE_AUTH_DISABLE_LEGACY_BYPASS` | **禁止のまま** |

---

## Supabase Auth URL（Dashboard）

Management API トークンが無い場合は手動です。

1. [Supabase Dashboard](https://supabase.com/dashboard) → プロジェクト **Zaiko STARTER**（`qpnbgxglazsrovsgemqi`）
2. **Authentication** → **URL Configuration**
3. **Site URL** を次に設定（統一）:
   - `https://zaiko-starter.vercel.app`
4. **Redirect URLs** に少なくとも次を含める:
   - `https://zaiko-starter.vercel.app/**`
   - （移行確認中のみ）`https://zaiko-starter-blau.vercel.app/**`
5. 会社PC確認と BT 受信確認が終わったら、Redirect から **blau を削除**

Site URL 変更は Auth のリダイレクト先に影響します。在庫データや端末登録テーブルは変わりません。

---

## 依存関係（確認結果・読取のみ）

| 項目 | zaiko-starter | zaiko-starter-blau |
|---|---|---|
| Vercel プロジェクト | 本番（維持） | 別プロジェクト（停止候補） |
| GitHub 連携 | `shio223/zaiko-starter` `main` | **なし**（切断済み） |
| 本番ドメイン | `zaiko-starter.vercel.app` | `zaiko-starter-blau.vercel.app` |
| Supabase URL | 同一プロジェクト（`qpnbgxglazsrovsgemqi`） | 同一（env で同じ DB を参照） |
| ローカル `.vercel` リンク | `zaiko-starter` | — |

**重要:** blau は starter と**同じ Supabase** を見ています。  
blau を pause / 削除しても **DB・端末・在庫データは消えません**（Vercel 側の公開だけが対象）。  
逆に、blau の env を消したり Supabase 側を触ると starter に影響し得るため、**停止作業では Supabase / GitHub / starter の env に触らない**こと。

---

## blau を利用できない状態にする（安全な停止方法・未実行）

Git 切断だけでは **既存の `zaiko-starter-blau.vercel.app` は残ります。**  
業務画面へ入れなくするには、次の順が安全です。

### 段階 A（推奨・可逆）: プロジェクト一時停止

```bash
npx vercel project pause zaiko-starter-blau --scope shio223s-projects
```

- 効果: `zaiko-starter-blau.vercel.app` が応答しなくなる（エラーページ）
- 影響しないもの: `zaiko-starter`、GitHub、Supabase、登録端末・業務データ
- 再開: `npx vercel project resume zaiko-starter-blau --scope shio223s-projects`

### 段階 B（任意・可逆）: Supabase Redirect から blau を外す

Dashboard → Authentication → URL Configuration の Redirect URLs から  
`https://zaiko-starter-blau.vercel.app/**` を削除。  
Site URL は `https://zaiko-starter.vercel.app` のまま。

### 段階 C（最終・不可逆に近い）: プロジェクト削除

Dashboard または `npx vercel project delete zaiko-starter-blau`  
**段階 A で問題ないことを確認し、明示承認があるまで実行しない。**  
削除しても Supabase データは残るが、blau 側のデプロイ履歴・env コピーは消える。

### やってはいけないこと

- `zaiko-starter` の pause / 削除 / env 削除
- GitHub リポジトリの削除・設定変更（blau 停止のためには不要）
- Supabase プロジェクトの停止・キーローテ（blau 停止のためには不要）
- 端末 Cookie や `registered_devices` の一括削除

### 補足（すでに SSO 保護されているもの）

次は Vercel Authentication（SSO）付きで、一般ユーザーは入れません。

- `*-git-main-*.vercel.app`
- 個別デプロイURL（`*-xxxxx-*.vercel.app`）
- `*-shio223s-projects.vercel.app`

止める必要があるのは主に **本番エイリアス** `https://zaiko-starter-blau.vercel.app` です。

---

## 今後の本番反映

1. コードを `main` に push する  
2. **自動デプロイ先は `zaiko-starter` のみ**  
3. CLI を使う場合も `--project zaiko-starter` のみ（**blau 禁止**）  
4. 環境変数の追加も `--project zaiko-starter` のみ  

```bash
# 例: Production env 確認
npx vercel env ls --project zaiko-starter

# 例: どうしても CLI デプロイする場合（blau は使わない）
npx vercel deploy --prod --yes --scope shio223s-projects --project zaiko-starter
```

二重投入スクリプトは `zaiko-starter` 単体向けです（`scripts/phase1-vercel-env-both.mjs`）。

---

## 会社PCでの確認チェック（公開停止前）

- [ ] ブックマークを `https://zaiko-starter.vercel.app` に変更
- [ ] ログイン／端末ロック解除（フォークリフト）
- [ ] 在庫・スケジュール・管理者画面
- [ ] BT-600: Bridge 起動 → `/data-transfer` → 「BT-600から受信」
- [ ] Bridge CORS 許可 Origin が正式URLであること

確認完了後、このチャットで「blau を公開停止してよい」（段階 A / B / C のどれか）と承認してください。  
**承認するまで pause・削除は実行しません。**
