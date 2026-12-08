-- 029 適用後確認（読み取り専用）
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'registered_devices'
  AND column_name = 'registered_display_name';

SELECT extension, display_name, kind, is_active
FROM public.device_extension_directory
ORDER BY sort_order, extension;

SELECT COUNT(*) AS fixed_count
FROM public.device_extension_directory
WHERE kind = 'fixed' AND is_active = true;

SELECT COUNT(*) AS free_name_count
FROM public.device_extension_directory
WHERE kind = 'free_name' AND extension = '55' AND is_active = true;
