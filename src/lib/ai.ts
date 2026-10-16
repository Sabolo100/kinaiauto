// Shared OpenAI helpers for the data-refresh tools (model discovery, price
// lists, dealer sync, photo categorisation). Server-only.
//
// Models are env-configurable so a newer/cheaper model can be swapped in
// without code changes:
//   OPENAI_MODEL           structured extraction / classification (default gpt-5.4-mini)
//   OPENAI_RESEARCH_MODEL  web-grounded research with the web_search tool (default gpt-5.4-mini)
import "server-only";
import OpenAI from "openai";
import { HAS_OPENAI, OPENAI_API_KEY } from "./env";

export const AI_MODEL = process.env.OPENAI_MODEL || "gpt-5.4-mini";
export const AI_RESEARCH_MODEL = process.env.OPENAI_RESEARCH_MODEL || "gpt-5.4-mini";
export const HAS_AI = HAS_OPENAI;

let _client: OpenAI | null = null;
export function openai(): OpenAI {
  if (!HAS_OPENAI) throw new Error("OPENAI_API_KEY hiányzik (Vercel / .env.local)");
  if (!_client) _client = new OpenAI({ apiKey: OPENAI_API_KEY });
  return _client;
}

/** Pull the first JSON object/array out of an LLM text answer (tolerates ``` fences / prose). */
export function parseJsonLoose<T = unknown>(raw: string): T | null {
  const t = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try {
    return JSON.parse(t) as T;
  } catch {}
  for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
    const i = t.indexOf(open);
    const j = t.lastIndexOf(close);
    if (i >= 0 && j > i) {
      try {
        return JSON.parse(t.slice(i, j + 1)) as T;
      } catch {}
    }
  }
  return null;
}

/** Keep both ends of very long inputs (price tables are often at the end of a PDF). */
export function clampText(text: string, max = 90_000): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return text.slice(0, half) + "\n…[rövidítve]…\n" + text.slice(text.length - half);
}

/** One-shot JSON answer (no web access). */
export async function aiJson<T = unknown>(opts: {
  system: string;
  user: string;
  model?: string;
}): Promise<{ data: T; model: string }> {
  const model = opts.model ?? AI_MODEL;
  const resp = await openai().chat.completions.create({
    model,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
  });
  const out = resp.choices[0]?.message?.content ?? "";
  const data = parseJsonLoose<T>(out);
  if (data === null) throw new Error(`AI válasz nem JSON: ${out.slice(0, 200)}`);
  return { data, model };
}

export type WebCitation = { url: string; title: string | null };

/**
 * Web-grounded research via the OpenAI Responses API + web_search tool.
 * Returns the model's final text plus the URLs it cited.
 */
export async function aiWebResearch(opts: {
  instructions: string;
  input: string;
  model?: string;
  country?: string; // ISO-2, biases search results (default HU)
}): Promise<{ text: string; citations: WebCitation[]; model: string }> {
  const model = opts.model ?? AI_RESEARCH_MODEL;
  const resp = await openai().responses.create({
    model,
    instructions: opts.instructions,
    input: opts.input,
    tools: [
      {
        type: "web_search",
        user_location: { type: "approximate", country: opts.country ?? "HU" },
      } as OpenAI.Responses.Tool,
    ],
  });
  const citations: WebCitation[] = [];
  const seen = new Set<string>();
  for (const item of resp.output ?? []) {
    if (item.type !== "message") continue;
    for (const c of item.content ?? []) {
      if (c.type !== "output_text") continue;
      for (const a of c.annotations ?? []) {
        if (a.type === "url_citation" && !seen.has(a.url)) {
          seen.add(a.url);
          citations.push({ url: a.url, title: a.title ?? null });
        }
      }
    }
  }
  return { text: resp.output_text ?? "", citations, model };
}

/** Image → JSON (vision). `images` are https URLs or data: URLs. */
export async function aiVisionJson<T = unknown>(opts: {
  system: string;
  user: string;
  images: string[];
  model?: string;
  detail?: "low" | "high" | "auto";
}): Promise<{ data: T; model: string }> {
  const model = opts.model ?? AI_MODEL;
  const resp = await openai().chat.completions.create({
    model,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: opts.system },
      {
        role: "user",
        content: [
          { type: "text", text: opts.user },
          ...opts.images.map((url) => ({
            type: "image_url" as const,
            image_url: { url, detail: opts.detail ?? "low" },
          })),
        ],
      },
    ],
  });
  const out = resp.choices[0]?.message?.content ?? "";
  const data = parseJsonLoose<T>(out);
  if (data === null) throw new Error(`AI válasz nem JSON: ${out.slice(0, 200)}`);
  return { data, model };
}
