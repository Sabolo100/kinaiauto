// Client-side helpers shared by the dealer-sync tabs.
export type Brand = { id: string; name: string; slug: string };

export async function api<T = Record<string, unknown>>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    method: init?.method ?? (init?.json !== undefined ? "POST" : "GET"),
    headers: init?.json !== undefined ? { "Content-Type": "application/json" } : init?.headers,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok || (data as { error?: string }).error) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data;
}

/** Only http(s) links from external data are rendered as links. */
export function safeHref(u: unknown): string | undefined {
  const s = String(u ?? "");
  return /^https?:\/\//i.test(s) ? s : undefined;
}

export const PARSER_LABEL: Record<string, string> = {
  llm: "LLM (statikus oldal)",
  browser: "Böngésző + LLM",
  json_api: "JSON API",
  single: "Egy kereskedő oldala",
  marker: "Csak jelző / darabszám",
};

export const STATUS_PILL: Record<string, string> = {
  ok: "ok", unchanged: "ok", error: "err", dynamic_source_needs_adapter: "warn", running: "info", done: "ok",
};

export const KIND_LABEL: Record<string, string> = {
  new: "Új kereskedő",
  update: "Módosult adat",
  conflict: "Ütközés (kézi mező)",
  missing: "Hiányzik a forrásból",
  count_gap: "Darabszám-eltérés",
  parser_error: "Forráshiba",
};

export const KIND_PILL: Record<string, string> = {
  new: "ok", update: "info", conflict: "warn", missing: "err", count_gap: "warn", parser_error: "err",
};

export const fmtDate = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("hu-HU", { dateStyle: "short", timeStyle: "short" }) : "—");
