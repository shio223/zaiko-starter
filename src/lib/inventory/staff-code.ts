/** 担当者コードは文字のまま扱う。先頭の 0 は残す。数値へは変換しない。 */

const MAX_STAFF_CODE_LENGTH = 40;
const MAX_STAFF_NAME_LENGTH = 100;

export function normalizeStaffCode(raw: string): string {
  return raw.trim();
}

export function normalizeStaffName(raw: string): string {
  return raw.trim();
}

export function validateStaffCode(raw: string): string | null {
  const code = normalizeStaffCode(raw);
  if (!code) return "担当者コードを入力してください。";
  if (code.length > MAX_STAFF_CODE_LENGTH) {
    return `担当者コードは${MAX_STAFF_CODE_LENGTH}文字以内で入力してください。`;
  }
  if (/[\u0000-\u001f]/.test(code)) return "担当者コードに使えない文字があります。";
  return null;
}

export function validateStaffName(raw: string): string | null {
  const name = normalizeStaffName(raw);
  if (!name) return "担当者名を入力してください。";
  if (name.length > MAX_STAFF_NAME_LENGTH) {
    return `担当者名は${MAX_STAFF_NAME_LENGTH}文字以内で入力してください。`;
  }
  return null;
}

/** 01 と 1、0007 と 7 は別コードとして扱う */
export function isSameStaffCode(left: string, right: string): boolean {
  return normalizeStaffCode(left) === normalizeStaffCode(right);
}
