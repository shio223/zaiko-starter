export type OwnershipType = "personal" | "shared";
export type DeviceType = "smartphone" | "tablet" | "pc" | "other";
export type DeviceStatus = "active" | "revoked";

export type RegisteredDevice = {
  id: string;
  token_hash: string;
  ownership_type: OwnershipType;
  external_line_number: string | null;
  device_type: DeviceType;
  device_label: string;
  status: DeviceStatus;
  failed_unlock_attempts: number;
  locked_until: string | null;
  registered_at: string;
  registered_by: string | null;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
  revoked_reason: string;
  updated_at: string;
};

export type RegistrationCode = {
  id: string;
  code_hash: string;
  code_hint: string;
  ownership_type: OwnershipType;
  external_line_number: string | null;
  device_label: string;
  /** 発行時の希望端末種別（任意）。QR プリフィル用 */
  device_type: DeviceType | null;
  expires_at: string;
  used_at: string | null;
  used_device_id: string | null;
  revoked_at: string | null;
  created_by: string;
  created_at: string;
};

export type UnlockSession = {
  id: string;
  device_id: string;
  session_token_hash: string;
  created_at: string;
  last_seen_at: string;
  idle_expires_at: string;
  absolute_expires_at: string;
  revoked_at: string | null;
};

export type RateLimitRow = {
  rate_key: string;
  attempt_count: number;
  window_started_at: string;
  locked_until: string | null;
};
