/**
 * Networking, either side of one event the learner has picked: "Get ready"
 * (what they'll say when someone asks what they do, what they could ask, and
 * one thing to look up first) and, after it, a short note to each person they
 * met. The model writes the words (prompts.ts eventPrepPrompt, followUpPrompt);
 * this file holds what's ours: the limits, and reading an answer into
 * something the page can show without trusting it.
 */
import { clip } from "./resource-kit.js";

/** Questions to ask the people there. */
export const PREP_QUESTIONS = 3;
/** People one follow-up can write to. */
export const FOLLOW_UP_MAX = 5;
/** A note's length: short enough to go with a LinkedIn invitation. The site counts it too. */
export const NOTE_CHARS = 200;

/** One event as the learner's Networking page shows it: a description, never who they are. */
export interface EventRef {
  title: string;
  url: string;
  site?: string;
  kind?: string;
  /** As the page shows it: "Thursday 4 December 2026 · 6:00 pm". */
  when?: string;
  /** The city, or "Online". */
  place?: string;
  /** The coach's line on why it suits them, from the page. */
  why?: string;
  /** The listing's own words. */
  about?: string;
}

export interface EventPrep {
  /** What to say when someone asks what they do: first person, from their own résumé. */
  intro: string;
  questions: string[];
  /** One thing to look up or get ready first. */
  beforeYouGo: string;
  /** What their résumé doesn't say that would make the intro stronger, when something is. */
  missing: string | null;
}

export interface FollowUpNote {
  name: string;
  note: string;
}

const text = (v: unknown, n: number) => (typeof v === "string" ? clip(v, n) : "");

/** The model's answer as the page shows it, or null when it holds nothing to show. */
export function readPrep(raw: unknown): EventPrep | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const intro = text(r.intro, 600);
  const questions = (Array.isArray(r.questions) ? r.questions : [])
    .map((q) => text(q, 240))
    .filter(Boolean)
    .slice(0, PREP_QUESTIONS);
  if (!intro && !questions.length) return null;
  return { intro, questions, beforeYouGo: text(r.beforeYouGo, 320), missing: text(r.missing, 240) || null };
}

const nameKey = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * A note for each person asked about, in the order they were given. Matched by
 * name first, so a reordered answer still lands on the right person; the notes
 * left over go to the people left over in order, but only when there's one for
 * each. Someone it wrote nothing for is left out. Never cut to length: a note
 * cut mid-sentence is worse than a long one, and the site shows its length.
 */
export function readNotes(raw: unknown, people: Array<{ name: string }>): FollowUpNote[] {
  const list = (raw as { notes?: unknown } | null)?.notes;
  const written = (Array.isArray(list) ? list : [])
    .map((n) => {
      const r = (n && typeof n === "object" ? n : {}) as Record<string, unknown>;
      return {
        name: typeof r.name === "string" ? r.name : "",
        note: typeof r.note === "string" ? clip(r.note, 600) : "",
      };
    })
    .filter((w) => w.note);
  const used = new Set<number>();
  const chosen = people.map((p) => {
    const i = written.findIndex((w, j) => !used.has(j) && nameKey(w.name) === nameKey(p.name));
    if (i >= 0) used.add(i);
    return i >= 0 ? i : undefined;
  });
  const spare = written.map((_, j) => j).filter((j) => !used.has(j));
  const unnamed = chosen.flatMap((i, k) => (i === undefined ? [k] : []));
  if (spare.length === unnamed.length) unnamed.forEach((k, m) => (chosen[k] = spare[m]));
  return people.flatMap((p, k) => {
    const i = chosen[k];
    return i === undefined ? [] : [{ name: p.name, note: written[i]!.note }];
  });
}
