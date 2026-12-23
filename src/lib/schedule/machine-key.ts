const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readMachineKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim();
  return UUID_RE.test(key) ? key : undefined;
}

/** コピーや新規の日へ、元の機械キーを渡さない */
export function withoutMachineKey<T extends { machine_key?: string }>(unit: T): T {
  const next = { ...unit };
  delete next.machine_key;
  return next;
}
