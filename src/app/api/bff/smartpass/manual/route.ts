import { NextResponse } from "next/server";
import { requireSmartpassManualEditor } from "@/lib/smartpass/manual-auth";
import {
  readSmartpassManualEdit,
  SMARTPASS_MANUAL_CONFLICT,
} from "@/lib/smartpass/manual-edit";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";
import { auditWrite } from "@/lib/operation-log/hooks";
import { snapshotRow } from "@/lib/operation-log/record";

const NOT_READY = {
  error:
    "SmartPassの手入力用テーブルがまだありません。在庫の品番・数量・金額は変更していません。",
  code: "smartpass_manual_not_ready",
};

/** 画面の編集可否。端末区分はサーバーの登録情報で判定する。 */
export async function GET(request: Request) {
  const auth = await requireSmartpassManualEditor(request);
  if (!auth.ok) {
    return NextResponse.json(
      { canEdit: false },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    { canEdit: true },
    { headers: { "Cache-Control": "no-store" } }
  );
}

/** 共用端末または管理者の通常端末だけが、SmartPassの手入力と手動紐付けを保存する。 */
export async function POST(request: Request) {
  const auth = await requireSmartpassManualEditor(request);
  if (!auth.ok) return auth.response;
  if (!isSupabaseAdminConfigured()) {
    return NextResponse.json({ error: "サーバー設定が完了していません。" }, { status: 503 });
  }

  let parsed;
  try {
    parsed = readSmartpassManualEdit(await request.json());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "リクエスト形式が不正です。" },
      { status: 400 }
    );
  }

  const supabase = createSupabaseAdmin();
  const before = parsed.itemId ? await snapshotRow(supabase, "smartpass_items", parsed.itemId) : null;
  const rpc = await supabase.rpc("apply_smartpass_manual_edit", {
    p_payload: {
      product_id: parsed.productId,
      item_id: parsed.itemId,
      parent_part_number: parsed.parentPartNumber,
      model_number: parsed.modelNumber,
      model_name: parsed.modelName,
      standard_amount: parsed.standardAmount,
      expected_updated_at: parsed.expectedUpdatedAt,
      expected_existing_item_id: parsed.expectedExistingItemId,
      expected_parent_part_number: parsed.expectedParentPartNumber,
      expected_model_number: parsed.expectedModelNumber,
      expected_model_name: parsed.expectedModelName,
      expected_standard_amount: parsed.expectedStandardAmount,
      expected_order_amount: parsed.expectedOrderAmount,
      expected_siblings: parsed.expectedSiblings.map((row) => ({
        id: row.id,
        updated_at: row.updatedAt,
        standard_amount: row.standardAmount,
        order_amount: row.orderAmount,
      })),
      expected_amount_item_count: parsed.expectedAmountItemCount,
      expected_linked_count: parsed.expectedLinkedCount,
      expected_manual_link_count: parsed.expectedManualLinkCount,
    },
  });
  if (rpc.error) {
    if (isMissingManualSupport(rpc.error.message)) {
      return NextResponse.json(NOT_READY, { status: 503 });
    }
    if (rpc.error.message.includes(SMARTPASS_MANUAL_CONFLICT)) {
      return NextResponse.json(
        { error: SMARTPASS_MANUAL_CONFLICT, code: "smartpass_manual_conflict" },
        { status: 409 }
      );
    }
    if (/同じ親品番、型式番号、型式名称が既にあります/.test(rpc.error.message)) {
      return NextResponse.json(
        { error: "同じ親品番、型式番号、型式名称が既にあるため保存しません。" },
        { status: 409 }
      );
    }
    const reason = smartpassManualSaveReason(rpc.error.message);
    return NextResponse.json(
      {
        error: reason
          ? `${reason} 在庫の品番・数量・金額は変更していません。`
          : "保存に失敗したため、変更は取り消しました。在庫の品番・数量・金額は変更していません。",
      },
      { status: reason ? 400 : 500 }
    );
  }

  const result = rpc.data as {
    item_id?: string;
    action?: string;
    amount_item_count?: number;
  } | null;
  const itemId = result?.item_id ?? parsed.itemId;
  const after = itemId ? await snapshotRow(supabase, "smartpass_items", itemId) : null;
  const actionName = result?.action === "create" || !parsed.itemId ? "create" : "update";
  await auditWrite(request, {
    feature: "smartpass",
    action: actionName,
    targetId: itemId,
    targetName: [parsed.parentPartNumber, parsed.modelNumber, parsed.modelName].filter(Boolean).join(" / "),
    before,
    after: after ?? {
      itemId,
      action: result?.action ?? null,
      parentPartNumber: parsed.parentPartNumber,
      modelNumber: parsed.modelNumber,
      modelName: parsed.modelName,
      standardAmount: parsed.standardAmount,
    },
  });
  return NextResponse.json(
    {
      itemId: result?.item_id ?? null,
      action: result?.action ?? null,
      amountItemCount: result?.amount_item_count ?? 0,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

function isMissingManualSupport(message: string): boolean {
  return (
    /smartpass_manual|apply_smartpass_manual_edit/i.test(message) &&
    /schema cache|does not exist|could not find|relation|function/i.test(message)
  );
}

function smartpassManualSaveReason(message: string): string | null {
  const known = [
    "親品番、型式番号、型式名称のいずれかを入力してください",
    "親品番、型式番号、型式名称が不正です",
    "前後に空白があるため保存しません",
    "標準金額が不正です",
    "発注金額を標準金額の75%として小数第2位まで正確に計算できません",
    "在庫商品が不正です",
    "在庫商品がありません",
    "SmartPass明細が不正です",
    "SmartPass明細がありません",
    "手入力の内容が不正です",
    "手入力の確認情報が不正です",
    "在庫の件数・数量・単価・在庫金額が変化したため手入力を取り消します",
  ];
  for (const reason of known) {
    if (message.includes(reason)) return `${reason}。`;
  }
  if (/smartpass_items_fields_present/i.test(message)) {
    return "親品番、型式番号、型式名称のいずれかを入力してください。";
  }
  return null;
}
