const SECRET_KEY =
  /(password|passwd|token|cookie|secret|authorization|pepper|hash|credential|unlock|private[_-]?key|service[_-]?role)/i;

const BINARY_KEY = /(image|photo|binary|base64|file_content|raw_text|attachment|blob)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (value == null) return value;
  if (depth > 6) return "[省略]";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditValue(item, depth + 1));
  }
  if (!isPlainObject(value)) return String(value);

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) {
      out[key] = "[非記録]";
      continue;
    }
    if (BINARY_KEY.test(key)) {
      if (typeof item === "string") {
        out[key] = item ? `[本文以外を記録: ${item.length}文字]` : "";
      } else if (item) {
        out[key] = "[バイナリは記録しない]";
      } else {
        out[key] = item;
      }
      continue;
    }
    out[key] = sanitizeAuditValue(item, depth + 1);
  }
  return out;
}

export function summarizeChatBody(body: string | null | undefined): Record<string, unknown> {
  const text = (body ?? "").trim();
  return {
    body_length: text.length,
    body_preview: text ? `${text.slice(0, 20)}${text.length > 20 ? "…" : ""}` : "",
  };
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
