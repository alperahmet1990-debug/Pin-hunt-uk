/**
 * Undo for a "Yes" on the batch screen (#1067): put confirmed photos back to
 * be checked again. A photo can be undone until it is published: confirmed
 * (waiting to be cleaned), cleaning (Pixian running) or cleaned (waiting to be
 * published). It goes back to "suggested", or "unmatched" when it has no
 * suggestions, and loses the pin it was confirmed as.
 *
 * A clean that finishes after the undo keeps its file (pipeline.ts cleanItem),
 * so confirming the photo again needs no second Pixian call.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** Statuses a Yes can be taken back from. "published" can't: take the photo down instead. */
export const UNDOABLE_STATUSES = ["confirmed", "cleaning", "cleaned"] as const;
/** Already waiting to be checked: nothing to undo. */
const OPEN_STATUSES = ["suggested", "unmatched"];

export interface UnconfirmRow { id: string; status: string; candidates: Array<{ pinhuntId: string }> | null }

export interface UnconfirmResult {
  /** Photos put back to be checked, with the status they went back to. */
  undone: Array<{ id: string; status: "suggested" | "unmatched" }>;
  /** Already suggested or unmatched (e.g. "Yes to all" didn't confirm them): nothing to do. */
  unchanged: string[];
  /** Can't be undone any more (published, or another state), with that status; or not found. */
  refused: Array<{ id: string; status: string | null }>;
}

/** Where a photo goes back to: "suggested" when it has suggestions, else "unmatched". */
export function reopenedStatus(row: Pick<UnconfirmRow, "candidates">): "suggested" | "unmatched" {
  return (row.candidates ?? []).length > 0 ? "suggested" : "unmatched";
}

/** Sort photos into undo, nothing to do, and can't undo. */
export function planUnconfirm(ids: string[], rows: UnconfirmRow[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const revert: UnconfirmRow[] = [];
  const unchanged: string[] = [];
  const refused: UnconfirmResult["refused"] = [];
  for (const id of [...new Set(ids)]) {
    const row = byId.get(id);
    if (!row) refused.push({ id, status: null });
    else if ((UNDOABLE_STATUSES as readonly string[]).includes(row.status)) revert.push(row);
    else if (OPEN_STATUSES.includes(row.status)) unchanged.push(id);
    else refused.push({ id, status: row.status });
  }
  return { revert, unchanged, refused };
}

const COLUMNS = "id, status, candidates";

/**
 * Undo the Yes on these photos. With a batch id, only that batch's photos are
 * touched. Each update is guarded by the status it was read in; if the photo
 * moved on in between (e.g. cleaning finished), it is read and tried once more.
 */
export async function unconfirmItems(db: SupabaseClient, ids: string[], batchId?: string): Promise<UnconfirmResult> {
  const read = async (want: string[]) => {
    if (!want.length) return [] as UnconfirmRow[];
    let q = db.from("bulk_image_items").select(COLUMNS).in("id", want);
    if (batchId) q = q.eq("batch_id", batchId);
    const { data, error } = await q;
    if (error) throw new Error(`bulk_image_items: ${error.message}`);
    return (data ?? []) as unknown as UnconfirmRow[];
  };

  const plan = planUnconfirm(ids, await read(ids));
  const result: UnconfirmResult = { undone: [], unchanged: plan.unchanged, refused: plan.refused };
  let pending = plan.revert;
  for (let attempt = 0; attempt < 2 && pending.length; attempt++) {
    const raced: string[] = [];
    for (const row of pending) {
      const to = reopenedStatus(row);
      const { data, error } = await db.from("bulk_image_items").update({
        status: to,
        matched_pinhunt_id: null,
        match_method: null,
        confirmed_by: null,
        confirmed_at: null,
        failed_stage: null,
        error: null,
      }).eq("id", row.id).eq("status", row.status).select("id");
      if (error) throw new Error(`bulk_image_items: ${error.message}`);
      if ((data ?? []).length) result.undone.push({ id: row.id, status: to });
      else raced.push(row.id);
    }
    if (!raced.length) break;
    const again = planUnconfirm(raced, await read(raced));
    result.unchanged.push(...again.unchanged);
    if (attempt === 1) result.refused.push(...again.revert.map((r) => ({ id: r.id, status: r.status })), ...again.refused);
    else result.refused.push(...again.refused);
    pending = again.revert;
  }
  return result;
}
