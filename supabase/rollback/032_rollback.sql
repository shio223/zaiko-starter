-- 032 の巻き戻し。端末登録データは削除しない。
ALTER TABLE public.registered_devices
  DROP CONSTRAINT IF EXISTS registered_devices_access_mode_check;
ALTER TABLE public.registered_devices
  DROP COLUMN IF EXISTS access_mode;
