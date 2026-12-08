/**
 * 内線番号マスタ（サーバー側）
 * 共通登録コードの平文はここにもフロントにも書かない（サーバー env のみ）。
 */
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { isDeviceAuthDevStoreEnabled } from "@/lib/device-auth/config";

export type ExtensionKind = "fixed" | "free_name";

export type ExtensionEntry = {
  extension: string;
  displayName: string;
  kind: ExtensionKind;
  isActive: boolean;
  sortOrder: number;
};

/** マイグレーション 029 と同じ初期セット（DEV / フォールバック用） */
export const EXTENSION_DIRECTORY_SEED: ExtensionEntry[] = [
  { extension: "10", displayName: "藏元", kind: "fixed", isActive: true, sortOrder: 10 },
  { extension: "11", displayName: "寛子", kind: "fixed", isActive: true, sortOrder: 11 },
  { extension: "12", displayName: "衣笠", kind: "fixed", isActive: true, sortOrder: 12 },
  { extension: "13", displayName: "社長", kind: "fixed", isActive: true, sortOrder: 13 },
  { extension: "14", displayName: "杏菜", kind: "fixed", isActive: true, sortOrder: 14 },
  { extension: "15", displayName: "子機", kind: "fixed", isActive: true, sortOrder: 15 },
  { extension: "20", displayName: "社長", kind: "fixed", isActive: true, sortOrder: 20 },
  { extension: "21", displayName: "健吾", kind: "fixed", isActive: true, sortOrder: 21 },
  { extension: "22", displayName: "山田", kind: "fixed", isActive: true, sortOrder: 22 },
  { extension: "23", displayName: "松浦", kind: "fixed", isActive: true, sortOrder: 23 },
  { extension: "24", displayName: "内海", kind: "fixed", isActive: true, sortOrder: 24 },
  { extension: "25", displayName: "紘平", kind: "fixed", isActive: true, sortOrder: 25 },
  { extension: "26", displayName: "バオ", kind: "fixed", isActive: true, sortOrder: 26 },
  { extension: "27", displayName: "未貴", kind: "fixed", isActive: true, sortOrder: 27 },
  {
    extension: "55",
    displayName: "未割当（手入力）",
    kind: "free_name",
    isActive: true,
    sortOrder: 55,
  },
];

export function normalizeExtension(raw: string): string {
  return raw.replace(/[^\d]/g, "").replace(/^0+/, "") || raw.trim();
}

/** 内線は数字のみ・先頭ゼロを落とさない運用もあるため、入力は数字以外除去＋trim */
export function normalizeExtensionInput(raw: string): string {
  return raw.replace(/[^\d]/g, "").trim();
}

export async function listActiveExtensions(): Promise<ExtensionEntry[]> {
  if (isDeviceAuthDevStoreEnabled()) {
    return EXTENSION_DIRECTORY_SEED.filter((e) => e.isActive).sort(
      (a, b) => a.sortOrder - b.sortOrder
    );
  }
  if (!isSupabaseAdminConfigured()) {
    return EXTENSION_DIRECTORY_SEED.filter((e) => e.isActive);
  }
  try {
    const { data, error } = await createSupabaseAdmin()
      .from("device_extension_directory")
      .select("extension, display_name, kind, is_active, sort_order")
      .eq("is_active", true)
      .order("sort_order", { ascending: true });
    if (error || !data?.length) {
      // 029 未適用時はシードで開発継続（本番適用前のローカル確認用）
      return EXTENSION_DIRECTORY_SEED.filter((e) => e.isActive);
    }
    return data.map((row) => ({
      extension: String(row.extension),
      displayName: String(row.display_name),
      kind: row.kind === "free_name" ? "free_name" : "fixed",
      isActive: row.is_active === true,
      sortOrder: Number(row.sort_order) || 0,
    }));
  } catch {
    return EXTENSION_DIRECTORY_SEED.filter((e) => e.isActive);
  }
}

export async function resolveExtensionEntry(
  extensionRaw: string
): Promise<ExtensionEntry | null> {
  const extension = normalizeExtensionInput(extensionRaw);
  if (!extension) return null;
  const list = await listActiveExtensions();
  return list.find((e) => e.extension === extension) ?? null;
}
