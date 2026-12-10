# 本番URLの単一化（zaiko-starter）

**正式本番URL:** `https://zaiko-starter.vercel.app`  
**廃止予定:** `https://zaiko-starter-blau.vercel.app`（プロジェクト `zaiko-starter-blau`）

この文書は運用手順です。在庫データ・Auth・端末登録・020/028・旧ログイン迂回はここでは変更しません。

---

## 現状（実施済み／保留）

| 項目 | 状態 |
|---|---|
| 正式URLを `zaiko-starter` に決定 | 承認済み |
| `zaiko-starter` の GitHub 自動デプロイ | **維持**（`main` → Production） |
| `zaiko-starter-blau` の GitHub 連携 | **切断済み**（push しても blau は新規デプロイされない） |
| blau の公開停止（`project pause` / 削除） | **保留**（会社PC実機＋BT-600受信確認後） |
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

## blau 公開停止（実機確認後・別承認で実行）

Git 切断だけでは **既存の `zaiko-starter-blau.vercel.app` は残ります。**  
業務画面へ入れなくするには、次のいずれかです。

### 推奨: Production を一時停止（可逆）

```bash
npx vercel project pause zaiko-starter-blau
```

- 訪問者にはエラーページが出る
- 再開: `npx vercel project resume zaiko-starter-blau`

### 代替: プロジェクト削除（不可逆に近い）

Dashboard または `npx vercel project delete zaiko-starter-blau`  
**実機・BT確認完了と明示承認があるまで実行しない。**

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
3. 環境変数の追加も `--project zaiko-starter` のみ  

```bash
# 例: Production env 確認
npx vercel env ls --project zaiko-starter
```

二重投入スクリプトは `zaiko-starter` 単体向けに更新済みです（`scripts/phase1-vercel-env-both.mjs`）。

---

## 会社PCでの確認チェック（公開停止前）

- [ ] ブックマークを `https://zaiko-starter.vercel.app` に変更
- [ ] ログイン／端末ロック解除（フォークリフト）
- [ ] 在庫・スケジュール・管理者画面
- [ ] BT-600: Bridge 起動 → `/data-transfer` → 「BT-600から受信」
- [ ] Bridge CORS 許可 Origin が正式URLであること

確認完了後、このチャットで「blau を公開停止してよい」と承認してください。
