"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * 旧 QR ランディング。都度コード／QR は廃止済みのためホームへ誘導する。
 */
export default function RegistrationClaimPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace("/");
  }, [router]);

  return (
    <main
      className="flex min-h-screen-safe items-center justify-center px-4 text-center text-[#475569]"
      style={{ minHeight: "100vh" }}
    >
      <div>
        <p className="text-base font-bold">登録用 QR は廃止されました。</p>
        <p className="mt-2 text-sm">通常の登録画面へ移動します…</p>
      </div>
    </main>
  );
}
