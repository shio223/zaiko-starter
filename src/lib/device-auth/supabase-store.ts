import { createSupabaseAdmin } from "@/lib/supabase/server-admin";
import type {
  RateLimitRow,
  RegisteredDevice,
  RegistrationCode,
  UnlockSession,
} from "@/lib/device-auth/types";

function admin() {
  return createSupabaseAdmin();
}

export const supabaseDeviceStore = {
  async findDeviceByTokenHash(tokenHash: string): Promise<RegisteredDevice | null> {
    const { data, error } = await admin()
      .from("registered_devices")
      .select("*")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegisteredDevice | null) ?? null;
  },

  async getDevice(id: string): Promise<RegisteredDevice | null> {
    const { data, error } = await admin()
      .from("registered_devices")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegisteredDevice | null) ?? null;
  },

  async listDevices(): Promise<RegisteredDevice[]> {
    const { data, error } = await admin()
      .from("registered_devices")
      .select("*")
      .order("registered_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as RegisteredDevice[];
  },

  async insertDevice(
    input: Omit<
      RegisteredDevice,
      | "id"
      | "registered_at"
      | "updated_at"
      | "revoked_at"
      | "revoked_by"
      | "revoked_reason"
      | "last_used_at"
      | "failed_unlock_attempts"
      | "locked_until"
      | "status"
    > & {
      status?: RegisteredDevice["status"];
      failed_unlock_attempts?: number;
      locked_until?: string | null;
    }
  ): Promise<RegisteredDevice> {
    const { data, error } = await admin()
      .from("registered_devices")
      .insert({
        token_hash: input.token_hash,
        ownership_type: input.ownership_type,
        external_line_number: input.external_line_number,
        registered_display_name: input.registered_display_name ?? "",
        device_type: input.device_type,
        device_label: input.device_label,
        registered_by: input.registered_by,
        expires_at: input.expires_at,
        status: input.status ?? "active",
        failed_unlock_attempts: input.failed_unlock_attempts ?? 0,
        locked_until: input.locked_until ?? null,
      })
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return data as RegisteredDevice;
  },

  async updateDevice(
    id: string,
    patch: Partial<RegisteredDevice>
  ): Promise<RegisteredDevice | null> {
    const { data, error } = await admin()
      .from("registered_devices")
      .update(patch)
      .eq("id", id)
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegisteredDevice | null) ?? null;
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
    const { data, error } = await admin()
      .from("registered_devices")
      .update({
        ownership_type: patch.ownership_type,
        external_line_number: patch.external_line_number,
        registered_display_name: patch.registered_display_name,
        device_label: patch.device_label,
      })
      .eq("id", id)
      .eq("status", "active")
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegisteredDevice | null) ?? null;
  },

  /**
   * 登録解除済みの1台だけを削除する。
   * status=revoked を条件にするため、有効端末は0件削除になる。
   * 外部キーは DB 側（セッションは当該端末のみ CASCADE、監査・お知らせ・登録コードは SET NULL）。
   */
  async deleteRevokedDevice(
    id: string
  ): Promise<"deleted" | "not_found" | "still_active"> {
    const { data, error } = await admin()
      .from("registered_devices")
      .delete()
      .eq("id", id)
      .eq("status", "revoked")
      .select("id");
    if (error) throw new Error(error.message);
    if (data && data.length > 0) return "deleted";
    const existing = await this.getDevice(id);
    if (!existing) return "not_found";
    return "still_active";
  },

  async insertCode(
    input: Omit<
      RegistrationCode,
      "id" | "created_at" | "used_at" | "used_device_id" | "revoked_at"
    >
  ): Promise<RegistrationCode> {
    const { data, error } = await admin()
      .from("device_registration_codes")
      .insert(input)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return data as RegistrationCode;
  },

  async getCode(id: string): Promise<RegistrationCode | null> {
    const { data, error } = await admin()
      .from("device_registration_codes")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegistrationCode | null) ?? null;
  },

  async findOpenCodeByHash(codeHash: string): Promise<RegistrationCode | null> {
    const { data, error } = await admin()
      .from("device_registration_codes")
      .select("*")
      .eq("code_hash", codeHash)
      .is("used_at", null)
      .is("revoked_at", null)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegistrationCode | null) ?? null;
  },

  async consumeCode(id: string, deviceId: string): Promise<RegistrationCode | null> {
    const now = new Date().toISOString();
    const { data, error } = await admin()
      .from("device_registration_codes")
      .update({ used_at: now, used_device_id: deviceId })
      .eq("id", id)
      .is("used_at", null)
      .is("revoked_at", null)
      .gt("expires_at", now)
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RegistrationCode | null) ?? null;
  },

  async revokeCode(id: string): Promise<boolean> {
    const now = new Date().toISOString();
    const { data, error } = await admin()
      .from("device_registration_codes")
      .update({ revoked_at: now })
      .eq("id", id)
      .is("used_at", null)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw new Error(error.message);
    return Boolean(data);
  },

  async listOpenCodes(): Promise<RegistrationCode[]> {
    const { data, error } = await admin()
      .from("device_registration_codes")
      .select("*")
      .is("used_at", null)
      .is("revoked_at", null)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as RegistrationCode[];
  },

  async insertUnlockSession(
    input: Omit<UnlockSession, "id" | "created_at" | "last_seen_at" | "revoked_at">
  ): Promise<UnlockSession> {
    const { data, error } = await admin()
      .from("device_unlock_sessions")
      .insert(input)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return data as UnlockSession;
  },

  async findUnlockByHash(hash: string): Promise<UnlockSession | null> {
    const { data, error } = await admin()
      .from("device_unlock_sessions")
      .select("*")
      .eq("session_token_hash", hash)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as UnlockSession | null) ?? null;
  },

  async updateUnlockSession(
    id: string,
    patch: Partial<UnlockSession>
  ): Promise<UnlockSession | null> {
    const { data, error } = await admin()
      .from("device_unlock_sessions")
      .update(patch)
      .eq("id", id)
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as UnlockSession | null) ?? null;
  },

  async revokeUnlockSessionsForDevice(deviceId: string): Promise<number> {
    const now = new Date().toISOString();
    const { data, error } = await admin()
      .from("device_unlock_sessions")
      .update({ revoked_at: now })
      .eq("device_id", deviceId)
      .is("revoked_at", null)
      .select("id");
    if (error) throw new Error(error.message);
    return data?.length ?? 0;
  },

  async getRate(rateKey: string): Promise<RateLimitRow | null> {
    const { data, error } = await admin()
      .from("auth_rate_limits")
      .select("*")
      .eq("rate_key", rateKey)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as RateLimitRow | null) ?? null;
  },

  async upsertRate(row: RateLimitRow): Promise<void> {
    const { error } = await admin().from("auth_rate_limits").upsert(row, {
      onConflict: "rate_key",
    });
    if (error) throw new Error(error.message);
  },

  async addAudit(input: {
    event_type: string;
    actor_user_id?: string | null;
    device_id?: string | null;
    external_line_number?: string | null;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    const { error } = await admin().from("device_audit_logs").insert({
      event_type: input.event_type,
      actor_user_id: input.actor_user_id ?? null,
      device_id: input.device_id ?? null,
      external_line_number: input.external_line_number ?? null,
      detail: input.detail ?? {},
    });
    if (error) throw new Error(error.message);
  },
};
