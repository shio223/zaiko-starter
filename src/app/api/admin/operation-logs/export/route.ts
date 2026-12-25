import { requireAdmin } from "@/lib/device-auth/api-guard";
import { bffDbError, bffJson } from "@/lib/bff/guard";
import { createSupabaseAdmin, isSupabaseAdminConfigured } from "@/lib/supabase/server-admin";
import { actionLabel, featureLabel, fieldLabel, sourceLabel } from "@/lib/operation-log/labels";
import { listOperationLogsForExport, OPERATION_LOG_EXPORT_LIMIT } from "@/lib/operation-log/query";

function xmlCell(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatJst(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

function flatten(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  return Object.entries(value as Record<string, unknown>)
    .map(([key, item]) => `${fieldLabel(key)}: ${item == null ? "" : String(item)}`)
    .join(" / ");
}

export async function GET(request: Request) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return bffJson({ error: "サーバー設定が完了していません。" }, 503);
  }

  const url = new URL(request.url);
  try {
    const exported = await listOperationLogsForExport(createSupabaseAdmin(), {
      from: url.searchParams.get("from"),
      to: url.searchParams.get("to"),
      deviceName: url.searchParams.get("deviceName"),
      operatorName: url.searchParams.get("operatorName"),
      feature: url.searchParams.get("feature"),
      action: url.searchParams.get("action"),
      keyword: url.searchParams.get("keyword"),
    });
    if (exported.truncated) {
      return bffJson(
        {
          error: `操作履歴が${exported.total}件あります。Excel出力は${OPERATION_LOG_EXPORT_LIMIT.toLocaleString("ja-JP")}件までです。期間を指定してから出力してください。`,
          total: exported.total,
          limit: OPERATION_LOG_EXPORT_LIMIT,
        },
        400
      );
    }
    const rows = exported.rows;

    const header = [
      "操作日時",
      "端末名",
      "内線番号",
      "操作者名",
      "操作元",
      "対象機能",
      "操作種別",
      "対象データID",
      "対象データの名称",
      "概要",
      "変更前",
      "変更後",
      "関連操作ID",
    ];
    const body = rows
      .map((row) => {
        const cells = [
          formatJst(row.occurred_at),
          row.device_name,
          row.extension_number ?? "",
          row.operator_identified ? row.operator_name ?? "" : "（共用端末のため操作者は断定しない）",
          sourceLabel(row.source),
          featureLabel(row.feature),
          actionLabel(row.action),
          row.target_id ?? "",
          row.target_name,
          row.summary,
          flatten(row.before_data),
          flatten(row.after_data),
          row.correlation_id,
        ];
        return `<Row>${cells
          .map((cell) => `<Cell><Data ss:Type="String">${xmlCell(cell)}</Data></Cell>`)
          .join("")}</Row>`;
      })
      .join("");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Worksheet ss:Name="操作履歴"><Table>
<Row>${header
      .map((cell) => `<Cell><Data ss:Type="String">${xmlCell(cell)}</Data></Cell>`)
      .join("")}</Row>
${body}
</Table></Worksheet></Workbook>`;

    return new Response(xml, {
      headers: {
        "Content-Type": "application/vnd.ms-excel; charset=utf-8",
        "Content-Disposition": 'attachment; filename="operation-logs.xls"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return bffDbError({
      message: error instanceof Error ? error.message : "操作履歴を出力できませんでした。",
    });
  }
}
