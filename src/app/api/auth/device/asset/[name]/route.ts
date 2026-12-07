/**
 * ロック画面用画像（登録済み端末のみ。解除前でも取得可）
 * 業務データ・紙スキャン画像はここから配信しない。
 *
 * 配信優先順位:
 *   1) 非公開 Storage bucket（既定 lock-assets）※本番向け
 *   2) ローカル data/lock-assets（開発フォールバック）
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getDeviceTokenFromRequest } from "@/lib/device-auth/api-guard";
import {
  isDeviceAuthConfigured,
  isDeviceAuthDevStoreEnabled,
} from "@/lib/device-auth/config";
import { resolveDeviceFromToken } from "@/lib/device-auth/service";
import {
  createSupabaseAdmin,
  isSupabaseAdminConfigured,
} from "@/lib/supabase/server-admin";

const ALLOWED: Record<string, { file: string; contentType: string }> = {
  "building.png": { file: "building.png", contentType: "image/png" },
  "forklift.png": { file: "forklift.png", contentType: "image/png" },
  "kei-truck.svg": {
    file: "kei-truck.svg",
    contentType: "image/svg+xml; charset=utf-8",
  },
  "delivery-truck.svg": {
    file: "delivery-truck.svg",
    contentType: "image/svg+xml; charset=utf-8",
  },
  "pallets.svg": {
    file: "pallets.svg",
    contentType: "image/svg+xml; charset=utf-8",
  },
};

function lockAssetsBucket(): string {
  return (process.env.LOCK_ASSETS_BUCKET || "lock-assets").trim() || "lock-assets";
}

type RouteContext = { params: Promise<{ name: string }> };

export async function GET(request: Request, context: RouteContext) {
  if (!isDeviceAuthConfigured() && !isDeviceAuthDevStoreEnabled()) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const device = await resolveDeviceFromToken(getDeviceTokenFromRequest(request));
  if (!device) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const { name } = await context.params;
  const entry = ALLOWED[name];
  if (!entry) {
    return new NextResponse("Not Found", { status: 404 });
  }

  if (isSupabaseAdminConfigured()) {
    try {
      const supabase = createSupabaseAdmin();
      const { data, error } = await supabase.storage
        .from(lockAssetsBucket())
        .download(entry.file);
      if (!error && data) {
        const buffer = Buffer.from(await data.arrayBuffer());
        return new NextResponse(buffer, {
          status: 200,
          headers: {
            "Content-Type": entry.contentType,
            "Cache-Control": "private, no-store",
          },
        });
      }
    } catch {
      // fall through to local
    }
  }

  try {
    const buffer = await readFile(
      path.join(process.cwd(), "data", "lock-assets", entry.file)
    );
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": entry.contentType,
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new NextResponse("Not Found", { status: 404 });
  }
}
