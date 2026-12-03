/**
 * The shelf: Learning → Resources, under the gaps.
 *
 * What people in a job keep coming back to: its books, a course or two,
 * somewhere to practise, and the references they keep open. The web search
 * rarely finds these (it returns pages written to rank), so the coach names
 * them from what it knows, and nothing it names is trusted: a book has to be
 * in Open Library under that title and author, and anything else has to open
 * on a page whose title matches. What fails a check is dropped.
 *
 * The rules live here, with no network: how the coach's answer is read, when
 * a book or a page counts as the one it named, and how many of each it keeps.
 */

import { normaliseUrl } from "../context/resources.js";
import { clip, oneOf, PICK_COSTS, PICK_WHEN, type KitGap } from "./resource-kit.js";

export const SHELF_KINDS = ["book", "course", "practice", "docs"] as const;
export type ShelfKind = (typeof SHELF_KINDS)[number];

/** Most of each kind the shelf keeps: ten at most. */
export const SHELF_LIMITS: Record<ShelfKind, number> = { book: 4, course: 2, practice: 2, docs: 2 };

export type ShelfCost = (typeof PICK_COSTS)[number];
export type ShelfWhen = (typeof PICK_WHEN)[number];

/** One thing the coach named, before it's checked. */
export interface NamedItem {
  kind: ShelfKind;
  title: string;
  /** A book's authors; otherwise who runs or publishes it. */
  by: string;
  /** A book's own free edition (or ""); otherwise the page itself. */
  url: string;
  /** Why it's on this learner's shelf. */
  why: string;
  /** What they'll be able to do after it. */
  get: string;
  /** About how long it takes, in words. */
  effort: string;
  cost?: ShelfCost;
  when: ShelfWhen;
  /** Which part to start with or skip, when the coach is sure. */
  use?: string;
  /** The gaps (from 1) it also helps with. */
  forGaps: number[];
}

/** A checked item, as saved with the kit. */
export interface ShelfItem extends NamedItem {
  /**
   * open-library: the book is there under that title and author. link: its page
   * opened, with a matching title. search: the web search found a page with a
   * matching title on the site named (for sites that turn the checker away).
   */
  checked: "open-library" | "link" | "search";
  /** Books only, from Open Library. */
  book?: {
    /** Its Open Library page, which lists where to borrow it. */
    page: string;
    coverId?: number;
    /** The year it was first published. */
    year?: number;
    /** A free copy: the author's own online edition, or a public-domain scan. */
    freeCopy?: string;
    /** Its Dewey number, as a library prints it on the spine. */
    ddc?: string;
  };
}

/** What a book search returns for one work (Open Library's search fields). */
export interface BookRecord {
  key: string;
  title: string;
  subtitle?: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  ia?: string[];
  ebook_access?: string;
  ddc?: string[];
}

/* ── The coach's answer ───────────────────────────────────────────────────── */

const text = (raw: unknown, n: number): string => (typeof raw === "string" ? clip(raw, n) : "");

/**
 * The coach's answer as items to check: known kinds only, each with a title
 * and (except a book) an https link, no title twice, and at most a few of
 * each kind in the order the coach gave them.
 */
export function readShelf(raw: unknown, gapCount: number): NamedItem[] {
  const answer = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as { items?: unknown };
  const out: NamedItem[] = [];
  const seen = new Set<string>();
  const kept: Record<ShelfKind, number> = { book: 0, course: 0, practice: 0, docs: 0 };
  for (const entry of Array.isArray(answer.items) ? answer.items : []) {
    const o = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const kind = oneOf(o.kind, SHELF_KINDS);
    const title = text(o.title, 140);
    const key = titleWords(title).join(" ");
    if (!kind || !key || seen.has(key) || kept[kind] >= SHELF_LIMITS[kind]) continue;
    const rawUrl = typeof o.url === "string" ? o.url.trim() : "";
    const url = /^https:\/\/[^\s]+$/i.test(rawUrl) ? rawUrl : "";
    // Only a book can be checked without a link: Open Library finds it by name.
    if (kind !== "book" && !url) continue;
    const cost = oneOf(o.cost, PICK_COSTS);
    const use = text(o.use, 240);
    const forGaps = [...new Set((Array.isArray(o.forGaps) ? o.forGaps : []).map(Number))]
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= gapCount)
      .slice(0, 3);
    seen.add(key);
    kept[kind] += 1;
    out.push({
      kind,
      title,
      by: text(o.by, 120),
      url,
      why: text(o.why, 300),
      get: text(o.get, 160),
      effort: text(o.effort, 60),
      ...(cost && { cost }),
      when: oneOf(o.when, PICK_WHEN) ?? "next",
      ...(use && { use }),
      forGaps,
    });
  }
  return out;
}

/* ── Checks ───────────────────────────────────────────────────────────────── */

const SMALL_WORDS = new Set(["the", "a", "an", "of", "and", "for", "to", "in", "on", "with", "by", "at", "from", "your", "you"]);

/**
 * A title's words for comparing: lower case, "&" as "and", without accents,
 * possessives, punctuation or small words. "Potter & Perry's Fundamentals of
 * Nursing" → potter, perry, fundamentals, nursing. C++ and C# keep their marks.
 */
export function titleWords(s: string): string[] {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]s\b/g, "")
    .replace(/[^a-z0-9+#]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !SMALL_WORDS.has(w));
}

/** A book's title without its subtitle: "Eloquent JavaScript: A Modern Introduction" → "Eloquent JavaScript". */
export function mainTitle(title: string): string {
  return title.split(/\s*[:(]\s*|\s+[-–—]\s+/)[0]!.trim() || title.trim();
}

/** The surnames in a "by" line: "David Thomas and Andrew Hunt" → thomas, hunt. Editors' "(eds)" goes. */
export function surnames(by: string): string[] {
  return by
    .replace(/\((?:eds?|editors?)\.?\)|\beds?\.(?=\s|$)/gi, "")
    .split(/\s*(?:,|;|&|\band\b)\s*/i)
    .map((name) => titleWords(name).filter((w) => !/^(jr|sr|ii|iii|phd|md|rn)$/.test(w)).at(-1) ?? "")
    .filter(Boolean);
}

/**
 * Whether a book search's record is the book the coach named: every word of
 * its main title is in the record's title, and one of its authors is too.
 */
export function bookMatches(named: Pick<NamedItem, "title" | "by">, record: BookRecord): boolean {
  const want = titleWords(mainTitle(named.title));
  const have = new Set(titleWords(`${record.title} ${record.subtitle ?? ""}`));
  if (!want.length || !want.every((w) => have.has(w))) return false;
  const authors = new Set((record.author_name ?? []).flatMap((a) => titleWords(a)));
  return surnames(named.by).some((s) => authors.has(s));
}

/** Words that describe a site rather than name it. */
const DESCRIBING_WORDS = new Set(["official", "documentation", "website", "site", "homepage", "online", "portal"]);

/**
 * Whether a page's title says it's the thing the coach named: most of the
 * words of its name are in it. Who runs it doesn't count: a made-up course
 * credited to a real body would pass on the body's front page (seen in the
 * 2026-12-03 trial: an "ISBAR Handover Simulator" on the Australian College
 * of Nursing's home page). A login wall, a challenge page or "Not found"
 * names nothing.
 */
export function pageMatches(named: Pick<NamedItem, "title">, pageTitle: string): boolean {
  const page = new Set(titleWords(pageTitle));
  // "React official documentation" is react.dev, whose title is "React".
  const name = [...new Set(titleWords(named.title).filter((w) => !DESCRIBING_WORDS.has(w)))];
  if (!page.size || !name.length) return false;
  // A name the site writes as one word: "Safe Medicate" on "… | safeMedicate".
  const joined = name.join("");
  if (name.length > 1 && joined.length >= 6 && page.has(joined)) return true;
  return name.filter((w) => page.has(w)).length / name.length >= 0.6;
}

/** Open Library's work keys look like /works/OL45804W; anything else isn't linked. */
const WORK_KEY = /^\/works\/OL\d+W$/;

/**
 * The checked book, from the first record that matches: its Open Library page
 * (where to borrow it), cover, year and Dewey number, and a free copy when
 * there is one (the author's own edition, checked by the caller, before a
 * public-domain scan). Free only with a free copy to link to.
 */
export function shelvedBook(item: NamedItem, records: BookRecord[], ownCopy?: string): ShelfItem | null {
  const record = records.find((r) => WORK_KEY.test(r.key) && bookMatches(item, r));
  if (!record) return null;
  const ia = record.ia?.[0];
  const scan = record.ebook_access === "public" && ia && /^[\w.-]+$/.test(ia) ? `https://archive.org/details/${ia}` : undefined;
  const freeCopy = ownCopy ?? scan;
  const page = `https://openlibrary.org${record.key}`;
  const ddc = record.ddc?.find((d) => /^\d{3}(?:\.\d+)?$/.test(d));
  const cost: ShelfCost = freeCopy ? "free" : !item.cost || item.cost === "free" ? "paid" : item.cost;
  return {
    ...item,
    url: freeCopy ?? page,
    cost,
    checked: "open-library",
    book: {
      page,
      ...(Number.isInteger(record.cover_i) && record.cover_i! > 0 && { coverId: record.cover_i }),
      ...(Number.isInteger(record.first_publish_year) && { year: record.first_publish_year }),
      ...(freeCopy && { freeCopy }),
      ...(ddc && { ddc: ddc.slice(0, 7) }),
    },
  };
}

/* ── A refresh that came back without one ────────────────────────────────── */

const CHECKS = ["open-library", "link", "search"] as const;
const https = (u: unknown): u is string => typeof u === "string" && /^https:\/\/\S+$/i.test(u);

/** Whether a saved kit's gaps are these: the same ones, in the same order. */
export function sameGaps(saved: unknown, gaps: KitGap[]): boolean {
  const list = Array.isArray(saved) ? saved : [];
  return list.length === gaps.length && list.every((g, i) => (g as { gap?: unknown })?.gap === gaps[i]!.gap);
}

/**
 * The shelf a refresh keeps when its own came back empty (the coach's call
 * failed, or Open Library was down so no book passed): the saved one, as far
 * as it still reads as a shelf, without links the learner has finished since.
 * Every item on it was checked when it was saved. Its gap stickers stay only
 * when the gaps are the same ones; otherwise their numbers would point at
 * different gaps.
 */
export function carriedShelf(saved: unknown, done: Set<string>, keepGaps: boolean): ShelfItem[] {
  const out: ShelfItem[] = [];
  const text = (v: unknown, n: number) => (typeof v === "string" ? clip(v, n) : "");
  for (const raw of Array.isArray(saved) ? saved : []) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const kind = oneOf(o.kind, SHELF_KINDS);
    const title = text(o.title, 140);
    if (!kind || !title || !https(o.url) || done.has(normaliseUrl(o.url) ?? "")) continue;
    const cost = oneOf(o.cost, PICK_COSTS);
    const use = text(o.use, 240);
    const b = (o.book && typeof o.book === "object" ? o.book : null) as Record<string, unknown> | null;
    out.push({
      kind,
      title,
      by: text(o.by, 120),
      url: o.url,
      why: text(o.why, 300),
      get: text(o.get, 160),
      effort: text(o.effort, 60),
      ...(cost && { cost }),
      when: oneOf(o.when, PICK_WHEN) ?? "next",
      ...(use && { use }),
      forGaps: keepGaps && Array.isArray(o.forGaps) ? o.forGaps.filter((n): n is number => Number.isInteger(n)).slice(0, 3) : [],
      checked: oneOf(o.checked, CHECKS) ?? "link",
      ...(b &&
        https(b.page) && {
          book: {
            page: b.page,
            ...(Number.isInteger(b.coverId) && (b.coverId as number) > 0 && { coverId: b.coverId as number }),
            ...(Number.isInteger(b.year) && { year: b.year as number }),
            ...(https(b.freeCopy) && { freeCopy: b.freeCopy }),
            ...(typeof b.ddc === "string" && /^\d{3}(?:\.\d+)?$/.test(b.ddc) && { ddc: b.ddc }),
          },
        }),
    });
    if (out.length === 10) break;
  }
  return out;
}
