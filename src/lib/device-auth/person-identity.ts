/**
 * 端末を「社員（人物）」単位で扱うためのキー。
 *
 * - 固定内線: line:{内線}（複数端末を同一人物）
 * - 内線55（free_name）: device:{端末ID}
 *   ※同姓同名があり得るため、氏名だけでは同一人物と確定しない
 * - 共用端末: 人物キーなし（端末単位のみ）
 */
import type { RegisteredDevice } from "@/lib/device-auth/types";
import {
  normalizeExtensionInput,
  resolveExtensionEntry,
} from "@/lib/device-auth/extension-directory";

export type PersonIdentity = {
  personKey: string;
  label: string;
  ownershipType: "personal";
  externalLineNumber: string;
  /** free_name のとき true。氏名での統合はしない */
  freeName: boolean;
};

export function isLinePersonKey(personKey: string): boolean {
  return personKey.startsWith("line:");
}

export function isDevicePersonKey(personKey: string): boolean {
  return personKey.startsWith("device:");
}

export function lineFromPersonKey(personKey: string): string | null {
  if (!isLinePersonKey(personKey)) return null;
  return personKey.slice("line:".length) || null;
}

export function deviceIdFromPersonKey(personKey: string): string | null {
  if (!isDevicePersonKey(personKey)) return null;
  return personKey.slice("device:".length) || null;
}

export async function resolvePersonIdentity(
  device: RegisteredDevice
): Promise<PersonIdentity | null> {
  if (device.ownership_type !== "personal") return null;
  const line = normalizeExtensionInput(device.external_line_number ?? "");
  if (!line) return null;

  const entry = await resolveExtensionEntry(line);
  const freeName = entry?.kind === "free_name";

  if (freeName) {
    const label =
      (device.registered_display_name || "").trim() ||
      device.device_label.trim() ||
      `内線${line}`;
    return {
      personKey: `device:${device.id}`,
      label,
      ownershipType: "personal",
      externalLineNumber: line,
      freeName: true,
    };
  }

  const label =
    (device.registered_display_name || "").trim() ||
    device.device_label.trim() ||
    (entry?.displayName ?? `内線${line}`);

  return {
    personKey: `line:${line}`,
    label,
    ownershipType: "personal",
    externalLineNumber: line,
    freeName: false,
  };
}

/** 同期版（マスタを引かない）。一覧の暫定グルーピング用。55 は端末単位。 */
export function personKeyFromDeviceSync(device: RegisteredDevice): string | null {
  if (device.ownership_type !== "personal") return null;
  const line = normalizeExtensionInput(device.external_line_number ?? "");
  if (!line) return null;
  if (line === "55") return `device:${device.id}`;
  return `line:${line}`;
}

export function personLabelFromDeviceSync(device: RegisteredDevice): string {
  const name =
    (device.registered_display_name || "").trim() || device.device_label.trim();
  if (name) return name;
  const line = normalizeExtensionInput(device.external_line_number ?? "");
  return line ? `内線${line}` : "（名称なし）";
}
