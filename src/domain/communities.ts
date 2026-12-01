/**
 * Grow → Networking → Groups to join: the Facebook groups, subreddits and
 * LinkedIn groups where people in one learner's job talk, in their city
 * first, then across Australia.
 *
 * Rules only, no network: which searches a build runs, which links are a
 * group's own page (and which subreddit a thread is in), what a result's own
 * text says about a group's size and where it's for, and how the coach's
 * picks become the page. As with events, nothing here is fetched: Facebook's,
 * Reddit's and LinkedIn's terms forbid it, and the search's own text is enough
 * to name and link a group. The page adds each site's own search for the job
 * (the site builds those links), so the section is never empty.
 */

import type { WebResult } from "../adapters/web-search/port.js";
import { AU_CITIES, mentions, OVERSEAS } from "./networking.js";
import { clip, withoutIds } from "./resource-kit.js";

/* ── Shapes ───────────────────────────────────────────────────────────────── */

export const COMMUNITIES_MAX = 8;
/** Threads shown under a subreddit: a taste of what's asked there. */
export const THREADS_MAX = 2;
/** The most candidates the coach is shown. */
const CANDIDATES_MAX = 30;

export const PLATFORMS = ["facebook", "reddit", "linkedin"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** Who a group is for, as its own name and text say: the learner's city, their state, Australia, or it doesn't say. */
export type Reach = "city" | "state" | "australia" | "anywhere";

export interface Thread {
  /** As posted. */
  title: string;
  url: string;
}

export interface NetCommunity {
  name: string;
  /** The group's own page. */
  url: string;
  platform: Platform;
  reach: Reach;
  /** As the search result says it, e.g. "4.7K members". Never the coach's. */
  members?: string;
  /** Facebook says whether a group is private or public. */
  access?: "private" | "public";
  why: string;
  /** The search's passage from the group's own page, word for word (clipped). */
  about?: string;
  /** A subreddit's threads that the searches turned up. */
  threads?: Thread[];
}

export interface Communities {
  field: string;
  /** The city it was built for, or "Online". */
  city: string;
  groups: NetCommunity[];
  pickedBy: "coach" | "ranked" | "none";
  /** Why it's thin or unreviewed, for the page to say. */
  reason?: string;
  builtAt: string;
}

/* ── Searches ─────────────────────────────────────────────────────────────── */

export interface CommunitySearch {
  platform: Platform;
  query: string;
  includeDomains: string[];
}

const SITES: Record<Platform, string[]> = {
  facebook: ["facebook.com"],
  reddit: ["reddit.com"],
  linkedin: ["linkedin.com"],
};

/**
 * A build's searches, each on one site: Facebook groups and Reddit threads in
 * the city, then Facebook, Reddit and LinkedIn across Australia. The
 * Australian ones don't name the city, so everyone going for the job shares
 * them for a day (tools/web-cache).
 */
export function communitySearches(a: { field: string; city: string }): CommunitySearch[] {
  const job = a.field.trim();
  const local: CommunitySearch[] = /^online$/i.test(a.city)
    ? []
    : [
        { platform: "facebook", query: `${job} ${a.city} group`, includeDomains: SITES.facebook },
        { platform: "reddit", query: `${job} ${a.city}`, includeDomains: SITES.reddit },
      ];
  const national: CommunitySearch[] = [
    { platform: "facebook", query: `${job} Australia group`, includeDomains: SITES.facebook },
    { platform: "reddit", query: `${job} Australia`, includeDomains: SITES.reddit },
    { platform: "linkedin", query: `${job} Australia group`, includeDomains: SITES.linkedin },
  ];
  return [...local, ...national].map((s) => ({ ...s, query: s.query.replace(/\s+/g, " ").trim().slice(0, 200) }));
}

/* ── Which group a link is ────────────────────────────────────────────────── */

export interface CommunityRef {
  platform: Platform;
  /** One per group, e.g. "reddit/adelaide". */
  key: string;
  /** The group's own page. */
  url: string;
  /** A subreddit's name as the link spells it. */
  sub?: string;
  /** The link is a thread in the group rather than the group's page. */
  thread: boolean;
}

const HOSTS: Array<[string, Platform]> = [
  ["facebook.com", "facebook"],
  ["reddit.com", "reddit"],
  ["linkedin.com", "linkedin"],
];

/** Facebook's own pages under /groups/, which aren't a group. */
const FB_OWN = new Set(["discover", "feed", "joins", "search", "create", "your_groups", "notifications", "category", "explore"]);

/**
 * The group a link belongs to, or null. A Facebook or LinkedIn group counts
 * only by its own page (or its About): a post's title is the post, not the
 * group. A Reddit thread counts for its subreddit, which the link names.
 */
export function communityOf(link: string): CommunityRef | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  const platform = HOSTS.find(([base]) => host === base || host.endsWith(`.${base}`))?.[1];
  if (!platform) return null;
  const [first = "", id = "", ...rest] = u.pathname.split("/").filter(Boolean);
  const onlyAbout = (allowed: RegExp) => rest.length === 0 || (rest.length === 1 && allowed.test(rest[0]!));

  if (platform === "facebook") {
    if (first.toLowerCase() !== "groups" || !/^[A-Za-z0-9][\w.]{1,99}$/.test(id) || FB_OWN.has(id.toLowerCase())) return null;
    if (!onlyAbout(/^about$/i)) return null;
    return { platform, key: `facebook/${id.toLowerCase()}`, url: `https://www.facebook.com/groups/${id}/`, thread: false };
  }
  if (platform === "reddit") {
    if (first.toLowerCase() !== "r" || !/^[A-Za-z0-9_]{2,21}$/.test(id)) return null;
    const thread = rest[0]?.toLowerCase() === "comments" && Boolean(rest[1]);
    if (rest.length > 0 && !thread) return null;
    return { platform, key: `reddit/${id.toLowerCase()}`, url: `https://www.reddit.com/r/${id}/`, sub: id, thread };
  }
  // LinkedIn: /groups/1234567/, or an older /groups/Some-Name-1234567/.
  const num = /^(?:[\w-]+-)?(\d{3,12})$/.exec(id)?.[1];
  if (first.toLowerCase() !== "groups" || !num || !onlyAbout(/^(about|profile)$/i)) return null;
  return { platform, key: `linkedin/${num}`, url: `https://www.linkedin.com/groups/${num}/`, thread: false };
}

/* ── What a result says ───────────────────────────────────────────────────── */

/** A page title that's a sign-in wall, not a group's name. */
const NOT_A_NAME = /^(?:facebook|linkedin|reddit|log ?in|log into|sign ?(?:in|up)|join (?:facebook|linkedin))\b/i;

/** A group's name from its page title: "(2) Adelaide Nurses Network | Facebook" → "Adelaide Nurses Network". */
export function groupName(title: string, platform: Platform): string {
  let t = title.replace(/\s+/g, " ").trim().replace(/^\(\d+\+?\)\s*/, "");
  if (platform === "facebook") t = t.replace(/\s*[|·–—-]\s*Facebook\s*$/i, "");
  if (platform === "linkedin") {
    t = t
      .replace(/\s*\|\s*Groups\s*\|\s*LinkedIn\s*$/i, "")
      .replace(/\s*[|·–—-]\s*LinkedIn\s*$/i, "")
      .replace(/^LinkedIn group:?\s*/i, "");
  }
  t = t.trim();
  return NOT_A_NAME.test(t) ? "" : clip(t, 120);
}

/** Reddit's own title for a page it wouldn't show the search engine. */
const NOT_A_THREAD = /^reddit\b|dive into anything/i;

/** A Reddit thread's title as posted: "Grad programs? : r/Adelaide" → "Grad programs?". */
export function threadTitle(title: string): string {
  return clip(
    title
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^r\/\w+ on Reddit:\s*/i, "")
      .replace(/\s*[|·–—-]\s*Reddit\s*$/i, "")
      .replace(/\s*[:|·–—-]\s*r\/\w+\s*$/i, ""),
    140,
  );
}

/** "r/Adelaide", spelt as the result's own text spells it where it does, else as the link does. */
function subName(sub: string, text: string): string {
  const m = new RegExp(String.raw`\br/(${sub})\b`, "i").exec(text);
  return `r/${m ? m[1] : sub}`;
}

const MEMBERS = /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?\s?[KkMm]?)\+?\s+(?:members|subscribers)\b/;

/** "Private group · 4.7K members" → "4.7K members", or undefined when the text doesn't say. */
export function membersOf(text: string): string | undefined {
  const m = MEMBERS.exec(text);
  return m ? `${m[1]!.replace(/\s/g, "").replace(/[km]$/, (x) => x.toUpperCase())} members` : undefined;
}

function accessOf(text: string): "private" | "public" | undefined {
  const m = /\b(private|public) group\b/i.exec(text);
  return m ? (m[1]!.toLowerCase() as "private" | "public") : undefined;
}

const STATES: Record<string, RegExp> = {
  NSW: /\b(?:New South Wales|NSW)\b/i,
  VIC: /\b(?:Victorian?|VIC)\b/,
  QLD: /\b(?:Queensland(?:er)?|QLD)\b/i,
  WA: /\bWestern Australian?\b/i,
  SA: /\bSouth Australian?\b/i,
  TAS: /\b(?:Tasmanian?|TAS)\b/,
  NT: /\bNorthern Territory\b/i,
  ACT: /\bAustralian Capital Territory\b/i,
};
/** Short forms that are only the learner's own state when they appear: "SA" or "ACT" alone is too often something else. */
const STATE_SHORT: Record<string, RegExp> = { WA: /\bWA\b/, SA: /\bSA\b/, NT: /\bNT\b/, ACT: /\bACT\b/ };

/**
 * Who a group is for, from its own name and text: the learner's city, their
 * state, Australia, or it doesn't say ("anywhere"). "elsewhere" is a group
 * for another city or state, or overseas: never near. A group that says it's
 * Australian is kept even when it names other cities ("from Sydney to
 * Perth"); the coach leaves out one that's really for one of them.
 */
export function reachOf(text: string, city: string, state?: string): Reach | "elsewhere" {
  const online = /^online$/i.test(city);
  if (!online && mentions(text, city)) return "city";
  if (state && (STATES[state]?.test(text) || STATE_SHORT[state]?.test(text))) return "state";
  if (/\b(?:australia|australian|aussies?|oz)\b/i.test(text)) return "australia";
  const others = [...AU_CITIES.map((c) => c.name), ...OVERSEAS].filter((n) => n.toLowerCase() !== city.toLowerCase());
  if (others.some((n) => mentions(text, n))) return "elsewhere";
  if (Object.entries(STATES).some(([s, re]) => s !== state && re.test(text))) return "elsewhere";
  return "anywhere";
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

const STATE_NAMES: Record<string, string> = {
  NSW: "New South Wales",
  VIC: "Victoria",
  QLD: "Queensland",
  WA: "Western Australia",
  SA: "South Australia",
  TAS: "Tasmania",
  NT: "Northern Territory",
  ACT: "Australian Capital Territory",
};

/** The same for a subreddit, from its name alone: a thread's text is about the thread, not the subreddit. */
export function subReach(sub: string, city: string, state?: string): Reach | "elsewhere" {
  const s = squash(sub);
  if (!/^online$/i.test(city) && s.startsWith(squash(city))) return "city";
  if (AU_CITIES.some((c) => squash(c.name) !== squash(city) && s.startsWith(squash(c.name)))) return "elsewhere";
  const named = Object.keys(STATE_NAMES).find((k) => s.includes(squash(STATE_NAMES[k]!)));
  if (named) return named === state ? "state" : "elsewhere";
  return /australia|aussie/i.test(sub) || /^(?:Aus|Oz)[A-Z]/.test(sub) ? "australia" : "anywhere";
}

/* ── Candidates ───────────────────────────────────────────────────────────── */

export interface CommunityCandidate {
  id: string;
  platform: Platform;
  name: string;
  url: string;
  reach: Reach;
  members?: string;
  access?: "private" | "public";
  /** The passage from the group's own page, short, for the prompt. */
  snippet: string;
  /** The same passage, longer, for the page to show as the group's own words. */
  about: string;
  threads: Thread[];
}

/** A thread's link without its tracking: the path is the thread. */
const bareLink = (url: string) => {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
};

/**
 * Every search's groups, one candidate per group, numbered once. A subreddit
 * gathers the threads found in it. A result that reads as for another city,
 * state or country, or that has no name (a sign-in wall), adds nothing, but
 * another result for the same group still can.
 */
export function communityCandidates(a: {
  searches: Array<{ results: WebResult[] }>;
  city: string;
  state?: string;
  perSearch?: number;
}): CommunityCandidate[] {
  const byKey = new Map<string, Omit<CommunityCandidate, "id">>();
  for (const s of a.searches) {
    for (const r of s.results.slice(0, a.perSearch ?? 10)) {
      const ref = communityOf(r.url);
      const title = r.title?.replace(/\s+/g, " ").trim();
      if (!ref || !title) continue;
      const text = `${title} ${r.snippet ?? ""}`;
      let c = byKey.get(ref.key);
      if (!c) {
        const reach = ref.sub ? subReach(ref.sub, a.city, a.state) : reachOf(text, a.city, a.state);
        const name = ref.sub ? subName(ref.sub, text) : groupName(title, ref.platform);
        if (reach === "elsewhere" || !name) continue;
        c = { platform: ref.platform, name, url: ref.url, reach, snippet: "", about: "", threads: [] };
        byKey.set(ref.key, c);
      }
      if (ref.thread) {
        const posted = threadTitle(title);
        const link = bareLink(r.url);
        if (c.threads.length < THREADS_MAX && posted.length >= 8 && !NOT_A_THREAD.test(posted) && !c.threads.some((t) => t.url === link)) {
          c.threads.push({ title: posted, url: link });
        }
      } else if (!c.about && r.snippet?.trim()) {
        c.snippet = clip(r.snippet, 240);
        c.about = clip(r.snippet, 420);
        const members = membersOf(text);
        const access = accessOf(text);
        if (members) c.members = members;
        if (access) c.access = access;
        if (ref.sub) c.name = subName(ref.sub, text);
      }
    }
  }
  return [...byKey.values()]
    .slice(0, CANDIDATES_MAX)
    .map((c, i) => ({ id: `C${i + 1}`, ...c }));
}

/** How the prompt says who a group is for. */
export function reachLabel(reach: Reach, city: string, state?: string): string {
  return {
    city: `for ${city}`,
    state: `for ${state ?? "the state"}`,
    australia: "Australia-wide",
    anywhere: "doesn't say where",
  }[reach];
}

/* ── The coach's picks ────────────────────────────────────────────────────── */

const idOf = (raw: unknown) => (typeof raw === "string" ? raw.trim().toUpperCase().replace(/^\[|\]$/g, "") : "");

/** The coach's line without its own ids: bracketed ones removed, any left in a sentence replaced by the group's name. */
function withGroupNames(text: string, byId: Map<string, CommunityCandidate>): string {
  return withoutIds(text).replace(/\bC(\d{1,3})\b/g, (m, n: string) => byId.get(`C${n}`)?.name ?? m);
}

const toCommunity = (c: CommunityCandidate, why: string): NetCommunity => ({
  name: c.name,
  url: c.url,
  platform: c.platform,
  reach: c.reach,
  ...(c.members && { members: c.members }),
  ...(c.access && { access: c.access }),
  why,
  ...(c.about && { about: c.about }),
  ...(c.threads.length > 0 && { threads: c.threads }),
});

/**
 * The coach's answer as the page: each candidate once, in the coach's order,
 * at most COMMUNITIES_MAX. `answered` and `named` tell an answer that couldn't
 * be read from an empty one, as for Networking's events.
 */
export function applyCommunityPicks(
  candidates: CommunityCandidate[],
  raw: unknown,
): { groups: NetCommunity[]; picked: number; named: number; answered: boolean } {
  const answer = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(answer.picks) ? answer.picks : Array.isArray(answer.groups) ? answer.groups : null;
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const used = new Set<string>();
  const groups: NetCommunity[] = [];
  let named = 0;
  for (const p of list ?? []) {
    const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    const id = idOf(o.id);
    if (id) named += 1;
    const c = byId.get(id);
    if (!c || used.has(id) || groups.length === COMMUNITIES_MAX) continue;
    used.add(id);
    groups.push(toCommunity(c, typeof o.why === "string" ? clip(withGroupNames(o.why, byId), 300) : ""));
  }
  return { groups, picked: used.size, named, answered: list !== null };
}

const NEAREST: Reach[] = ["city", "state", "australia", "anywhere"];

/** When the coach couldn't pick: the nearest first, then in the searches' order. */
export function rankedCommunities(candidates: CommunityCandidate[]): NetCommunity[] {
  return [...candidates]
    .sort((a, b) => NEAREST.indexOf(a.reach) - NEAREST.indexOf(b.reach))
    .slice(0, 6)
    .map((c) => toCommunity(c, ""));
}
