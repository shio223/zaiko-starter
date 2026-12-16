import { matchAnnouncementTarget } from "@/lib/device-auth/device-reassign";
import {
  personKeyFromDeviceSync,
  personLabelFromDeviceSync,
  resolvePersonIdentity,
} from "@/lib/device-auth/person-identity";
import { listRegisteredDevices } from "@/lib/device-auth/service";
import type { RegisteredDevice } from "@/lib/device-auth/types";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import type {
  AnnouncementAckRow,
  AnnouncementRow,
  AnnouncementTargetMode,
  AnnouncementTargetRow,
  CreateAnnouncementInput,
  RecipientUnit,
} from "@/lib/announcements/types";

function admin() {
  if (!isSupabaseAdminConfigured()) {
    throw new Error("Supabase admin is not configured");
  }
  return createSupabaseAdmin();
}

function isExpired(expiresAt: string | null, now = new Date()): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() <= now.getTime();
}

function isLive(row: AnnouncementRow, now = new Date()): boolean {
  return row.status === "active" && !isExpired(row.expires_at, now);
}

export async function listAnnouncementTargetsForAdmin(): Promise<{
  persons: Array<{
    personKey: string;
    label: string;
    line: string;
    deviceCount: number;
    freeName: boolean;
  }>;
  devices: Array<{
    id: string;
    label: string;
    ownershipType: "personal" | "shared";
    deviceType: string;
    personKey: string | null;
  }>;
}> {
  const devices = (await listRegisteredDevices()).filter((d) => d.status === "active");
  const personMap = new Map<
    string,
    { personKey: string; label: string; line: string; deviceCount: number; freeName: boolean }
  >();

  for (const d of devices) {
    if (d.ownership_type !== "personal") continue;
    const identity = await resolvePersonIdentity(d);
    if (!identity) continue;
    const cur = personMap.get(identity.personKey);
    if (cur) {
      cur.deviceCount += 1;
    } else {
      personMap.set(identity.personKey, {
        personKey: identity.personKey,
        label: identity.label,
        line: identity.externalLineNumber,
        deviceCount: 1,
        freeName: identity.freeName,
      });
    }
  }

  const persons = [...personMap.values()].sort((a, b) =>
    a.label.localeCompare(b.label, "ja")
  );

  const deviceRows = devices
    .map((d) => ({
      id: d.id,
      label:
        d.device_label.trim() ||
        (d.ownership_type === "personal"
          ? personLabelFromDeviceSync(d)
          : "（名称なし）"),
      ownershipType: d.ownership_type,
      deviceType: d.device_type,
      personKey:
        d.ownership_type === "personal" ? personKeyFromDeviceSync(d) : null,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "ja"));

  return { persons, devices: deviceRows };
}

function resolveTargetMode(input: CreateAnnouncementInput): AnnouncementTargetMode {
  if (input.targetAll) return "all";
  const hasP = (input.personKeys?.length ?? 0) > 0;
  const hasD = (input.deviceIds?.length ?? 0) > 0;
  if (hasP && hasD) return "mixed";
  if (hasP) return "persons";
  if (hasD) return "devices";
  throw new Error("配信対象を指定してください。");
}

type TargetPayload = {
  target_type: "person" | "device";
  person_key?: string;
  device_id?: string;
  label_snapshot: string;
};

/** 作成時点の有効端末から宛先スナップショットを構築（以降増減しない） */
async function buildTargetSnapshot(
  input: CreateAnnouncementInput
): Promise<TargetPayload[]> {
  const active = (await listRegisteredDevices()).filter((d) => d.status === "active");
  const out: TargetPayload[] = [];
  const seenPerson = new Set<string>();
  const seenDevice = new Set<string>();

  const pushPerson = async (d: RegisteredDevice) => {
    const identity = await resolvePersonIdentity(d);
    if (!identity || seenPerson.has(identity.personKey)) return;
    seenPerson.add(identity.personKey);
    out.push({
      target_type: "person",
      person_key: identity.personKey,
      label_snapshot: identity.label,
    });
  };

  const pushDevice = (d: RegisteredDevice) => {
    if (seenDevice.has(d.id)) return;
    seenDevice.add(d.id);
    out.push({
      target_type: "device",
      device_id: d.id,
      label_snapshot:
        d.device_label.trim() ||
        (d.ownership_type === "personal"
          ? personLabelFromDeviceSync(d)
          : "（名称なし）"),
    });
  };

  if (input.targetAll) {
    for (const d of active) {
      if (d.ownership_type === "personal") {
        await pushPerson(d);
      } else {
        pushDevice(d);
      }
    }
    return out;
  }

  const wantPersons = new Set(input.personKeys ?? []);
  const wantDevices = new Set(input.deviceIds ?? []);

  for (const d of active) {
    if (d.ownership_type === "personal") {
      const identity = await resolvePersonIdentity(d);
      if (identity && wantPersons.has(identity.personKey)) {
        await pushPerson(d);
      }
    }
  }

  // 社員指定と端末指定が重なる場合は社員ユニットのみ残す（確認人数の二重計上を防ぐ）
  for (const d of active) {
    if (!wantDevices.has(d.id)) continue;
    if (d.ownership_type === "personal") {
      const identity = await resolvePersonIdentity(d);
      if (identity && seenPerson.has(identity.personKey)) {
        continue;
      }
    }
    pushDevice(d);
  }

  return out;
}

export async function createAnnouncement(
  input: CreateAnnouncementInput
): Promise<AnnouncementRow> {
  const title = input.title.trim();
  const body = input.body.trim();
  if (!title || !body) {
    throw new Error("タイトルと本文を入力してください。");
  }

  const targetMode = resolveTargetMode(input);
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime())) {
    throw new Error("有効期限が不正です。");
  }
  if (expiresAt && expiresAt.getTime() <= Date.now()) {
    throw new Error("有効期限は現在より後の日時を指定してください。");
  }

  const targets = await buildTargetSnapshot(input);
  if (targets.length === 0) {
    throw new Error("有効な配信対象がありません。");
  }

  const sb = admin();
  const { data: id, error } = await sb.rpc("create_app_announcement", {
    p_title: title,
    p_body: body,
    p_target_mode: targetMode,
    p_expires_at: expiresAt ? expiresAt.toISOString() : null,
    p_created_by: input.createdBy,
    p_targets: targets,
  });
  if (error || !id) {
    throw new Error(error?.message ?? "お知らせを保存できませんでした。");
  }

  const { data: row, error: loadErr } = await sb
    .from("app_announcements")
    .select("*")
    .eq("id", id)
    .single();
  if (loadErr || !row) {
    throw new Error(loadErr?.message ?? "お知らせの再読込に失敗しました。");
  }
  return row as AnnouncementRow;
}

export async function stopAnnouncement(
  id: string
): Promise<AnnouncementRow | null> {
  const sb = admin();
  const { data, error } = await sb
    .from("app_announcements")
    .update({
      status: "stopped",
      stopped_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("status", "active")
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as AnnouncementRow | null) ?? null;
}

async function loadTargets(announcementIds: string[]): Promise<AnnouncementTargetRow[]> {
  if (announcementIds.length === 0) return [];
  const sb = admin();
  const { data, error } = await sb
    .from("app_announcement_targets")
    .select("*")
    .in("announcement_id", announcementIds);
  if (error) throw new Error(error.message);
  return (data as AnnouncementTargetRow[]) ?? [];
}

async function loadAcks(announcementIds: string[]): Promise<AnnouncementAckRow[]> {
  if (announcementIds.length === 0) return [];
  const sb = admin();
  const { data, error } = await sb
    .from("app_announcement_acks")
    .select("*")
    .in("announcement_id", announcementIds)
    .order("acked_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data as AnnouncementAckRow[]) ?? [];
}

/**
 * 配信対象ユニットはスナップショット行のみ（ライブ展開しない）。
 * 件数は announcement.recipient_count と一致する想定。
 */
export function resolveRecipientUnitsFromTargets(
  targets: AnnouncementTargetRow[]
): RecipientUnit[] {
  const units: RecipientUnit[] = [];
  for (const t of targets) {
    if (t.target_type === "person" && t.person_key) {
      units.push({
        kind: "person",
        key: t.person_key,
        label: t.label_snapshot || t.person_key,
      });
    } else if (t.target_type === "device") {
      const key = t.device_id_snapshot || t.device_id;
      if (!key) continue;
      units.push({
        kind: "device",
        key,
        label: t.label_snapshot || key,
      });
    }
  }
  return units;
}

function ackMatchesUnit(ack: AnnouncementAckRow, unit: RecipientUnit): boolean {
  if (unit.kind === "person") {
    return ack.person_key === unit.key;
  }
  return (
    ack.device_id_snapshot === unit.key ||
    ack.device_id === unit.key
  );
}

export async function listAnnouncementsForAdmin(): Promise<
  Array<{
    announcement: AnnouncementRow;
    targetCount: number;
    ackedCount: number;
    unackedCount: number;
    targets: AnnouncementTargetRow[];
  }>
> {
  const sb = admin();
  const { data, error } = await sb
    .from("app_announcements")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  const rows = (data as AnnouncementRow[]) ?? [];
  const ids = rows.map((r) => r.id);
  const [targets, acks] = await Promise.all([loadTargets(ids), loadAcks(ids)]);

  const targetsBy = new Map<string, AnnouncementTargetRow[]>();
  for (const t of targets) {
    const list = targetsBy.get(t.announcement_id) ?? [];
    list.push(t);
    targetsBy.set(t.announcement_id, list);
  }
  const acksBy = new Map<string, AnnouncementAckRow[]>();
  for (const a of acks) {
    const list = acksBy.get(a.announcement_id) ?? [];
    list.push(a);
    acksBy.set(a.announcement_id, list);
  }

  const out = [];
  for (const announcement of rows) {
    const tList = targetsBy.get(announcement.id) ?? [];
    const aList = acksBy.get(announcement.id) ?? [];
    const units = resolveRecipientUnitsFromTargets(tList);
    const targetCount = announcement.recipient_count || units.length;
    const ackedCount = units.filter((u) =>
      aList.some((a) => ackMatchesUnit(a, u))
    ).length;
    out.push({
      announcement,
      targetCount,
      ackedCount,
      unackedCount: Math.max(0, targetCount - ackedCount),
      targets: tList,
    });
  }
  return out;
}

export async function getAnnouncementDetailForAdmin(id: string): Promise<{
  announcement: AnnouncementRow;
  targets: AnnouncementTargetRow[];
  recipients: Array<
    RecipientUnit & {
      acked: boolean;
      ackedAt: string | null;
      ackedByDeviceId: string | null;
      displayName: string | null;
    }
  >;
  targetCount: number;
  ackedCount: number;
  unackedCount: number;
} | null> {
  const sb = admin();
  const { data, error } = await sb
    .from("app_announcements")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const announcement = data as AnnouncementRow;
  const [targets, acks] = await Promise.all([loadTargets([id]), loadAcks([id])]);
  const units = resolveRecipientUnitsFromTargets(targets);
  const recipients = units.map((u) => {
    const ack = acks.find((a) => ackMatchesUnit(a, u));
    return {
      ...u,
      acked: Boolean(ack),
      ackedAt: ack?.acked_at ?? null,
      ackedByDeviceId:
        ack?.acked_by_device_id_snapshot ?? ack?.acked_by_device_id ?? null,
      displayName: ack?.display_name ?? null,
    };
  });
  const targetCount = announcement.recipient_count || recipients.length;
  const ackedCount = recipients.filter((r) => r.acked).length;
  return {
    announcement,
    targets,
    recipients,
    targetCount,
    ackedCount,
    unackedCount: Math.max(0, targetCount - ackedCount),
  };
}

/**
 * スナップショット照合のみ。
 * ・社員指定: person_key 一致 → 新端末でも確認状態を共有
 * ・端末指定: device_id / device_id_snapshot 一致
 * ・社員対象があれば person 優先（端末指定との重複時）
 */
function deviceIsTargeted(
  device: RegisteredDevice,
  personKey: string | null,
  targets: AnnouncementTargetRow[],
  currentPersonLabel: string | null
): { scope: "person" | "device"; scopeKey: string } | null {
  return matchAnnouncementTarget(device.id, personKey, targets, currentPersonLabel);
}

export async function listPendingAnnouncementsForDevice(
  device: RegisteredDevice
): Promise<
  Array<{
    id: string;
    title: string;
    body: string;
    createdAt: string;
    expiresAt: string | null;
  }>
> {
  if (device.status !== "active") return [];
  const identity = await resolvePersonIdentity(device);
  const personKey = identity?.personKey ?? null;

  const sb = admin();
  const { data, error } = await sb
    .from("app_announcements")
    .select("*")
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(100);
  if (error) throw new Error(error.message);
  const rows = ((data as AnnouncementRow[]) ?? []).filter((r) => isLive(r));
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.id);
  const [targets, acks] = await Promise.all([loadTargets(ids), loadAcks(ids)]);
  const targetsBy = new Map<string, AnnouncementTargetRow[]>();
  for (const t of targets) {
    const list = targetsBy.get(t.announcement_id) ?? [];
    list.push(t);
    targetsBy.set(t.announcement_id, list);
  }
  const acksBy = new Map<string, AnnouncementAckRow[]>();
  for (const a of acks) {
    const list = acksBy.get(a.announcement_id) ?? [];
    list.push(a);
    acksBy.set(a.announcement_id, list);
  }

  const pending = [];
  for (const announcement of rows) {
    const tList = targetsBy.get(announcement.id) ?? [];
    const scope = deviceIsTargeted(device, personKey, tList, identity?.label ?? null);
    if (!scope) continue;
    const aList = acksBy.get(announcement.id) ?? [];
    const acked =
      scope.scope === "person"
        ? aList.some((a) => a.person_key === scope.scopeKey)
        : aList.some(
            (a) =>
              a.device_id_snapshot === scope.scopeKey ||
              a.device_id === scope.scopeKey
          );
    if (acked) continue;
    pending.push({
      id: announcement.id,
      title: announcement.title,
      body: announcement.body,
      createdAt: announcement.created_at,
      expiresAt: announcement.expires_at,
    });
  }
  return pending;
}

export async function acknowledgeAnnouncement(input: {
  announcementId: string;
  device: RegisteredDevice;
}): Promise<
  | { ok: true }
  | { ok: false; code: "not_found" | "not_targeted" | "stopped"; message: string }
> {
  const device = input.device;
  if (device.status !== "active") {
    return { ok: false, code: "not_found", message: "端末が無効です。" };
  }

  const sb = admin();
  const { data, error } = await sb
    .from("app_announcements")
    .select("*")
    .eq("id", input.announcementId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) {
    return { ok: false, code: "not_found", message: "お知らせが見つかりません。" };
  }
  const announcement = data as AnnouncementRow;
  if (!isLive(announcement)) {
    return {
      ok: false,
      code: "stopped",
      message: "このお知らせは配信停止または期限切れです。",
    };
  }

  const identity = await resolvePersonIdentity(device);
  const targets = await loadTargets([announcement.id]);
  const scope = deviceIsTargeted(
    device,
    identity?.personKey ?? null,
    targets,
    identity?.label ?? null
  );
  // 内線55の旧所有者宛ては RPC が端末IDだけで一致させるため、ここで先に拒否する。
  // 過去の確認者名・確認日時は更新しない。
  if (!scope) {
    return { ok: false, code: "not_targeted", message: "このお知らせの対象外です。" };
  }

  // person_key / display_name は RPC が端末行から導出。クライアント入力は使わない。
  const { data: result, error: ackErr } = await sb.rpc("ack_app_announcement", {
    p_announcement_id: announcement.id,
    p_acked_by_device_id: device.id,
  });
  if (ackErr) {
    throw new Error(ackErr.message);
  }
  const code = typeof result === "string" ? result : "";
  if (code === "ok") {
    return { ok: true };
  }
  if (code === "not_targeted") {
    return { ok: false, code: "not_targeted", message: "このお知らせの対象外です。" };
  }
  if (code === "stopped") {
    return {
      ok: false,
      code: "stopped",
      message: "このお知らせは配信停止または期限切れです。",
    };
  }
  return { ok: false, code: "not_found", message: "お知らせが見つかりません。" };
}
