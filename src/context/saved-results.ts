/**
 * Results the learner should see again: a career read, a roadmap, a
 * certification plan, a learning pathway, the weekly note, the coach's read of
 * their patterns, their resource kit.
 *
 * Each is saved whole (`payload`, the tool's response without `_meta`) against
 * the job it was for (`subject`), so the site can show the newest one instead
 * of asking the model again on every visit. Saving a new one expires the older
 * ones for the same job and level, so "active" always means "current".
 * `ai_reasoning` still gets the result as text, because explain_recommendation
 * reads it.
 *
 * Best-effort like every other write: a result the learner has just been shown
 * is never lost because it couldn't be saved, and a failure is logged. The
 * columns come from CareerCraft migration
 * 20261031000000_coach_saved_results_and_resource_links.sql.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { warnDb } from "./warn.js";

export type SavedResultType =
  | "career_guidance"
  | "roadmap"
  | "certification"
  | "certification_analysis"
  | "pathway"
  | "weekly_insight"
  | "pattern_analysis"
  | "resource_kit"
  | "networking"
  /** Networking → Get ready for one event; its subject is the event's link, not a job. */
  | "event_prep"
  /** Networking → Groups to join; one per city, like "networking". */
  | "net_communities"
  /** Craft → LinkedIn: the profile written for the job. */
  | "linkedin_profile";

/**
 * How a subject (or level) is stored and looked up: trimmed, spaces collapsed,
 * lower-cased. The site normalises the same way before it reads
 * (careercraft-web `lib/savedResults.ts`), so "Registered Nurse " and
 * "registered nurse" find the same result.
 */
export function savedKey(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return s ? s.slice(0, 200) : null;
}

export interface SaveResultArgs {
  type: SavedResultType;
  title: string;
  description?: string | null;
  /** The job or field the result is for, as the request named it. */
  subject: string | null | undefined;
  /** Seniority, for results that change with it. */
  level?: string | null;
  payload: Record<string, unknown>;
}

/** Saves the result and expires the older ones it replaces. Returns the new row's id. */
export async function saveResult(db: SupabaseClient, userId: string, args: SaveResultArgs): Promise<string | null> {
  const subject = savedKey(args.subject);
  const level = savedKey(args.level);
  let id: string | null = null;
  try {
    const { data, error } = await db
      .from("ai_recommendations")
      .insert({
        user_id: userId,
        recommendation_type: args.type,
        title: args.title.slice(0, 200),
        description: args.description ?? null,
        ai_reasoning: JSON.stringify(args.payload).slice(0, 8000),
        payload: args.payload,
        subject,
        level,
        status: "active",
      })
      .select("id")
      .single();
    if (error) warnDb(`ai_recommendations ${args.type}`, error);
    id = (data as { id?: string } | null)?.id ?? null;
  } catch (e) {
    warnDb(`ai_recommendations ${args.type}`, e);
  }

  // Without a subject the site can't look the result up, so there's nothing to replace.
  if (id && subject) {
    try {
      let older = db
        .from("ai_recommendations")
        .update({ status: "expired", expires_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("recommendation_type", args.type)
        .eq("subject", subject)
        .eq("status", "active")
        .neq("id", id);
      older = level ? older.eq("level", level) : older.is("level", null);
      const { error } = await older;
      if (error) warnDb(`ai_recommendations ${args.type} (expire older)`, error);
    } catch (e) {
      warnDb(`ai_recommendations ${args.type} (expire older)`, e);
    }
  }
  return id;
}

/**
 * The newest saved result of a type for a job, read the way the site reads it
 * (any level, unless `level` is given), or null. For results that build on
 * another: the resource kit finds material for the gaps in the learner's
 * latest Guidance read. RLS keeps it to the learner's own rows; the user_id
 * filter is the index's first column.
 */
export async function latestSaved<T>(
  db: SupabaseClient,
  userId: string,
  type: SavedResultType,
  subject: string | null | undefined,
  level?: string | null,
): Promise<{ payload: T; savedAt: string } | null> {
  const key = savedKey(subject);
  if (!key) return null;
  try {
    let query = db
      .from("ai_recommendations")
      .select("payload, created_at")
      .eq("user_id", userId)
      .eq("recommendation_type", type)
      .eq("subject", key)
      .eq("status", "active");
    if (level !== undefined) {
      const lv = savedKey(level);
      query = lv ? query.eq("level", lv) : query.is("level", null);
    }
    const { data, error } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) {
      console.warn(`[db] ai_recommendations ${type} read failed: ${error.message}`);
      return null;
    }
    const row = data as { payload?: T | null; created_at?: string } | null;
    return row?.payload ? { payload: row.payload, savedAt: row.created_at ?? "" } : null;
  } catch {
    // No database (AUTH_MODE=dev) or it's unreachable: nothing saved, as far as this tool knows.
    return null;
  }
}

/** The newest session the learner started, which a saved weekly note or pattern read is based on. */
export async function newestSessionId(
  db: SupabaseClient,
  userId: string,
  opts: { completedOnly?: boolean } = {},
): Promise<string | null> {
  try {
    let q = db.from("interview_sessions").select("id").eq("user_id", userId);
    if (opts.completedOnly) q = q.eq("status", "completed");
    const { data } = await q.order("created_at", { ascending: false }).limit(1).maybeSingle();
    return (data as { id?: string } | null)?.id ?? null;
  } catch {
    return null;
  }
}
