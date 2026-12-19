import { requireAppApiUser } from "@/lib/auth/api-auth";
import { requireAdmin } from "@/lib/device-auth/api-guard";

/** CSV取り込みは、端末認証済みのBFFかつ管理者だけ許可する。 */
export async function requireSmartpassImportAdmin(request: Request) {
  const device = await requireAppApiUser(request);
  if (!device.ok) return device;
  const admin = await requireAdmin(request);
  if (!admin.ok) return admin;
  return { ok: true as const };
}
