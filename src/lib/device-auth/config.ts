/**
 * 端末認証・ロック解除のサーバー専用設定
 * NEXT_PUBLIC_ は一切使わない（秘密情報をブラウザへ出さない）
 */

function requiredSecret(name: string, minLen: number): string {
  const value = process.env[name];
  if (!value || value.length < minLen) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}

export function isDeviceAuthConfigured(): boolean {
  try {
    requiredSecret("DEVICE_AUTH_PEPPER", 32);
    requiredSecret("FORKLIFT_TARGET_X", 1);
    requiredSecret("FORKLIFT_TARGET_Y", 1);
    requiredSecret("FORKLIFT_TARGET_RX", 1);
    requiredSecret("FORKLIFT_TARGET_RY", 1);
    return true;
  } catch {
    return false;
  }
}

export function getDeviceAuthPepper(): string {
  return requiredSecret("DEVICE_AUTH_PEPPER", 32);
}

/** 開発専用のメモリ店舗。本番ビルドでは絶対に有効にならない */
export function isDeviceAuthDevStoreEnabled(): boolean {
  return (
    process.env.NODE_ENV === "development" &&
    process.env.DEVICE_AUTH_DEV_STORE === "1"
  );
}

/**
 * 正式切替後: 旧業務ログイン（is_app_user）によるロック／API 迂回を無効化する。
 * パスワード解除（登録済み端末での代替認証）自体は別経路で維持する。
 * 本番の既存ログインを今すぐ止めないため、既定は false。
 */
export function isLegacyLoginBypassDisabled(): boolean {
  return process.env.DEVICE_AUTH_DISABLE_LEGACY_BYPASS === "1";
}

export function getRegistrationCodeTtlMinutes(): number {
  const raw = Number(process.env.DEVICE_REGISTRATION_CODE_TTL_MINUTES ?? "5");
  return Number.isFinite(raw) && raw > 0 ? raw : 5;
}

/**
 * 全員共通の登録用認証コード（サーバー専用）。
 * フロント／Git に平文を書かない。未設定なら登録不可。
 */
export function getSharedRegistrationCode(): string {
  const value = (process.env.DEVICE_REGISTRATION_SHARED_CODE ?? "").trim();
  if (!value) {
    throw new Error("DEVICE_REGISTRATION_SHARED_CODE is not configured");
  }
  return value;
}

export function isSharedRegistrationCodeConfigured(): boolean {
  return Boolean((process.env.DEVICE_REGISTRATION_SHARED_CODE ?? "").trim());
}

export function getDeviceRegistrationDays(): number {
  const raw = Number(process.env.DEVICE_REGISTRATION_DAYS ?? "90");
  return Number.isFinite(raw) && raw > 0 ? raw : 90;
}

/** 解除セッション: 無操作で切れるまでの分（推奨 120） */
export function getUnlockIdleMinutes(): number {
  const raw = Number(process.env.UNLOCK_IDLE_MINUTES ?? "120");
  return Number.isFinite(raw) && raw > 0 ? raw : 120;
}

/** 解除セッション: 絶対上限の時間（推奨 12） */
export function getUnlockAbsoluteHours(): number {
  const raw = Number(process.env.UNLOCK_ABSOLUTE_HOURS ?? "12");
  return Number.isFinite(raw) && raw > 0 ? raw : 12;
}

/**
 * 旧仕様の参照用（管理画面の表示など）。
 * イラスト解除のパスワード切替は廃止済みのため、解除ゲートには使わない。
 */
export function getUnlockMaxAttempts(): number {
  const raw = Number(process.env.UNLOCK_MAX_ATTEMPTS ?? "5");
  return Number.isFinite(raw) && raw > 0 ? raw : 5;
}

/**
 * イラスト解除 API の過剰連続リクエスト抑止（15分窓）。
 * 通常の手操作（数十回の再挑戦）では届かない値にする。
 */
export function getUnlockApiRateMaxAttempts(): number {
  const raw = Number(process.env.UNLOCK_API_RATE_MAX_ATTEMPTS ?? "120");
  return Number.isFinite(raw) && raw > 0 ? raw : 120;
}

/** 上記上限到達時の短時間ロック（分）。パスワード画面への切替はしない */
export function getUnlockApiRateLockMinutes(): number {
  const raw = Number(process.env.UNLOCK_API_RATE_LOCK_MINUTES ?? "1");
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** ID・パスワード解除の試行上限（端末単位） */
export function getPasswordUnlockMaxAttempts(): number {
  const raw = Number(process.env.PASSWORD_UNLOCK_MAX_ATTEMPTS ?? "8");
  return Number.isFinite(raw) && raw > 0 ? raw : 8;
}

/** ID・パスワード解除の一時ロック（分） */
export function getPasswordUnlockLockMinutes(): number {
  const raw = Number(process.env.PASSWORD_UNLOCK_LOCK_MINUTES ?? "15");
  return Number.isFinite(raw) && raw > 0 ? raw : 15;
}

export function getRegistrationMaxAttempts(): number {
  const raw = Number(process.env.DEVICE_REGISTRATION_MAX_ATTEMPTS ?? "8");
  return Number.isFinite(raw) && raw > 0 ? raw : 8;
}

export function getRegistrationLockMinutes(): number {
  const raw = Number(process.env.DEVICE_REGISTRATION_LOCK_MINUTES ?? "15");
  return Number.isFinite(raw) && raw > 0 ? raw : 15;
}

/** スライディング更新: 前回更新から何日以上でトークン更新するか */
export function getDeviceTokenRotateDays(): number {
  const raw = Number(process.env.DEVICE_TOKEN_ROTATE_DAYS ?? "7");
  return Number.isFinite(raw) && raw > 0 ? raw : 7;
}

export type ForkliftTarget = {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  vehicle: "forklift";
};

export function getForkliftTarget(): ForkliftTarget {
  const cx = Number(process.env.FORKLIFT_TARGET_X);
  const cy = Number(process.env.FORKLIFT_TARGET_Y);
  const rx = Number(process.env.FORKLIFT_TARGET_RX);
  const ry = Number(process.env.FORKLIFT_TARGET_RY);
  if (![cx, cy, rx, ry].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
    throw new Error("FORKLIFT_TARGET_* is not configured");
  }
  if (rx <= 0 || ry <= 0) {
    throw new Error("FORKLIFT_TARGET_R* must be > 0");
  }
  return { cx, cy, rx, ry, vehicle: "forklift" };
}

export const DEVICE_COOKIE_NAME = "zaiko_device";
export const UNLOCK_COOKIE_NAME = "zaiko_unlock";
export const UNLOCK_HEADER_NAME = "x-unlock-token";
