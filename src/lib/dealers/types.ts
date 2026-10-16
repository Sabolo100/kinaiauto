// Shared types of the dealer updater ("Kereskedő-frissítés"). Client-safe (types only).

export type ParserKind = "llm" | "single" | "json_api" | "browser" | "marker";
export const PARSER_KINDS: ParserKind[] = ["llm", "browser", "json_api", "single", "marker"];

export type SourceStatus = "ok" | "error" | "dynamic_source_needs_adapter" | "unchanged";

/** jsonb `dealer_sources.config` – every key optional, meaning depends on the parser. */
export type SourceConfig = {
  // single
  name?: string;
  address_hint?: string;
  phone_hint?: string;
  email_hint?: string;
  website?: string;
  use_llm?: boolean; // single: let the LLM read the page instead of regexes
  // llm / browser
  include_service?: boolean; // keep service-only locations (default false)
  hint?: string; // extra instruction for the LLM ("csak a magyarországi …")
  wait_ms?: number; // browser: virtual time budget
  text_filter?: string; // llm/browser: regex; only lines near a match are sent to the LLM (huge global pages)
  text_window?: number; // lines of context around text_filter matches (default 8)
  // marker / any: regex with one capture group for the stated total ("(\d+) márkakereskedés")
  count_pattern?: string;
  // json_api
  method?: "GET" | "POST";
  api_url?: string; // defaults to the source url
  json_regex?: string; // JSON embedded in the HTML: regex with one capture group (entity-decoded, then parsed)
  headers?: Record<string, string>;
  body?: unknown;
  items_path?: string; // dotted path to the array ("data.list")
  fields?: Partial<Record<"name" | "address" | "street" | "zip" | "city" | "lat" | "lng" | "phone" | "email" | "website", string>>;
  filter?: { field: string; equals?: string | number | boolean; in?: (string | number)[] };
  // all
  partial_list?: boolean; // the page lists only part of the brand's network → never used for "missing" detection
  user_agent?: "default" | "browser";
  disabled_reason?: string;
};

export type DealerSource = {
  id: string;
  brand_id: string;
  url: string;
  parser: ParserKind;
  label: string | null;
  config: SourceConfig;
  expected_count: number | null;
  is_active: boolean;
  last_run_at: string | null;
  last_status: string | null;
  last_error: string | null;
  last_hash: string | null;
  created_at?: string;
};

export type ParsedDealer = {
  name: string;
  zip: string;
  city: string;
  street: string; // street + house number
  fullAddress: string;
  emails: string[];
  phones: string[];
  website: string | null;
  lat?: number | null;
  lng?: number | null;
  kind?: "sales" | "service" | "sales_service";
  sourceUrl: string;
  notes?: string;
};

export type ParseResult = {
  status: SourceStatus;
  records: ParsedDealer[];
  expectedCount?: number | null;
  summary: string;
  warnings: string[];
  contentHash?: string | null;
  error?: string;
};

export type DealerRow = {
  id: string;
  brand_id: string;
  name: string;
  city: string;
  zip_code: string | null;
  street: string | null;
  lat: number | null;
  lng: number | null;
  email: string | null;
  phone: string | null;
  extra_emails: unknown;
  extra_phones: unknown;
  website: string | null;
  notes: string | null;
  is_active: boolean;
  source_url: string | null;
  data_quality: string | null;
  data_source: string | null;
  last_checked_at: string | null;
  archived_at: string | null;
  missing_from_source: boolean;
  verification_status: string | null;
  validation_issues: unknown;
  manual_override: Record<string, unknown> | null;
  geocoded_at: string | null;
  geo_provider: string | null;
};

export type ValidationIssue = { severity: "error" | "warning"; field: string; message: string };

export type CandidateKind = "new" | "update" | "missing" | "conflict" | "count_gap" | "parser_error";
export type CandidateStatus = "pending" | "accepted" | "merged" | "rejected" | "deferred";

/** Diff value of one field: old (DB) → new (source). Contacts are lists. */
export type FieldDiff = { old: unknown; new: unknown };

/** Field groups protected by dealers.manual_override ({"address": true, …}). */
export type OverrideGroup = "name" | "address" | "contacts" | "website" | "gps";
export const DIFF_FIELD_GROUP: Record<string, OverrideGroup> = {
  name: "name",
  zip_code: "address",
  city: "address",
  street: "address",
  emails: "contacts",
  phones: "contacts",
  website: "website",
  gps: "gps",
};

export type DecisionAction = "accept" | "merge" | "reject" | "defer" | "archive" | "reopen";
