/**
 * 開発専用のメモリ店舗（DEVICE_AUTH_DEV_STORE=1 のときのみ）
 * 本番ビルドでは isDeviceAuthDevStoreEnabled() が false のため使われない
 */
import { randomUUID } from "node:crypto";
import type {
  RateLimitRow,
  RegisteredDevice,
  RegistrationCode,
  UnlockSession,
} from "@/lib/device-auth/types";

type AuditRow = {
  id: string;
  event_type: string;
  actor_user_id: string | null;
  device_id: string | null;
  external_line_number: string | null;
  detail: Record<string, unknown>;
  created_at: string;
};

const g = globalThis as typeof globalThis & {
  __zaikoDeviceAuthStore?: {
    devices: Map<string, RegisteredDevice>;
    codes: Map<string, RegistrationCode>;
    sessions: Map<string, UnlockSession>;
    rates: Map<string, RateLimitRow>;
    audits: AuditRow[];
  };
};

function store() {
  if (!g.__zaikoDeviceAuthStore) {
    g.__zaikoDeviceAuthStore = {
      devices: new Map(),
      codes: new Map(),
      sessions: new Map(),
      rates: new Map(),
      audits: [],
    };
  }
  return g.__zaikoDeviceAuthStore;
}

function nowIso() {
  return new Date().toISOString();
}

export const memoryDeviceStore = {
  async findDeviceByTokenHash(tokenHash: string): Promise<RegisteredDevice | null> {
    for (const d of store().devices.values()) {
      if (d.token_hash === tokenHash) return { ...d };
    }
    return null;
  },

  async getDevice(id: string): Promise<RegisteredDevice | null> {
    const d = store().devices.get(id);
    return d ? { ...d } : null;
  },

  async insertDevice(
    input: Omit<RegisteredDevice, "id" | "registered_at" | "updated_at" | "revoked_at" | "revoked_by" | "revoked_reason" | "last_used_at" | "failed_unlock_attempts" | "locked_until" | "status"> & {
      status?: RegisteredDevice["status"];
      failed_unlock_attempts?: number;
      locked_until?: string | null;
    }
  ): Promise<RegisteredDevice> {
    const id = randomUUID();
    const row: RegisteredDevice = {
      id,
      token_hash: input.token_hash,
      ownership_type: input.ownership_type,
      external_line_number: input.external_line_number,
      registered_display_name: input.registered_display_name ?? "",
      device_type: input.device_type,
      device_label: input.device_label,
      status: input.status ?? "active",
      failed_unlock_attempts: input.failed_unlock_attempts ?? 0,
      locked_until: input.locked_until ?? null,
      registered_at: nowIso(),
      registered_by: input.registered_by,
      last_used_at: null,
      expires_at: input.expires_at,
      revoked_at: null,
      revoked_by: null,
      revoked_reason: "",
      updated_at: nowIso(),
      access_mode: "standard",
      forklift_lock_enabled: true,
    };
    store().devices.set(id, row);
    return { ...row };
  },

  async updateDevice(
    id: string,
    patch: Partial<RegisteredDevice>
  ): Promise<RegisteredDevice | null> {
    const current = store().devices.get(id);
    if (!current) return null;
    const next = { ...current, ...patch, id, updated_at: nowIso() };
    store().devices.set(id, next);
    return { ...next };
  },

  /** 有効端末だけ、区分・所有者の列だけ更新する。トークンと既存設定は維持。 */
  async updateActiveDeviceOwnership(
    id: string,
    patch: Pick<
      RegisteredDevice,
      | "ownership_type"
      | "external_line_number"
      | "registered_display_name"
      | "device_label"
    >
  ): Promise<RegisteredDevice | null> {
    const current = store().devices.get(id);
    if (!current || current.status !== "active") return null;
    const next: RegisteredDevice = {
      ...current,
      ownership_type: patch.ownership_type,
      external_line_number: patch.external_line_number,
      registered_display_name: patch.registered_display_name,
      device_label: patch.device_label,
      id: current.id,
      token_hash: current.token_hash,
      status: current.status,
      access_mode: current.access_mode,
      forklift_lock_enabled: current.forklift_lock_enabled,
      updated_at: nowIso(),
    };
    store().devices.set(id, next);
    return { ...next };
  },

  /**
   * 登録解除済み端末だけを消す。
   * 本番の外部キーと同じ範囲だけ追随する（この端末の解除セッション削除、
   * 登録コードと監査ログの device_id は NULL 化。他端末・マスタは触らない）。
   */
  async deleteRevokedDevice(
    id: string
  ): Promise<"deleted" | "not_found" | "still_active"> {
    const current = store().devices.get(id);
    if (!current) return "not_found";
    if (current.status !== "revoked") return "still_active";
    store().devices.delete(id);
    for (const [sessionId, session] of store().sessions) {
      if (session.device_id === id) store().sessions.delete(sessionId);
    }
    for (const [codeId, code] of store().codes) {
      if (code.used_device_id === id) {
        store().codes.set(codeId, { ...code, used_device_id: null });
      }
    }
    for (const audit of store().audits) {
      if (audit.device_id === id) audit.device_id = null;
    }
    return "deleted";
  },

  async listDevices(): Promise<RegisteredDevice[]> {
    return [...store().devices.values()]
      .map((d) => ({ ...d }))
      .sort((a, b) => b.registered_at.localeCompare(a.registered_at));
  },

  async insertCode(
    input: Omit<RegistrationCode, "id" | "created_at" | "used_at" | "used_device_id" | "revoked_at">
  ): Promise<RegistrationCode> {
    const id = randomUUID();
    const row: RegistrationCode = {
      id,
      ...input,
      device_type: input.device_type ?? null,
      used_at: null,
      used_device_id: null,
      revoked_at: null,
      created_at: nowIso(),
    };
    store().codes.set(id, row);
    return { ...row };
  },

  async getCode(id: string): Promise<RegistrationCode | null> {
    const row = store().codes.get(id);
    return row ? { ...row } : null;
  },

  async findOpenCodeByHash(codeHash: string): Promise<RegistrationCode | null> {
    for (const c of store().codes.values()) {
      if (c.code_hash === codeHash && !c.used_at && !c.revoked_at) {
        return { ...c };
      }
    }
    return null;
  },

  async consumeCode(id: string, deviceId: string): Promise<RegistrationCode | null> {
    const current = store().codes.get(id);
    if (!current || current.used_at || current.revoked_at) return null;
    if (new Date(current.expires_at).getTime() < Date.now()) return null;
    const next = {
      ...current,
      used_at: nowIso(),
      used_device_id: deviceId,
    };
    store().codes.set(id, next);
    return { ...next };
  },

  async revokeCode(id: string): Promise<boolean> {
    const current = store().codes.get(id);
    if (!current || current.used_at || current.revoked_at) return false;
    store().codes.set(id, { ...current, revoked_at: nowIso() });
    return true;
  },

  async listOpenCodes(): Promise<RegistrationCode[]> {
    return [...store().codes.values()]
      .filter((c) => !c.used_at && !c.revoked_at)
      .map((c) => ({ ...c }));
  },

  async insertUnlockSession(
    input: Omit<UnlockSession, "id" | "created_at" | "last_seen_at" | "revoked_at">
  ): Promise<UnlockSession> {
    const id = randomUUID();
    const row: UnlockSession = {
      id,
      ...input,
      created_at: nowIso(),
      last_seen_at: nowIso(),
      revoked_at: null,
    };
    store().sessions.set(id, row);
    return { ...row };
  },

  async findUnlockByHash(hash: string): Promise<UnlockSession | null> {
    for (const s of store().sessions.values()) {
      if (s.session_token_hash === hash) return { ...s };
    }
    return null;
  },

  async updateUnlockSession(
    id: string,
    patch: Partial<UnlockSession>
  ): Promise<UnlockSession | null> {
    const current = store().sessions.get(id);
    if (!current) return null;
    const next = { ...current, ...patch, id };
    store().sessions.set(id, next);
    return { ...next };
  },

  async revokeUnlockSessionsForDevice(deviceId: string): Promise<number> {
    let n = 0;
    for (const [id, s] of store().sessions) {
      if (s.device_id === deviceId && !s.revoked_at) {
        store().sessions.set(id, { ...s, revoked_at: nowIso() });
        n += 1;
      }
    }
    return n;
  },

  async getRate(rateKey: string): Promise<RateLimitRow | null> {
    const row = store().rates.get(rateKey);
    return row ? { ...row } : null;
  },

  async upsertRate(row: RateLimitRow): Promise<void> {
    store().rates.set(row.rate_key, { ...row });
  },

  async addAudit(input: {
    event_type: string;
    actor_user_id?: string | null;
    device_id?: string | null;
    external_line_number?: string | null;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    store().audits.push({
      id: randomUUID(),
      event_type: input.event_type,
      actor_user_id: input.actor_user_id ?? null,
      device_id: input.device_id ?? null,
      external_line_number: input.external_line_number ?? null,
      detail: input.detail ?? {},
      created_at: nowIso(),
    });
  },

  /** テスト用リセット */
  resetAll() {
    store().devices.clear();
    store().codes.clear();
    store().sessions.clear();
    store().rates.clear();
    store().audits.length = 0;
  },
};
