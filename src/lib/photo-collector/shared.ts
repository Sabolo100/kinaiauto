// Photo collector — CLIENT-SAFE shared types, constants and input validation.
// Used by the CMS pages, the API routes and the local Playwright worker
// (scripts/photo-worker). No server-only imports here.

export const PHOTO_KINDS = ["exterior", "interior", "dashboard", "rear", "trunk", "gallery", "hero"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const KIND_LABELS: Record<PhotoKind, string> = {
  exterior: "Külső",
  interior: "Belső",
  dashboard: "Műszerfal",
  rear: "Hátulnézet",
  trunk: "Csomagtartó",
  gallery: "Galéria / részlet",
  hero: "Kiemelt (hero)",
};

/** Lower-case label used in model_photos.alt_text ("BYD Seal – külső"). */
export const KIND_ALT: Record<PhotoKind, string> = {
  exterior: "külső",
  interior: "belső tér",
  dashboard: "műszerfal",
  rear: "hátulnézet",
  trunk: "csomagtartó",
  gallery: "részlet",
  hero: "kiemelt kép",
};

export function isPhotoKind(v: unknown): v is PhotoKind {
  return typeof v === "string" && (PHOTO_KINDS as readonly string[]).includes(v);
}

export type JobStatus = "queued" | "running" | "done" | "partial" | "error" | "cancelled";
export type AutoStatus = "selected" | "needs_review" | "rejected";
export type Decision = "keep" | "reject";

export type JobOptions = {
  minWidth: number;
  minHeight: number;
  maxScrollSeconds: number;
  /** Safety cap on downloaded image URLs per job. */
  maxDownloads: number;
};

export const DEFAULT_JOB_OPTIONS: JobOptions = {
  minWidth: 900,
  minHeight: 500,
  maxScrollSeconds: 90,
  maxDownloads: 400,
};

/** Files below this size are never stored (not even as rejected). Not overridable. */
export const HARD_DISCARD_BYTES = 20 * 1024;
/** Target master width; wider masters are downscaled to this. */
export const MASTER_WIDTH = 2560;
/** A job stuck in 'running' without a heartbeat for this long can be re-queued. */
export const STALE_RUNNING_MINUTES = 30;
/** Score threshold for an automatic 'selected' suggestion. */
export const AUTO_SELECT_SCORE = 40;

export function clampOptions(raw: Partial<Record<keyof JobOptions, unknown>> | null | undefined): JobOptions {
  const num = (v: unknown, d: number, lo: number, hi: number) => {
    const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
  };
  return {
    minWidth: num(raw?.minWidth, DEFAULT_JOB_OPTIONS.minWidth, 100, 4000),
    minHeight: num(raw?.minHeight, DEFAULT_JOB_OPTIONS.minHeight, 100, 4000),
    maxScrollSeconds: num(raw?.maxScrollSeconds, DEFAULT_JOB_OPTIONS.maxScrollSeconds, 10, 600),
    maxDownloads: num(raw?.maxDownloads, DEFAULT_JOB_OPTIONS.maxDownloads, 10, 2000),
  };
}

// ─── Source URL validation (syntax level; DNS/private-IP check is server-side) ──

export type UrlCheck = { ok: true; url: string } | { ok: false; input: string; error: string };

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Validate ONE editor-supplied model-page URL. Requires a full public http(s) URL
 * with a path — a bare domain is not a model page and is rejected with a hint.
 */
export function checkSourceUrl(input: string): UrlCheck {
  const raw = input.trim();
  if (!raw) return { ok: false, input, error: "Üres sor." };
  if (!/^https?:\/\//i.test(raw)) {
    return {
      ok: false,
      input: raw,
      error: "Teljes URL kell, http(s)://-sel kezdve (pl. https://marka.hu/modell/).",
    };
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, input: raw, error: "Érvénytelen URL." };
  }
  if (u.username || u.password) return { ok: false, input: raw, error: "Az URL nem tartalmazhat felhasználónevet/jelszót." };
  if (u.port && u.port !== "80" && u.port !== "443") {
    return { ok: false, input: raw, error: "Csak a szabványos (80/443) port engedélyezett." };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, input: raw, error: "Belső / helyi cím nem engedélyezett." };
  }
  if (IPV4_RE.test(host) || host.includes(":")) {
    return { ok: false, input: raw, error: "IP-cím helyett a hivatalos oldal domainjét add meg." };
  }
  if (!host.includes(".")) return { ok: false, input: raw, error: "Hiányos domain." };
  if ((u.pathname === "/" || u.pathname === "") && !u.search) {
    return {
      ok: false,
      input: raw,
      error: `Ez csak egy domain (${host}) — add meg a modell saját oldalának teljes címét, pl. https://${host}/modellnev/`,
    };
  }
  u.hash = "";
  return { ok: true, url: u.toString() };
}

/** Split a textarea (newline / whitespace / comma separated) into checked URLs, de-duplicated. */
export function checkSourceUrlList(text: string): { urls: string[]; errors: { input: string; error: string }[] } {
  const parts = text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const urls: string[] = [];
  const errors: { input: string; error: string }[] = [];
  for (const p of parts) {
    const r = checkSourceUrl(p);
    if (r.ok) {
      if (!urls.includes(r.url)) urls.push(r.url);
    } else errors.push({ input: r.input, error: r.error });
  }
  return { urls, errors };
}

// ─── Candidate state helpers ──────────────────────────────────────────────────

export type EffectiveStatus = "selected" | "needs_review" | "rejected";

/** The editor's decision overrides the automatic suggestion. */
export function effectiveStatus(c: { auto_status: AutoStatus; decision: Decision | null }): EffectiveStatus {
  if (c.decision === "keep") return "selected";
  if (c.decision === "reject") return "rejected";
  return c.auto_status;
}

/** Kind used at import: editor choice → AI suggestion → exterior. */
export function effectiveKind(c: { kind: string | null; kind_ai: string | null }): PhotoKind {
  if (isPhotoKind(c.kind)) return c.kind;
  if (isPhotoKind(c.kind_ai)) return c.kind_ai;
  return "exterior";
}

// ─── API row shapes (as returned by /api/cms/photo-collector/**) ──────────────

export type SourceProgress = {
  status: "pending" | "running" | "processed" | "failed" | "skipped";
  message?: string;
  dom?: number;
  json?: number;
  network?: number;
  found?: number;
  reachedBottom?: boolean;
  scrollSeconds?: number;
  finalUrl?: string;
};

export type JobProgress = {
  phase?: "crawl" | "download" | "dedupe" | "upload" | "done";
  sources?: Record<string, SourceProgress>;
  found?: number;
  downloaded?: number;
  discarded?: number;
  stored?: number;
  failed?: number;
  message?: string;
};

export type JobRow = {
  id: string;
  brand_id: string | null;
  model_id: string | null;
  brand_name: string;
  model_name: string;
  source_urls: string[];
  options: Partial<JobOptions>;
  status: JobStatus;
  progress: JobProgress;
  report: Record<string, unknown> | null;
  error: string | null;
  worker: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
};

export type JobListRow = JobRow & {
  n_total: number;
  n_selected: number;
  n_review: number;
  n_rejected: number;
  n_imported: number;
  model_slug: string | null;
  brand_slug: string | null;
};

export type CandidateRow = {
  id: string;
  job_id: string;
  staging_path: string;
  file_name: string | null;
  sha256: string;
  phash: string | null;
  width: number | null;
  height: number | null;
  format: string | null;
  file_size_kb: number | null;
  score: number | null;
  auto_status: AutoStatus;
  rejection_reason: string | null;
  decision: Decision | null;
  kind: string | null;
  kind_ai: string | null;
  is_primary: boolean;
  source_page_url: string | null;
  original_url: string | null;
  final_url: string | null;
  found_by: string[];
  variants: { url: string; width: number; height: number; kb: number; reason?: string }[];
  imported_photo_id: string | null;
  imported_at: string | null;
  created_at: string;
  /** joined: storage_path of the imported model photo (thumbnail after staging cleanup) */
  imported_path?: string | null;
};
