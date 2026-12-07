import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ForkliftLockPrototype } from "@/components/proto/ForkliftLockPrototype";

export const metadata: Metadata = {
  title: "ロック画面（試作品） - Zaiko STARTER",
};

/**
 * フェーズ2：ロック画面のローカル試作品ページ（開発環境専用）
 * 本番ビルドでは 404 となり、業務データには一切接続しない。
 */
export default function ProtoLockPage() {
  if (process.env.NODE_ENV !== "development") {
    notFound();
  }

  return <ForkliftLockPrototype />;
}
