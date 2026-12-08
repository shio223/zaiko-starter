import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getDeviceAuthPepper } from "@/lib/device-auth/config";

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** 登録コード: 誤読しやすい文字を除いた英数字（十分なエントロピー） */
export function generateRegistrationCode(length = 10): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const buf = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += alphabet[buf[i]! % alphabet.length];
  }
  return out;
}

export function hashSecret(value: string): string {
  return createHash("sha256")
    .update(`${getDeviceAuthPepper()}:${value}`)
    .digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, "hex");
    const bb = Buffer.from(b, "hex");
    if (ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/** 平文秘密の比較（長さを揃えてから timingSafeEqual） */
export function safeEqualSecret(a: string, b: string): boolean {
  return safeEqualHex(hashSecret(a), hashSecret(b));
}

export function normalizeExternalLine(value: string): string {
  // 全角数字→半角、前後空白除去。桁数制限は設けない（要件）
  return value
    .normalize("NFKC")
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .trim();
}
