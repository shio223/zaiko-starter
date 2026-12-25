export const OPERATION_SOURCES = ["device", "admin", "auto_sync", "system"] as const;
export type OperationSource = (typeof OPERATION_SOURCES)[number];

export const OPERATION_ACTIONS = [
  "create",
  "update",
  "delete",
  "import",
  "sync",
  "restore",
  "complete",
  "permission",
  "other",
] as const;
export type OperationAction = (typeof OPERATION_ACTIONS)[number];

export const OPERATION_FEATURES = [
  "inventory",
  "stock",
  "handheld",
  "inventory_count",
  "schedule_today",
  "schedule_month",
  "held_works",
  "service_records",
  "smartpass",
  "masters",
  "devices",
  "support_chat",
  "paper_scans",
  "announcements",
  "other",
] as const;
export type OperationFeature = (typeof OPERATION_FEATURES)[number];

export type OperationActor = {
  source: OperationSource;
  deviceId: string | null;
  deviceName: string;
  extensionNumber: string | null;
  operatorName: string | null;
  operatorIdentified: boolean;
  ownershipType: "personal" | "shared" | null;
  actorUserId: string | null;
};

export type OperationLogDetailInput = {
  targetId?: string | null;
  targetName?: string;
  action?: string;
  before?: unknown;
  after?: unknown;
};

export type OperationLogInput = {
  request?: Request;
  actor?: OperationActor;
  source?: OperationSource;
  feature: OperationFeature;
  action: OperationAction;
  targetId?: string | null;
  targetName?: string;
  before?: unknown;
  after?: unknown;
  correlationId?: string;
  idempotencyKey?: string | null;
  summary?: string;
  details?: OperationLogDetailInput[];
};

export type OperationLogRow = {
  id: string;
  occurred_at: string;
  device_id: string | null;
  device_name: string;
  extension_number: string | null;
  operator_name: string | null;
  operator_identified: boolean;
  ownership_type: string | null;
  source: OperationSource;
  feature: string;
  action: string;
  target_id: string | null;
  target_name: string;
  before_data: unknown;
  after_data: unknown;
  correlation_id: string;
  summary: string;
  detail_count: number;
};

export type OperationLogDetailRow = {
  id: string;
  operation_log_id: string;
  line_no: number;
  target_id: string | null;
  target_name: string;
  action: string;
  before_data: unknown;
  after_data: unknown;
};
