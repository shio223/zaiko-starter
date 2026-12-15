export type AnnouncementStatus = "active" | "stopped";
export type AnnouncementTargetMode = "all" | "persons" | "devices" | "mixed";
/** スナップショット行は person / device のみ（all は展開後に保存） */
export type AnnouncementTargetType = "person" | "device";

export type AnnouncementRow = {
  id: string;
  title: string;
  body: string;
  target_mode: AnnouncementTargetMode;
  /** 作成時固定の宛先数 */
  recipient_count: number;
  expires_at: string | null;
  status: AnnouncementStatus;
  stopped_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type AnnouncementTargetRow = {
  id: string;
  announcement_id: string;
  target_type: AnnouncementTargetType;
  person_key: string | null;
  device_id: string | null;
  device_id_snapshot: string | null;
  label_snapshot: string;
  created_at: string;
};

export type AnnouncementAckRow = {
  id: string;
  announcement_id: string;
  person_key: string | null;
  device_id: string | null;
  device_id_snapshot: string | null;
  acked_by_device_id: string | null;
  acked_by_device_id_snapshot: string | null;
  display_name: string;
  acked_at: string;
};

export type CreateAnnouncementInput = {
  title: string;
  body: string;
  expiresAt?: string | null;
  /** 全員配信（作成時点の有効社員・共用端末をスナップショット） */
  targetAll?: boolean;
  personKeys?: string[];
  deviceIds?: string[];
  createdBy: string | null;
};

export type RecipientUnit = {
  kind: "person" | "device";
  key: string;
  label: string;
};
