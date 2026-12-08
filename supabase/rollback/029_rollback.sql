-- 029 ロールバック（内線マスタ削除・氏名列削除）
-- 既存端末のその他列・ロック状態は維持する。
BEGIN;

DROP TABLE IF EXISTS public.device_extension_directory;

ALTER TABLE public.registered_devices
  DROP COLUMN IF EXISTS registered_display_name;

COMMIT;
