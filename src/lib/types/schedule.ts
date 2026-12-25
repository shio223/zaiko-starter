/**
 * スケジュール管理（今日の配置 / 月間予定）の型定義
 * DB: supabase/migrations/016_create_schedules.sql
 */

/** visit=お客様先 / office=事務所 / off=休み / exam=検定 / training=研修 / other=その他（自由入力・027） */
export type ScheduleEntryType = "visit" | "office" | "off" | "exam" | "training" | "other";

/** manual=手動登録 / maintenance=保守管理システム由来（将来） */
export type ScheduleSourceType = "manual" | "maintenance";

export type ScheduleMember = {
  id: string;
  name: string;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

/**
 * 訪問1件あたりの機器スロット（1台目〜N台目）。
 * DB: schedule_equipment_units（039）。未適用時は従来列から組み立てる。
 */
export type ScheduleEquipmentUnit = {
  /** 1始まり */
  unit_index: number;
  equipment_name: string;
  /** 機械番号。任意。既存の equipment_name は機械型式として維持する */
  machine_number?: string;
  /** 設備名。任意。機械型式・機械番号とは別項目 */
  facility_name?: string;
  inspection_type: string;
  /** 空配列＝予定共通の member_ids を使う */
  member_ids: string[];
  /** 予定内の機械を永続識別する。新規行は保存時に採番する */
  machine_key?: string;
  /** 機器単位の予定変更。予定単位の既存フラグとは別に持つ */
  schedule_changed?: boolean;
  /** 機器単位の予定変更理由 */
  schedule_changed_reason?: string;
};

export type Schedule = {
  id: string;
  /** YYYY-MM-DD */
  schedule_date: string;
  entry_type: ScheduleEntryType;
  /** 依頼者 */
  customer_name: string;
  /** 出頭先（現場・実際に訪問する場所） */
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  /** 2台目の機器名。空＝1台のみ（既存・034 適用前も空）。互換列 */
  equipment_name_2: string;
  /** 2台目の作業内容（互換列） */
  inspection_type_2: string;
  /** 2台目専用の担当者。空配列＝共通の member_ids を使う（互換列） */
  equipment2_member_ids: string[];
  /**
   * 機器スロット一覧（039）。未適用・未取得時は空配列で、表示時は従来列から導出する。
   */
  equipment_units: ScheduleEquipmentUnit[];
  /** HH:MM（未入力は null） */
  start_time: string | null;
  end_time: string | null;
  notes: string;
  /** 赤文字メモ（「3日目/3日」など）。022 適用前は常に空（備考の先頭に入っている） */
  red_note: string;
  source_type: ScheduleSourceType;
  source_id: string | null;
  /** 帰社日時（null = 未帰社）。お客様先の予定だけ。保存は set_schedule_returned で行う */
  returned_at: string | null;
  /** その日が工場作業か。時刻は無い。帰社とは同時に成立しない。041 未適用時は false */
  is_factory_work: boolean;
  /** 仮予定。030 適用前は false */
  is_tentative: boolean;
  /** 残スタンプ。仮とは独立。044 適用前は false */
  is_remaining: boolean;
  /** 売上完。連続日程は工事全体で共有。044 適用前は false。請求処理はしない */
  sales_completed: boolean;
  /** 売上なし。売上完とは同時に立たない。055 適用前は false */
  sales_none: boolean;
  /** 予定どおりに進まなかった印。059 適用前は false。日付は変えない */
  schedule_changed?: boolean;
  /** 予定変更の理由。061 適用前は空。サービス実績は自動では変えない */
  schedule_changed_reason?: string;
  /** お客様先予定の種別。customer / delivery / patrol。061 適用前は customer */
  visit_kind?: "customer" | "delivery" | "patrol";
  /** 過去実績の表示専用チケット。予定としては保存しない */
  display_only?: boolean;
  /** 表示専用チケットの作業者名。社員マスタの担当者IDが無いときに使う */
  display_workers?: string;
  /** 過去実績チケットに含まれるサービス実績ID。検索結果から詳細を開くときに使う */
  source_record_ids?: string[];
  /** 保留工事の希望月。カレンダー予定では使わない */
  preferred_month?: number | null;
  /** 保留工事の部品待ち。カレンダー予定では使わない */
  parts_waiting?: boolean;
  /** 複数日予定のまとまり。1日予定と 030 適用前は null */
  series_id: string | null;
  series_start: string | null;
  series_end: string | null;
  /** 期間内の何日目か（初日 = 1） */
  series_index: number | null;
  series_length: number | null;
  /** 案件担当者。未設定と既存予定は null。現場の作業担当者とは別 */
  case_owner: string | null;
  created_at: string;
  updated_at: string;
  member_ids: string[];
};

/**
 * 突発対応（今日の配置で、予定の先から別のお客様先へ向かう）
 * DB: supabase/migrations/023_create_schedule_emergencies.sql
 * 元の予定（schedule_id）は変更せず、突発対応だけを別に持つ。
 */
/** 突発の由来（036）。対応ステータスではない */
export type ScheduleEmergencyOrigin = "from_schedule" | "standalone" | "unknown";

/** 突発の対応ステータス（036）。origin とは独立 */
export type ScheduleEmergencyStatus = "not_started" | "in_progress" | "returned";

export type ScheduleEmergency = {
  id: string;
  /** 元の予定 */
  schedule_id: string;
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  notes: string;
  /** 突発対応先から帰社した日時（null = 未帰社） */
  returned_at: string | null;
  /** 036 未適用時は undefined */
  origin?: ScheduleEmergencyOrigin;
  /** 実開始時刻。不明・未開始は null。036 未適用時は undefined */
  started_at?: string | null;
  /** 受付日時。編集・繰り越しで変わらない。036 未適用時は created_at を代用 */
  received_at?: string | null;
  /** 未対応 / 対応中 / 帰社済。036 未適用時は undefined（returned_at から導出） */
  status?: ScheduleEmergencyStatus;
  created_at: string;
  updated_at: string;
  member_ids: string[];
};

/** 突発対応の編集内容 */
export type ScheduleEmergencyInput = {
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  notes: string;
  member_ids: string[];
  /** standalone の案件担当者。省略時は土台の case_owner を変更しない */
  case_owner?: string | null;
  /**
   * 受付日時（ISO）。指定時のみ DB の received_at を更新／作成時に採用。
   * 省略時は受付日時を変えない（create 時はサーバー NOW()）。
   */
  received_at?: string;
  /** create_standalone 用。省略時は received_at の JST 暦日 */
  schedule_date?: string;
};

/** 画面から保存する内容（source_type / source_id は画面から変更しない） */
export type ScheduleInput = {
  schedule_date: string;
  entry_type: ScheduleEntryType;
  customer_name: string;
  site_name: string;
  equipment_name: string;
  inspection_type: string;
  /** 2台目。省略時は更新しない。空文字で1台に戻す（互換） */
  equipment_name_2?: string;
  inspection_type_2?: string;
  equipment2_member_ids?: string[];
  /**
   * N台機器。指定時は子テーブルへ全置換し、1〜2台目は互換列にも写す。
   * 未指定時は従来どおり equipment_name_2 系だけを見る。
   */
  equipment_units?: ScheduleEquipmentUnit[];
  start_time: string | null;
  end_time: string | null;
  notes: string;
  /** 赤文字メモ。省略時は更新しない（022 適用前は備考の先頭に入れて保存する） */
  red_note?: string;
  member_ids: string[];
  is_tentative?: boolean;
  is_remaining?: boolean;
  series_start?: string | null;
  series_end?: string | null;
  /** お客様先予定の種別。省略時はお客様先 */
  visit_kind?: "customer" | "delivery" | "patrol";
  /** 案件担当者。未設定は null */
  case_owner?: string | null;
  /**
   * 複数日予定で、休日を手動で作業日に含める日付。
   * 営業日設定の変更では登録済み予定を直さない。新規・更新の保存時だけ使う。
   */
  include_holiday_dates?: string[];
};

export const SCHEDULE_ENTRY_TYPE_LABELS: Record<ScheduleEntryType, string> = {
  visit: "お客様先",
  office: "事務所",
  off: "休み",
  exam: "検定",
  training: "研修",
  other: "その他",
};

/** 今日の配置で、事務所・休みのように「社員だけを割り当てる」札の種類（現場訪問以外） */
export const PLACE_ONLY_ENTRY_TYPES: readonly ScheduleEntryType[] = [
  "office",
  "off",
  "exam",
  "training",
  "other",
];

/**
 * 休み希望（日付 × 社員）。予定（schedules）とは独立。
 * DB: supabase/migrations/024_schedule_day_info.sql
 */
export type DayOffRequest = {
  id: string;
  /** YYYY-MM-DD */
  request_date: string;
  member_id: string;
  created_at: string;
  /** 登録した利用者（将来の権限・履歴用） */
  created_by: string | null;
  /** all_day=終日 / am=AM / pm=PM。未設定と既存データは終日 */
  period?: "all_day" | "am" | "pm" | null;
};

/** 日付ごとの共通備考（車検・使用不可のトラック・社内行事など）。個別の予定の備考とは別 */
export type ScheduleDayNote = {
  /** YYYY-MM-DD */
  note_date: string;
  note: string;
  updated_at: string;
};

/** 点検区分のよく使う候補（自由入力も可） */
export const INSPECTION_TYPE_PRESETS = ["1年点検", "2年点検", "3年点検", "納品", "巡回"] as const;

type ScheduleNameFields = Pick<Schedule, "entry_type" | "customer_name" | "site_name"> & {
  visit_kind?: Schedule["visit_kind"];
};

/**
 * 予定の見出し。
 * お客様先は出頭先（空なら依頼者）。その他は項目名（customer_name）。
 * それ以外は区分ラベル（事務所・休み・検定・研修）。
 */
export function scheduleTitle(schedule: ScheduleNameFields): string {
  if (schedule.entry_type === "visit") {
    const name = schedule.site_name.trim() || schedule.customer_name.trim();
    if (schedule.visit_kind === "delivery") return name ? `納品：${name}` : "納品";
    if (schedule.visit_kind === "patrol") return name ? `巡回：${name}` : "巡回";
    return name;
  }
  if (schedule.entry_type === "other") {
    return schedule.customer_name.trim() || SCHEDULE_ENTRY_TYPE_LABELS.other;
  }
  return SCHEDULE_ENTRY_TYPE_LABELS[schedule.entry_type];
}

/**
 * 見出しの下に「依頼者：○○」として添える依頼者名。
 * 出頭先が見出しになっているときだけ返す（依頼者が見出しのときは二重に出さない）。
 */
export function scheduleRequesterNote(schedule: ScheduleNameFields): string {
  if (schedule.entry_type !== "visit") {
    return "";
  }
  const site = schedule.site_name.trim();
  const customer = schedule.customer_name.trim();
  return site && customer && site !== customer ? customer : "";
}
