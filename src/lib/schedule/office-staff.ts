/**
 * 事務所勤務（案件担当ハンコ候補と重なる）社員。
 * 現場作業担当者の選択肢・未配置一覧からは除外する。
 * 社員マスタ・休み希望・案件担当者ハンコ・事務所札への配置は維持する。
 */
export const OFFICE_STAFF_MEMBER_NAMES = ["衣笠", "蔵元", "深澤", "塩田"] as const;

export type OfficeStaffMemberName = (typeof OFFICE_STAFF_MEMBER_NAMES)[number];

export function isOfficeStaffMemberName(name: string | null | undefined): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  return (OFFICE_STAFF_MEMBER_NAMES as readonly string[]).includes(trimmed);
}
