/**
 * 登録情報と管理者判定だけで、SmartPassの手入力とCSV読み込みを許可する。
 * SE権限は見ない。管理者でも自動ではSEにならず、SEでも管理者にはならない。
 */
export function smartpassManualEditAllowed(input: {
  status: string | null;
  accessMode: string | null;
  ownershipType: string | null;
  admin: boolean;
  seOperator?: boolean;
}): boolean {
  void input.seOperator;
  if (input.status !== "active") return false;
  if (input.accessMode === "schedule_display") return false;
  if (input.ownershipType === "shared") return true;
  return input.admin && input.ownershipType === "personal";
}

/** SEチャットの対応可否と対応状況。管理者セッションでは代用しない。 */
export function supportChatOperatorAllowed(input: {
  operator: boolean;
  status: string | null;
  accessMode: string | null;
  admin: boolean;
}): boolean {
  void input.admin;
  if (!input.operator) return false;
  if (input.status !== "active") return false;
  if (input.accessMode === "schedule_display") return false;
  return true;
}
