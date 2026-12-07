"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { DeviceRegistrationScreen } from "@/components/auth/DeviceRegistrationScreen";
import type { DeviceType, OwnershipType } from "@/lib/device-auth/types";

type Prefill = {
  ownershipType: OwnershipType;
  externalLineNumber?: string;
  deviceLabel?: string;
  deviceType?: DeviceType;
  registrationCode?: string;
};

/**
 * QR ランディング。claimId は opaque（平文コードではない）。
 * プリフィルは POST で取得し、URL に秘密情報を載せない。
 */
export default function RegistrationClaimPage() {
  const params = useParams<{ claimId: string }>();
  const claimId = params.claimId;
  const [prefill, setPrefill] = useState<Prefill | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/auth/device/registration-claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          cache: "no-store",
          body: JSON.stringify({ claimId }),
        });
        const data = (await res.json()) as {
          error?: string;
          ownershipType?: OwnershipType;
          externalLineNumber?: string | null;
          deviceLabel?: string;
          deviceType?: DeviceType | null;
          registrationCode?: string | null;
        };
        if (!res.ok) {
          if (!cancelled) {
            setError(data.error ?? "登録情報を取得できません。");
            setReady(true);
          }
          return;
        }
        if (!cancelled) {
          setPrefill({
            ownershipType: data.ownershipType ?? "personal",
            externalLineNumber: data.externalLineNumber ?? undefined,
            deviceLabel: data.deviceLabel || undefined,
            deviceType: data.deviceType ?? undefined,
            registrationCode: data.registrationCode ?? undefined,
          });
          setReady(true);
        }
      } catch {
        if (!cancelled) {
          setError("通信エラーが発生しました。");
          setReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [claimId]);

  if (!ready) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-[#5a4e3f]">
        読み込み中…
      </div>
    );
  }

  if (error || !prefill) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center text-[#9f3a38]">
        <p className="text-lg font-bold">{error ?? "登録情報を取得できません。"}</p>
        <Link href="/" className="text-[#1e40af] underline">
          トップへ
        </Link>
      </div>
    );
  }

  return (
    <DeviceRegistrationScreen
      initialValues={prefill}
      onRegistered={() => {
        window.location.href = "/";
      }}
    />
  );
}
