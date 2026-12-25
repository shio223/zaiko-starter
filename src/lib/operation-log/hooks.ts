import { recordOperation } from "@/lib/operation-log/record";
import type { OperationLogInput } from "@/lib/operation-log/types";

export async function auditWrite(
  request: Request,
  input: Omit<OperationLogInput, "request">
): Promise<void> {
  await recordOperation({ ...input, request });
}
