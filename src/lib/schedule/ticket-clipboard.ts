import type { Schedule } from "@/lib/types/schedule";

let copied: Schedule | null = null;
const listeners = new Set<() => void>();

export function readCopiedTicket(): Schedule | null {
  return copied;
}

export function publishCopiedTicket(schedule: Schedule | null): void {
  copied = schedule;
  listeners.forEach((listener) => listener());
}

export function subscribeCopiedTicket(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
