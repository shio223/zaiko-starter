-- 035: 端末ごとのフォークリフトロック有効／無効
-- 新しい端末区分は追加しない。既存の共用／個人端末にフラグを足すだけ。
-- 既定 true = 従来どおりロックあり。既存行も true。

BEGIN;

ALTER TABLE public.registered_devices
  ADD COLUMN IF NOT EXISTS forklift_lock_enabled BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN public.registered_devices.forklift_lock_enabled IS
  'true=フォークリフトロック適用 / false=ロック画面・アイドル再ロックなし（端末登録・認証は必須）';

COMMIT;

NOTIFY pgrst, 'reload schema';
