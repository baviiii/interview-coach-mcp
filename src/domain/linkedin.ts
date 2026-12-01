/**
 * Craft → LinkedIn: the learner's LinkedIn profile written for the job they're
 * going for, from their résumé and, when they give it, their LinkedIn as it is
 * now (the text of LinkedIn's "Save to PDF", or what they pasted). The model
 * writes the words (prompts.ts linkedinPrompt); this file holds what's ours:
 * LinkedIn's limits, and reading an answer into something the page can show
 * without trusting it. Nothing here reads or writes LinkedIn itself: LinkedIn
 * offers no way to, and the learner copies each part across.
 */
import { clip } from "./resource-kit.js";

/** LinkedIn's own limits, in characters (checked 2026-12-01). The site counts against the same. */
export const LINKEDIN_LIMITS = {
  headline: 220,
  about: 2600,
  roleTitle: 100,
  roleText: 2000,
} as const;

export const HEADLINES = 3;
/** The About's first paragraph: about what shows before "see more". */
export const ABOUT_HOOK = 250;
/** Asked of the model for each job, well inside LinkedIn's limit. */
export const ROLE_TEXT = 1000;
export const ROLES_MAX = 6;
export const ROLE_SKILLS = 5;
export const SKILLS_MAX = 15;
/** LinkedIn's Top skills. */
export const TOP_SKILLS = 5;
export const OPEN_TO_MAX = 5;
export const FIXES_MAX = 6;
/** The most of each text the request may carry. */
export const SOURCE_MAX = 15_000;

export interface LinkedInRole {
  title: string;
  company: string;
  text: string;
  skills: string[];
}

export interface LinkedInFix {
  /** The part of the profile and what's wrong with it, in a few words. */
  what: string;
  /** What to do, starting with a verb. */
  fix: string;
}

export interface LinkedInDraft {
  headlines: string[];
  about: string;
  roles: LinkedInRole[];
  /** The first TOP_SKILLS are LinkedIn's Top skills. */
  skills: string[];
  /** Job titles for Open to work. */
  openTo: string[];
  /** Only when their LinkedIn as it is now was given. */
  fixes: LinkedInFix[];
}

/** Text with its line breaks kept: spaces tidied on each line, at most one blank line in a row. */
export function tidyLines(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Cut to `max` at the last paragraph, line or sentence that fits, so nothing ends mid-word. */
export function fitTo(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  for (const end of ["\n\n", "\n", ". ", "! ", "? "]) {
    const at = head.lastIndexOf(end);
    if (at > max * 0.5) return head.slice(0, at + (end.startsWith("\n") ? 0 : 1)).trim();
  }
  return clip(s, max);
}

/** A headline that runs over LinkedIn's limit loses its last parts ("A | B | C" → "A | B"), never half a word. */
export function fitHeadline(s: string): string {
  let h = s.replace(/\s+/g, " ").trim();
  while (h.length > LINKEDIN_LIMITS.headline && h.includes(" | ")) h = h.slice(0, h.lastIndexOf(" | "));
  return h.length > LINKEDIN_LIMITS.headline ? "" : h;
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const SENIOR = /\b(senior|lead|principal|head|manager|director|chief|practitioner)\b/i;

/** A "fix" that says to leave things as they are ("…if so, keep it", "…or leave as 2026") isn't one. */
const NOT_A_FIX = /\bif so,? keep\b|\bor leave\b|\bleave (?:it |them )?as\b|\bno change\b/i;

/**
 * Open to work titles: none with a note in brackets ("Nurse Practitioner
 * (future)"), and none more senior than the job they're going for, by its
 * words: "Senior …" only when the job itself is senior.
 */
function openToTitles(v: unknown, field: string): string[] {
  return names(v, OPEN_TO_MAX * 2, LINKEDIN_LIMITS.roleTitle)
    .filter((t) => !/[()]/.test(t) && !(SENIOR.test(t) && !SENIOR.test(field)))
    .slice(0, OPEN_TO_MAX);
}

/** Short strings, trimmed, each once (ignoring case), at most `n`. One in lower case only gets a capital ("wound care" → "Wound care"; "iOS" stays). */
function names(v: unknown, n: number, max = 60): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    const raw = typeof x === "string" ? x.replace(/\s+/g, " ").trim() : "";
    const s = raw === raw.toLowerCase() ? raw.charAt(0).toUpperCase() + raw.slice(1) : raw;
    if (!s || s.length > max || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length === n) break;
  }
  return out;
}

/**
 * The model's answer as the page shows it, or null when it holds nothing to
 * show. A job counts only when its employer (or, without one, its title) is
 * in what the learner gave: the model may not add a job they never had.
 */
export function readLinkedIn(raw: unknown, sources: { resume?: string; linkedin?: string; field?: string }): LinkedInDraft | null {
  const r = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const given = squash(`${sources.resume ?? ""} ${sources.linkedin ?? ""}`);
  const said = (s: string) => Boolean(s) && given.includes(squash(s));

  const headlines = [...new Set((Array.isArray(r.headlines) ? r.headlines : []).map((h) => (typeof h === "string" ? fitHeadline(h) : "")))]
    .filter(Boolean)
    .slice(0, HEADLINES);
  const about = typeof r.about === "string" ? fitTo(tidyLines(r.about), LINKEDIN_LIMITS.about) : "";

  const roles: LinkedInRole[] = [];
  for (const x of Array.isArray(r.roles) ? r.roles : []) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const title = typeof o.title === "string" ? clip(o.title, LINKEDIN_LIMITS.roleTitle) : "";
    const company = typeof o.company === "string" ? clip(o.company, 100) : "";
    const text = typeof o.text === "string" ? fitTo(tidyLines(o.text), LINKEDIN_LIMITS.roleText) : "";
    if (!title || !text || !(company ? said(company) : said(title))) continue;
    roles.push({ title, company, text, skills: names(o.skills, ROLE_SKILLS) });
    if (roles.length === ROLES_MAX) break;
  }

  const fixes: LinkedInFix[] = [];
  if (sources.linkedin?.trim()) {
    for (const x of Array.isArray(r.fixes) ? r.fixes : []) {
      const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const what = typeof o.what === "string" ? clip(o.what, 100) : "";
      const fix = typeof o.fix === "string" ? clip(o.fix, 320) : "";
      if (what && fix && !NOT_A_FIX.test(fix)) fixes.push({ what, fix });
      if (fixes.length === FIXES_MAX) break;
    }
  }

  if (!headlines.length && !about) return null;
  return {
    headlines,
    about,
    roles,
    skills: names(r.skills, SKILLS_MAX),
    openTo: openToTitles(r.openTo, sources.field ?? ""),
    fixes,
  };
}
