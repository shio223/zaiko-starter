-- 029 適用前確認（読み取り専用）
SELECT to_regclass('public.registered_devices') AS registered_devices;

SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'registered_devices'
  AND column_name = 'registered_display_name';

SELECT to_regclass('public.device_extension_directory') AS device_extension_directory;
