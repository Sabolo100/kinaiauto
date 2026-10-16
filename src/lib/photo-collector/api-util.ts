// Photo collector — tiny helpers for the API routes (error → HTTP status mapping).
import "server-only";
import { NextResponse } from "next/server";
import { InputError } from "./jobs";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function apiError(e: unknown): NextResponse {
  if (e instanceof InputError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error("[photo-collector]", e);
  return NextResponse.json({ error: (e as Error)?.message ?? "Ismeretlen hiba" }, { status: 500 });
}

export function badId(): NextResponse {
  return NextResponse.json({ error: "Érvénytelen azonosító." }, { status: 400 });
}
