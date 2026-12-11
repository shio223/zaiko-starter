-- 032: スケジュール閲覧専用端末の区分
-- 既存端末は standard のまま。RLS・権限は変更しない。

BEGIN;

ALTER TABLE public.registered_devices
  ADD COLUMN IF NOT EXISTS access_mode TEXT NOT NULL DEFAULT 'standard';

ALTER TABLE public.registered_devices
  DROP CONSTRAINT IF EXISTS registered_devices_access_mode_check;

ALTER TABLE public.registered_devices
  ADD CONSTRAINT registered_devices_access_mode_check
  CHECK (access_mode IN ('standard', 'schedule_display'));

COMMENT ON COLUMN public.registered_devices.access_mode IS
  'standard=通常端末 / schedule_display=スケジュール閲覧専用端末';

COMMIT;

NOTIFY pgrst, 'reload schema';
