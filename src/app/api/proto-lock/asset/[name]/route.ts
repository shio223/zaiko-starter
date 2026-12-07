/**
 * フェーズ2 ローカル試作品専用の画像配信ルート（開発環境のみ）。
 * 建物・車両画像は gitignore 済みの data/lock-assets/ に置き、公開リポジトリには含めない。
 * 本番ビルドでは常に 404 を返す。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";

const ALLOWED_ASSETS: Record<string, { file: string; contentType: string }> = {
  "building.png": { file: "building.png", contentType: "image/png" },
  "forklift.png": { file: "forklift.png", contentType: "image/png" },
  "kei-truck.svg": { file: "kei-truck.svg", contentType: "image/svg+xml; charset=utf-8" },
  "delivery-truck.svg": {
    file: "delivery-truck.svg",
    contentType: "image/svg+xml; charset=utf-8",
  },
  "pallets.svg": { file: "pallets.svg", contentType: "image/svg+xml; charset=utf-8" },
};

type RouteContext = {
  params: Promise<{ name: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  if (process.env.NODE_ENV !== "development") {
    return new NextResponse("Not Found", { status: 404 });
  }

  const { name } = await context.params;
  const entry = ALLOWED_ASSETS[name];
  if (!entry) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const assetPath = path.join(process.cwd(), "data", "lock-assets", entry.file);
  try {
    const buffer = await readFile(assetPath);
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": entry.contentType,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new NextResponse("Not Found", { status: 404 });
  }
}
