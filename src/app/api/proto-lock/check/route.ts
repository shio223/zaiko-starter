/**
 * フェーズ2 ローカル試作品専用の仮・判定エンドポイント（開発環境のみ）。
 * 正式な認証・業務データには一切接続せず、車両種別＋正規化座標の仮判定のみを行う。
 * 正式実装時は環境変数＋端末認証＋DB試行回数制限へ置き換える。
 */
import { NextResponse } from "next/server";

/** 正解となる車両（クライアントには公開しない・判定結果の理由も返さない） */
const CORRECT_VEHICLE = "forklift" as const;

/**
 * 仮の正解範囲（真上建物画像 1024x512 基準の正規化座標 0.0〜1.0）。
 * 添付の赤印参考画像を基準に少し広めに設定。最終決定は試作品確認後。
 */
const PROVISIONAL_TARGET = {
  cx: 0.5,
  cy: 0.28,
  rx: 0.09,
  ry: 0.11,
} as const;

const ALLOWED_VEHICLES = new Set(["forklift", "delivery", "kei"]);

type CheckBody = {
  vehicle?: unknown;
  x?: unknown;
  y?: unknown;
};

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== "development") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  let body: CheckBody;
  try {
    body = (await request.json()) as CheckBody;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です。" }, { status: 400 });
  }

  const vehicle = typeof body.vehicle === "string" ? body.vehicle : "";
  const x = typeof body.x === "number" ? body.x : NaN;
  const y = typeof body.y === "number" ? body.y : NaN;

  if (!ALLOWED_VEHICLES.has(vehicle)) {
    return NextResponse.json({ error: "リクエストが不正です。" }, { status: 400 });
  }

  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    return NextResponse.json({ error: "座標が範囲外です。" }, { status: 400 });
  }

  const dx = (x - PROVISIONAL_TARGET.cx) / PROVISIONAL_TARGET.rx;
  const dy = (y - PROVISIONAL_TARGET.cy) / PROVISIONAL_TARGET.ry;
  const positionMatched = dx * dx + dy * dy <= 1;
  const matched = vehicle === CORRECT_VEHICLE && positionMatched;

  // 車両違い／位置違い／近い・遠いなどのヒントは一切返さない
  return NextResponse.json(
    { matched },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
