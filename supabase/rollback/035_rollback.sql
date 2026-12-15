-- 035 の巻き戻し。端末登録データは削除しない。
ALTER TABLE public.registered_devices
  DROP COLUMN IF EXISTS forklift_lock_enabled;
