/**
 * 登録端末の区分・所有者変更（純粋関数）。
 * 端末ID・トークン・閲覧専用・フォークリフトロックは変えない。
 * お知らせの確認履歴は触らない。配信判定はスナップショットの person_key / device_id のみ。
 */

export type OwnershipType = "personal" | "shared";

export type ReassignExtension = {
  extension: string;
  displayName: string;
  kind: "fixed" | "free_name";
  isActive: boolean;
};

export type ReassignDeviceSnapshot = {
  id: string;
  status: "active" | "revoked";
  ownership_type: OwnershipType;
  external_line_number: string | null;
  registered_display_name?: string;
  device_label: string;
  access_mode?: string | null;
  forklift_lock_enabled?: boolean | null;
};

export type ReassignRequest = {
  ownershipType: OwnershipType;
  externalLineNumber?: string;
  personalDisplayName?: string;
  deviceLabel?: string;
  confirmWarnings?: boolean;
};

export type ReassignPatch = {
  ownership_type: OwnershipType;
  external_line_number: string | null;
  registered_display_name: string;
  device_label: string;
};

export type AnnouncementTargetRef = {
  target_type: "person" | "device";
  person_key?: string | null;
  device_id?: string | null;
  device_id_snapshot?: string | null;
  /** 配信時点の表示名。内線55は所有者変更後の誤配信防止に使う */
  label_snapshot?: string | null;
};

export function normalizeLineDigits(raw: string): string {
  return raw.replace(/[^\d]/g, "").trim();
}

/** personKeyFromDeviceSync と同じ規則。55 は端末ID単位。共用は人物キーなし。 */
export function personKeyForDevice(input: {
  id: string;
  ownershipType: OwnershipType;
  externalLineNumber: string | null;
}): string | null {
  if (input.ownershipType !== "personal") return null;
  const line = normalizeLineDigits(input.externalLineNumber ?? "");
  if (!line) return null;
  if (line === "55") return `device:${input.id}`;
  return `line:${line}`;
}

function personLabel(raw: string | null | undefined): string {
  return (raw ?? "").trim();
}

/**
 * 内線55は person_key が端末IDのままなので、表示名スナップショットが
 * 今の所有者と違う個人宛ては届かない。確認履歴そのものは書き換えない。
 */
export function line55OwnerChanged(
  deviceId: string,
  personKey: string | null,
  currentPersonLabel: string | null | undefined,
  targets: AnnouncementTargetRef[]
): boolean {
  const line55Key = `device:${deviceId}`;
  if (personKey !== line55Key) return false;
  const current = personLabel(currentPersonLabel);
  return targets.some((target) => {
    if (target.target_type !== "person" || target.person_key !== line55Key) return false;
    const snapshot = personLabel(target.label_snapshot);
    return Boolean(snapshot && current && snapshot !== current);
  });
}

/**
 * 個人宛て（person_key）を優先し、なければ端末IDのスナップショットで判定する。
 * 変更後の所有者キーが一致しない過去の個人宛てには届かない。
 * 内線55で氏名だけ変わった場合も、旧表示名の個人宛てには届かない。
 */
export function matchAnnouncementTarget(
  deviceId: string,
  personKey: string | null,
  targets: AnnouncementTargetRef[],
  currentPersonLabel?: string | null
): { scope: "person" | "device"; scopeKey: string } | null {
  if (line55OwnerChanged(deviceId, personKey, currentPersonLabel, targets)) {
    return null;
  }

  const personTargets = new Set(
    targets
      .filter((t) => t.target_type === "person" && t.person_key)
      .map((t) => t.person_key as string)
  );
  const deviceTargets = new Set(
    targets
      .filter((t) => t.target_type === "device")
      .flatMap((t) => [t.device_id_snapshot, t.device_id].filter(Boolean) as string[])
  );

  if (personKey && personTargets.has(personKey)) {
    return { scope: "person", scopeKey: personKey };
  }
  if (deviceTargets.has(deviceId)) {
    return { scope: "device", scopeKey: deviceId };
  }
  return null;
}

export function reassignSettingWarnings(
  before: ReassignDeviceSnapshot,
  afterOwnership: OwnershipType
): string[] {
  if (before.ownership_type === afterOwnership) return [];
  const warnings: string[] = [];
  if (before.access_mode === "schedule_display" && afterOwnership === "personal") {
    warnings.push(
      "閲覧専用のまま個人端末になります。事務所の常時表示向けの設定は残ります。"
    );
  }
  if (
    before.forklift_lock_enabled === false &&
    afterOwnership === "personal" &&
    before.access_mode !== "schedule_display"
  ) {
    warnings.push("フォークリフトロックOFFのまま個人端末になります。");
  }
  if (before.access_mode === "schedule_display" && afterOwnership === "shared") {
    warnings.push("閲覧専用の設定は共用端末でもそのまま残ります。");
  }
  return warnings;
}

export function planDeviceReassign(
  device: ReassignDeviceSnapshot,
  input: ReassignRequest,
  extension: ReassignExtension | null
):
  | { ok: true; patch: ReassignPatch; warnings: string[] }
  | { ok: false; code: "not_active" | "invalid" | "warnings"; message: string; warnings?: string[] } {
  if (device.status !== "active") {
    return {
      ok: false,
      code: "not_active",
      message: "有効な端末だけ区分・所有者を変更できます。",
    };
  }

  if (input.ownershipType === "personal") {
    const line = normalizeLineDigits(input.externalLineNumber ?? "");
    if (!extension || !extension.isActive || extension.extension !== line) {
      return {
        ok: false,
        code: "invalid",
        message: "登録されていない内線番号です。番号を確認してください。",
      };
    }
    const freeName = (input.personalDisplayName ?? "").trim();
    if (extension.kind === "free_name" && !freeName) {
      return { ok: false, code: "invalid", message: "氏名を入力してください。" };
    }
    const displayName =
      extension.kind === "free_name" ? freeName : extension.displayName.trim();
    const previousDisplay = (device.registered_display_name ?? "").trim();
    const previousLabel = device.device_label.trim();
    const keepCustomLabel =
      device.ownership_type === "personal" &&
      previousLabel !== "" &&
      previousLabel !== previousDisplay;
    const sharedNameKept =
      device.ownership_type === "shared" && previousLabel !== "";
    const deviceLabel = keepCustomLabel || sharedNameKept ? previousLabel : displayName;

    const warnings = reassignSettingWarnings(device, "personal");
    if (warnings.length > 0 && !input.confirmWarnings) {
      return {
        ok: false,
        code: "warnings",
        message: warnings.join("\n"),
        warnings,
      };
    }
    return {
      ok: true,
      warnings,
      patch: {
        ownership_type: "personal",
        external_line_number: extension.extension,
        registered_display_name: displayName,
        device_label: deviceLabel,
      },
    };
  }

  const sharedLabel = (input.deviceLabel ?? "").trim();
  if (!sharedLabel) {
    return { ok: false, code: "invalid", message: "共用端末の名称を入力してください。" };
  }
  const warnings = reassignSettingWarnings(device, "shared");
  if (warnings.length > 0 && !input.confirmWarnings) {
    return {
      ok: false,
      code: "warnings",
      message: warnings.join("\n"),
      warnings,
    };
  }
  return {
    ok: true,
    warnings,
    patch: {
      ownership_type: "shared",
      external_line_number: null,
      registered_display_name: "",
      device_label: sharedLabel,
    },
  };
}
