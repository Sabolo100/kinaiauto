// Provenance for automated writes. The DB triggers (supabase/data-refresh-tools.sql)
// copy every change of brands/models/dealers/... into data_change_log and every
// price change into model_price_history; they read the transaction-local
// settings set here, so the log says WHICH tool changed a value and from WHERE.
import "server-only";
import type { TransactionSql } from "postgres";
import { db } from "./db";

export type ChangeSource =
  | "cms"
  | "price-list"
  | "model-discovery"
  | "dealer-sync"
  | "photo-collector"
  | "data-refresh-script"
  | (string & {});

/**
 * Run `fn` in a transaction tagged with a change source.
 *   await withChangeSource("price-list", (tx) => tx`update models set ...`, { sourceUrl })
 */
export async function withChangeSource<T>(
  source: ChangeSource,
  fn: (tx: TransactionSql) => Promise<T>,
  opts: { sourceUrl?: string | null; note?: string | null } = {},
): Promise<T> {
  return db().begin(async (tx) => {
    await tx`select set_config('app.change_source', ${source}, true)`;
    if (opts.sourceUrl) await tx`select set_config('app.price_source_url', ${opts.sourceUrl}, true)`;
    if (opts.note) await tx`select set_config('app.price_note', ${opts.note}, true)`;
    return fn(tx);
  }) as Promise<T>;
}
