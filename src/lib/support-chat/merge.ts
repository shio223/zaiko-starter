export type MergeMessage = {
  id: string;
  created_at: string;
  request_status: string | null;
};

export type MergeReaction = {
  message_id: string;
  device_id: string;
  emoji: string;
};

export type MergeRead = {
  device_id: string;
  last_read_at: string;
};

/** 対応状況の変更では投稿を消さず、並びも変えない。削除IDだけ外す。 */
export function mergeChatMessages<T extends MergeMessage>(
  current: T[],
  input: {
    messages?: T[];
    removedIds?: string[];
    patches?: { id: string; request_status: T["request_status"] }[];
    /** 差分の patches が、いま付いている対応状況の全件なら、一覧に無い投稿は未設定へ戻す。 */
    statusSnapshot?: boolean;
  }
): T[] {
  const removed = new Set(input.removedIds ?? []);
  const patches = new Map((input.patches ?? []).map((row) => [row.id, row.request_status]));
  let changed = false;
  let next = current.filter((row) => {
    if (!removed.has(row.id)) return true;
    changed = true;
    return false;
  });
  next = next.map((row) => {
    if (patches.has(row.id)) {
      const status = patches.get(row.id) ?? null;
      if (status === row.request_status) return row;
      changed = true;
      return { ...row, request_status: status };
    }
    if (input.statusSnapshot && row.request_status != null) {
      changed = true;
      return { ...row, request_status: null };
    }
    return row;
  });
  const seen = new Set(next.map((row) => row.id));
  const added: T[] = [];
  for (const row of input.messages ?? []) {
    if (seen.has(row.id) || removed.has(row.id)) continue;
    seen.add(row.id);
    added.push(row);
    changed = true;
  }
  if (!changed) return current;
  if (added.length === 0) return next;
  return [...next, ...added].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0
  );
}

export function sameReactions<T extends MergeReaction>(left: T[], right: T[]): boolean {
  if (left.length !== right.length) return false;
  const key = (row: T) => `${row.message_id}|${row.device_id}|${row.emoji}`;
  return left.map(key).sort().join(",") === right.map(key).sort().join(",");
}

/** 渡した投稿IDのリアクションだけ差し替える。 */
export function mergeReactions<T extends MergeReaction>(current: T[], incoming: T[], refreshedIds: string[]): T[] {
  if (refreshedIds.length === 0) return current;
  const refreshed = new Set(refreshedIds);
  const kept = current.filter((row) => !refreshed.has(row.message_id));
  const next = kept.concat(incoming);
  return sameReactions(current, next) ? current : next;
}

export function sameReads(left: MergeRead[], right: MergeRead[]): boolean {
  if (left.length !== right.length) return false;
  const key = (row: MergeRead) => `${row.device_id}|${row.last_read_at}`;
  return left.map(key).sort().join(",") === right.map(key).sort().join(",");
}
