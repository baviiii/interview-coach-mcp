/**
 * The resource kit: Learning → Resources.
 *
 * Guidance names a learner's gaps; the kit hands over the material for each
 * one, and the things anyone going for the job keeps coming back to: its
 * professional bodies and standards, Faircopy's Australian career guides, the
 * best guides to its interviews, and the places people in the job talk. Study
 * stays the place for lessons and drills on one skill at a time.
 *
 * The rules live here, with no network: which searches a kit runs, how the
 * candidates are numbered for the coach, and how its picks are checked. The
 * coach only ever names a numbered candidate, so every link in a kit is a page
 * a search or the career library really returned.
 */

import { siteOf, type WebResult } from "../adapters/web-search/port.js";
import type { ResearchSnippet } from "../adapters/research/port.js";
import { normaliseUrl } from "../context/resources.js";
import { DISCUSSION_SITES } from "./web-sources.js";

/** The kit's sections after "start with this" and the gaps, in page order. */
export const KIT_SHELVES = ["official", "guides", "interviews", "people"] as const;
export type KitShelf = (typeof KIT_SHELVES)[number];

/** Most picks a section keeps. The career library gets the most room: only Faircopy has it. */
export const SHELF_MAX: Record<KitShelf, number> = { official: 3, guides: 4, interviews: 3, people: 3 };
export const PICKS_PER_GAP = 2;
export const MAX_GAPS = 3;
export const MAX_TIPS = 3;

export const KIT_KINDS = ["guide", "course", "standard", "reference", "discussion", "community", "tool"] as const;
export type KitKind = (typeof KIT_KINDS)[number];

/** Where a candidate came from. The page shows it with every pick. */
export type KitSource = "web" | "career-library" | "hacker-news" | "reddit";

/** One gap the kit finds material for. */
export interface KitGap {
  /** As Guidance or the skill matrix names it. */
  gap: string;
  severity?: string;
  /** Guidance's fastest fix, when the gap came from Guidance. */
  fix?: string;
  /** Set when the gap is a tested skill: Study can drill it. */
  skill?: string;
}

/** What a search was for: a gap (by number, from 1) or a section. */
export type KitSearchFor = { gap: number } | { shelf: KitShelf };

export interface KitCandidate {
  /** "C1", "C2"…, in the order the coach sees them. */
  id: string;
  title: string;
  url: string;
  site: string;
  snippet: string;
  publishedDate?: string;
  source: KitSource;
  foundFor: KitSearchFor;
}

export interface KitPick {
  title: string;
  url: string;
  site: string;
  /** The coach's line to the learner. Empty when the coach couldn't review the kit. */
  why: string;
  kind: KitKind;
  source: KitSource;
  publishedDate?: string;
  /** For "start with this": the gap (from 1) whose search found it, so the page can say what it closes. */
  forGap?: number;
}

export interface KitTip {
  tip: string;
  /** The page the tip is built on: always one the kit's searches returned. */
  source: { title: string; url: string; site: string } | null;
}

/** A coach suggestion, for the rare kit where nothing at all turned up. Its link opens or searches the web. */
export interface KitSuggestion {
  title: string;
  url: string;
  linkKind: string;
  why: string;
  howToFind: string;
  type: string;
}

export interface ResourceKit {
  field: string;
  /** Where the gaps came from: the learner's latest Guidance, their tested skills, or nowhere yet. */
  gapsFrom: "guidance" | "skills" | "none";
  startWith: KitPick | null;
  gaps: Array<KitGap & { picks: KitPick[] }>;
  official: KitPick[];
  guides: KitPick[];
  interviews: KitPick[];
  people: KitPick[];
  /** A skill to watch one video lesson on first; the site finds the video through Study's search. */
  watchSkill: string | null;
  tips: KitTip[];
  /** Only when nothing turned up anywhere: the coach's own suggestions, labelled as such. */
  suggested: KitSuggestion[];
  /** "coach": chosen by the coach; "ranked": in the searches' order (the coach was unavailable); "suggested": nothing turned up; "none": nothing at all. */
  pickedBy: "coach" | "ranked" | "suggested" | "none";
  reason?: string;
  builtAt: string;
}

/* ── Gaps ─────────────────────────────────────────────────────────────────── */

/** Guidance's gaps (most serious first, as Guidance lists them), else the weakest tested skills. */
export function kitGaps(
  guidanceGaps: unknown,
  weakSkills: Array<{ name: string; proficiency?: number }>,
): { gaps: KitGap[]; from: ResourceKit["gapsFrom"] } {
  const fromGuidance = (Array.isArray(guidanceGaps) ? guidanceGaps : [])
    .map((g) => {
      const gap = typeof g?.gap === "string" ? g.gap.replace(/\s+/g, " ").trim().slice(0, 160) : "";
      if (!gap) return null;
      const severity = typeof g?.severity === "string" ? g.severity.trim().slice(0, 30) : "";
      const fix = typeof g?.fastestFix === "string" ? g.fastestFix.replace(/\s+/g, " ").trim().slice(0, 300) : "";
      return { gap, ...(severity && { severity }), ...(fix && { fix }) } satisfies KitGap;
    })
    .filter((g): g is KitGap => g !== null)
    .slice(0, MAX_GAPS);
  if (fromGuidance.length) return { gaps: fromGuidance, from: "guidance" };

  const fromSkills = weakSkills
    .map((s) => s.name?.trim())
    .filter((n): n is string => Boolean(n))
    .slice(0, MAX_GAPS)
    .map((name) => ({ gap: name, skill: name }));
  return fromSkills.length ? { gaps: fromSkills, from: "skills" } : { gaps: [], from: "none" };
}

/* ── Searches ─────────────────────────────────────────────────────────────── */

export interface KitSearch {
  for: KitSearchFor;
  query: string;
  includeDomains?: string[];
  excludeDomains?: string[];
}

/** Never a lesson, a guide or a community worth sending a learner to. Forums are searched on their own. */
export const KIT_EXCLUDED_SITES = [
  "youtube.com",
  "pinterest.com",
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "x.com",
  "twitter.com",
  "quora.com",
  "linkedin.com",
  "amazon.com",
  "amazon.com.au",
  "ebay.com",
  "ebay.com.au",
  "coursehero.com",
  "chegg.com",
  "scribd.com",
  "studocu.com",
  "slideshare.net",
  "issuu.com",
];

/**
 * What to search for a gap. Guidance's fastest fix is already an action
 * ("Deploy one small app with a database and write up the trade-offs"), which
 * searches far better than the gap's name ("No deployed project"); a tested
 * skill searches as something to learn.
 */
export function gapQuery(gap: KitGap, field: string): string {
  const job = field.trim();
  if (gap.skill) return `learn ${gap.skill} for ${job} free course or guide`.slice(0, 200);
  const action = gap.fix ? fixAction(gap.fix) : "";
  const base = action || withoutNegation(gap.gap);
  return (mentions(base, job) ? base : `${base} ${job}`).slice(0, 200);
}

/**
 * The searchable part of a fastest fix: its first sentence, cut at the first
 * clause when that's a whole action on its own ("Deploy one small app with a
 * database, then write it up" → "Deploy one small app with a database"), and
 * at most 14 words.
 */
function fixAction(fix: string): string {
  const sentence = firstSentence(fix);
  const clause = sentence.split(/,\s*|\s+(?:and\s+)?then\s+/i)[0]!.trim();
  return firstWords(clause.split(/\s+/).length >= 4 ? clause : sentence, 14);
}

/**
 * The searches a kit runs: one per gap, then the job's references (bodies, and
 * what people keep open), its interviews, and its people (forums, and the
 * groups themselves). Eight at most, about US$0.06 on AWS.
 */
export function kitSearches(field: string, market: string, gaps: KitGap[]): KitSearch[] {
  const job = field.trim();
  return [
    ...gaps.map((g, i) => ({ for: { gap: i + 1 }, query: gapQuery(g, job), excludeDomains: KIT_EXCLUDED_SITES })),
    // Two for the job's references: the bodies that register or represent it, and
    // what people in it keep open. One search for both found job ads (2026-11-28).
    {
      for: { shelf: "official" as const },
      query: `${job} ${market} professional body, registration or association`,
      excludeDomains: KIT_EXCLUDED_SITES,
    },
    {
      for: { shelf: "official" as const },
      query: `${job} essential references, standards and official documentation`,
      excludeDomains: KIT_EXCLUDED_SITES,
    },
    {
      for: { shelf: "interviews" as const },
      query: `${job} interview questions and how to prepare ${market}`,
      excludeDomains: KIT_EXCLUDED_SITES,
    },
    {
      for: { shelf: "people" as const },
      query: `${job} ${market} career advice from people in the job`,
      includeDomains: DISCUSSION_SITES,
    },
    {
      for: { shelf: "people" as const },
      query: `${job} ${market} professional community, network or meetup`,
      // Forums have the search above; this one is for the bodies and groups themselves.
      excludeDomains: [...KIT_EXCLUDED_SITES, "reddit.com"],
    },
  ].map((s) => ({ ...s, query: s.query.replace(/\s+/g, " ").trim().slice(0, 200) }));
}

/* ── Candidates ───────────────────────────────────────────────────────────── */

const isDiscussionSite = (site: string) =>
  DISCUSSION_SITES.some((d) => site === d || site.endsWith(`.${d}`));

/**
 * Every search's results, then the career library, then community posts
 * (Hacker News for tech jobs, Reddit where it answers), numbered once and
 * without repeats.
 */
export function kitCandidates(args: {
  searches: Array<{ for: KitSearchFor; results: WebResult[] }>;
  library: ResearchSnippet[];
  community: ResearchSnippet[];
  /** Links the learner has finished: never offered again. */
  done: Set<string>;
  perSearch?: number;
}): KitCandidate[] {
  const out: KitCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: Omit<KitCandidate, "id">) => {
    const key = normaliseUrl(c.url);
    // Only web pages: a community post's link is whatever someone submitted.
    if (!key || !/^https?:\/\//i.test(c.url) || seen.has(key) || args.done.has(key) || !c.title.trim()) return;
    seen.add(key);
    out.push({ ...c, id: `C${out.length + 1}` });
  };
  const perSearch = args.perSearch ?? 6;

  for (const s of args.searches) {
    for (const r of s.results.slice(0, perSearch)) {
      add({
        title: clip(withoutSiteName(r.title), 140),
        url: r.url,
        site: r.site || siteOf(r.url),
        snippet: clip(r.snippet, 240),
        ...(r.publishedDate && { publishedDate: r.publishedDate }),
        source: "web",
        foundFor: s.for,
      });
    }
  }
  for (const s of args.library.slice(0, 8)) {
    add({
      title: clip(s.sourceLabel, 140),
      url: s.sourceUrl,
      // A library document without its own address opens as a web search for its title.
      site: /duckduckgo\.com/.test(s.sourceUrl) ? "Career library" : siteOf(s.sourceUrl) || "Career library",
      snippet: clip(s.text, 240),
      source: "career-library",
      foundFor: { shelf: "guides" },
    });
  }
  for (const s of args.community.slice(0, 6)) {
    const site = siteOf(s.sourceUrl) || s.sourceLabel;
    const reddit = s.sourceLabel.startsWith("r/") || /reddit\.com/i.test(s.sourceUrl);
    // A Hacker News story links to what it shares, not to its thread: that's a page
    // like any other, found by a search for the job's interviews (or a forum post).
    const own = reddit || site === "news.ycombinator.com";
    add({
      title: clip(s.text, 140),
      url: s.sourceUrl,
      site,
      snippet: [own ? s.sourceLabel : `Shared on ${s.sourceLabel}`, s.stat].filter(Boolean).join(" · "),
      source: reddit ? "reddit" : own ? "hacker-news" : "web",
      foundFor: { shelf: own || isDiscussionSite(site) ? "people" : "interviews" },
    });
  }
  return out;
}

/** The heading a candidate sits under in the prompt. */
export function candidateGroup(c: KitCandidate, gaps: KitGap[]): string {
  if ("gap" in c.foundFor) return `For gap ${c.foundFor.gap}: ${gaps[c.foundFor.gap - 1]?.gap ?? ""}`.trim();
  return {
    official: "Professional bodies, standards and official guidance",
    guides: "CAREER LIBRARY — Faircopy's Australian career documents",
    interviews: "Interviews for this job",
    people: "People in the job: forums, threads, associations and communities",
  }[c.foundFor.shelf];
}

/* ── The coach's picks ────────────────────────────────────────────────────── */

/** The coach's kind for a pick, or the one its source suggests. */
function kindOf(raw: unknown, c: KitCandidate): KitKind {
  const k = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if ((KIT_KINDS as readonly string[]).includes(k)) return k as KitKind;
  if (c.source === "career-library") return "guide";
  if (c.source === "hacker-news" || c.source === "reddit" || isDiscussionSite(c.site)) return "discussion";
  return "guide";
}

function toPick(c: KitCandidate, why: string, kind: KitKind): KitPick {
  return {
    title: c.title,
    url: c.url,
    site: c.site,
    why,
    kind,
    source: c.source,
    ...(c.publishedDate && { publishedDate: c.publishedDate }),
  };
}

type Built = Pick<ResourceKit, "startWith" | "gaps" | "official" | "guides" | "interviews" | "people" | "watchSkill" | "tips">;

/**
 * The coach's answer as a kit: only real candidates, each used once (the first
 * place it's named wins, in page order), at most a few per section, and a tip
 * keeps a source only when it names a real candidate.
 *
 * `answered` says the answer had a kit's shape at all and `named` how many ids
 * it gave, so the tool can tell an answer it couldn't read (no shape, or ids
 * that match nothing) from the coach finding nothing good enough (an empty kit).
 */
export function applyKitPicks(
  candidates: KitCandidate[],
  gaps: KitGap[],
  raw: unknown,
): Built & { picked: number; named: number; answered: boolean } {
  const answer = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const answered =
    "startWith" in answer || Array.isArray(answer.gaps) || KIT_SHELVES.some((shelf) => Array.isArray(answer[shelf]));
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const used = new Set<string>();
  let picked = 0;
  let named = 0;

  const take = (p: unknown): KitPick | null => {
    const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    const id = idOf(o.id);
    if (id) named += 1;
    const c = byId.get(id);
    if (!c || used.has(id)) return null;
    used.add(id);
    picked += 1;
    const why = typeof o.why === "string" ? clip(withoutIds(o.why), 300) : "";
    return toPick(c, why, kindOf(o.kind, c));
  };
  const takeList = (list: unknown, max: number): KitPick[] => {
    const out: KitPick[] = [];
    for (const p of Array.isArray(list) ? list : []) {
      if (out.length === max) break;
      const pick = take(p);
      if (pick) out.push(pick);
    }
    return out;
  };

  const startWith = take(answer.startWith);
  const startFor = startWith && candidates.find((c) => c.url === startWith.url)?.foundFor;
  if (startWith && startFor && "gap" in startFor) startWith.forGap = startFor.gap;

  const gapPicks = new Map<number, KitPick[]>();
  for (const g of Array.isArray(answer.gaps) ? answer.gaps : []) {
    const n = Number((g as { gap?: unknown })?.gap);
    if (!Number.isInteger(n) || n < 1 || n > gaps.length || gapPicks.has(n)) continue;
    gapPicks.set(n, takeList((g as { picks?: unknown }).picks, PICKS_PER_GAP));
  }

  const shelves = Object.fromEntries(
    KIT_SHELVES.map((shelf) => [shelf, takeList(answer[shelf], SHELF_MAX[shelf])]),
  ) as Record<KitShelf, KitPick[]>;

  const tips: KitTip[] = [];
  for (const t of Array.isArray(answer.tips) ? answer.tips : []) {
    if (tips.length === MAX_TIPS) break;
    const text = typeof t?.tip === "string" ? clip(withoutIds(t.tip), 280) : "";
    if (!text) continue;
    const basis = byId.get(idOf(t?.basedOn));
    tips.push({ tip: text, source: basis ? { title: basis.title, url: basis.url, site: basis.site } : null });
  }

  const watch = typeof answer.watchSkill === "string" ? answer.watchSkill.replace(/["“”]/g, "").replace(/\s+/g, " ").trim() : "";

  return {
    startWith,
    gaps: gaps.map((g, i) => ({ ...g, picks: gapPicks.get(i + 1) ?? [] })),
    ...shelves,
    watchSkill: watch.length >= 2 && watch.length <= 60 ? watch : null,
    tips,
    picked,
    named,
    answered,
  };
}

/**
 * How much a kit holds: the coach's picks, then a fallback (the search order,
 * or the coach's own suggestions), then nothing. A refresh that comes back
 * with less than the saved kit doesn't replace it.
 */
export function kitRank(pickedBy: unknown): number {
  if (pickedBy === "coach") return 2;
  return pickedBy === "ranked" || pickedBy === "suggested" ? 1 : 0;
}

/**
 * When the coach couldn't review the kit: each search's first results, in the
 * search engine's order, with no "why". Better than an empty page, and the page
 * says how they were chosen.
 */
export function rankedKit(candidates: KitCandidate[], gaps: KitGap[]): Built {
  const used = new Set<string>();
  const first = (match: (c: KitCandidate) => boolean, n: number): KitPick[] =>
    candidates
      .filter((c) => !used.has(c.id) && match(c))
      .slice(0, n)
      .map((c) => {
        used.add(c.id);
        return toPick(c, "", kindOf(undefined, c));
      });
  const forShelf = (shelf: KitShelf) => (c: KitCandidate) => "shelf" in c.foundFor && c.foundFor.shelf === shelf;
  return {
    startWith: null,
    gaps: gaps.map((g, i) => ({ ...g, picks: first((c) => "gap" in c.foundFor && c.foundFor.gap === i + 1, 1) })),
    official: first(forShelf("official"), 2),
    guides: first(forShelf("guides"), 3),
    interviews: first(forShelf("interviews"), 2),
    people: first(forShelf("people"), 2),
    watchSkill: gaps.find((g) => g.skill)?.skill ?? null,
    tips: [],
  };
}

/** Every link in a kit, in page order. */
export function kitPicks(kit: Built): KitPick[] {
  return [
    ...(kit.startWith ? [kit.startWith] : []),
    ...kit.gaps.flatMap((g) => g.picks),
    ...KIT_SHELVES.flatMap((s) => kit[s]),
  ];
}

/* ── Text helpers ─────────────────────────────────────────────────────────── */

/** "c4", "[C4]" and " C4 " all name candidate C4. */
function idOf(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toUpperCase().replace(/^\[|\]$/g, "") : "";
}

const ID_LIST = String.raw`C\d{1,3}(?:\s*(?:,|/|&|and)\s*C\d{1,3})*`;
const BRACKETED_IDS = new RegExp(String.raw`\s*[([]\s*${ID_LIST}\s*[)\]]`, "g");
const NAMED_IDS = new RegExp(String.raw`\b(?:see\s+)?candidates?\s+${ID_LIST}\b`, "gi");

/**
 * The coach's line without candidate ids in it: "join a meetup (C37, C38)" →
 * "join a meetup". The page is linked from the id; the learner never sees ids.
 * Only bracketed or named ids go, so "C1 English" or "C++" are left alone.
 */
export function withoutIds(text: string): string {
  return text
    .replace(BRACKETED_IDS, "")
    .replace(NAMED_IDS, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const NEGATION = /^(?:no|not enough|lack of|lacking|limited|little|missing|weak|thin|low|few|insufficient|without)\s+/i;

/**
 * A page title without the site's name tacked on the end: "Deploying a
 * Full-Stack App on AWS - DEV Community" → "Deploying a Full-Stack App on AWS".
 * Only a short last part goes, and only when a real title is left, so "ACS - The
 * Professional Association for Australia's ICT sector" stays whole.
 */
export function withoutSiteName(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  const m = /^(.{24,}?)\s+[-|–—·]\s+([^-|–—·:]{2,32})$/.exec(clean);
  return m ? m[1]!.trim() : clean;
}

/** "No deployed project" → "deployed project": what the gap is about, not that it's missing. */
export function withoutNegation(gap: string): string {
  return gap.replace(/\s+/g, " ").trim().replace(NEGATION, "");
}

function firstSentence(s: string): string {
  return s.replace(/\s*\([^)]*\)/g, "").split(/(?<=[.!?;])\s/)[0]!.replace(/[.!?;:]+$/, "").trim();
}

function firstWords(s: string, n: number): string {
  return s.split(/\s+/).slice(0, n).join(" ");
}

function mentions(text: string, job: string): boolean {
  return text.toLowerCase().includes(job.toLowerCase());
}

export function clip(s: string, n: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > n ? `${clean.slice(0, n - 1)}…` : clean;
}
