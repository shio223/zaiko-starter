/**
 * ブラウザ用 Supabase クライアント（Cookie セッション共有）
 * @supabase/ssr の公式 createBrowserClient を使う。
 *
 * ※ ブラウザ側の操作からのみ呼び出すこと（service_role は使わない）。
 */
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAnonKey, getSupabaseUrl } from "@/lib/supabase/env";

export function createBrowserSupabaseClient(): SupabaseClient {
  return createBrowserClient(getSupabaseUrl(), getSupabaseAnonKey());
}
