import type { ReactNode } from "react";

export type ProcessStatusTone = "info" | "progress" | "success" | "error";

type ProcessStatusBannerProps = {
  tone?: ProcessStatusTone;
  children: ReactNode;
  className?: string;
  /** 画面読み上げ用。省略時は children をそのまま使う */
  role?: "status" | "alert";
};

const TONE_CLASS: Record<ProcessStatusTone, string> = {
  info: "process-status process-status-info",
  progress: "process-status process-status-progress",
  success: "process-status process-status-success",
  error: "process-status process-status-error",
};

/** 青系で統一した処理状況バナー（読み込み・取込・反映・エラー） */
export function ProcessStatusBanner({
  tone = "info",
  children,
  className = "",
  role,
}: ProcessStatusBannerProps) {
  const resolvedRole = role ?? (tone === "error" ? "alert" : "status");
  return (
    <p className={`${TONE_CLASS[tone]} ${className}`.trim()} role={resolvedRole}>
      {children}
    </p>
  );
}

export const PROCESS_STATUS_MESSAGES = {
  loading: "読み込み中です。お待ちください。",
  importing: "データを取り込んでいます。しばらくお待ちください。",
  importDone: "データの取り込みが完了しました。",
  stockApplied: "在庫への反映が完了しました。",
} as const;
