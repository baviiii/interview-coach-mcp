/**
 * Grow → Networking: one learner's events and groups for their job, near them.
 *
 * Rules only, no network: which searches a build runs, how a result's date and
 * place are read from its own text, which results the coach may see, and how
 * its picks become the page.
 *
 * The web search finds pages, not events. So an event is only "coming up" when
 * its title or the search passage states a date that can be read (and hasn't
 * passed), and only "near you" when it names the city or says it's online.
 * Code decides both, never the model. Event pages are never fetched: Meetup's
 * and Eventbrite's terms forbid it, and the search's own text is enough to
 * credit and link. Listing pages (a site's search results) are left out: the
 * page links to each site's own live search instead (`browseLinks`).
 */

import { siteOf, type WebResult } from "../adapters/web-search/port.js";
import { normaliseUrl } from "../context/resources.js";
import { clip, KIT_EXCLUDED_SITES, withoutIds, withoutSiteName } from "./resource-kit.js";

/* ── Shapes ───────────────────────────────────────────────────────────────── */

export const EVENTS_MAX = 8;
export const ONLINE_MAX = 4;
export const GROUPS_MAX = 6;
export const NET_TIPS_MAX = 3;

export const EVENT_KINDS = ["meetup", "networking", "workshop", "talk", "conference", "careers", "social"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const GROUP_KINDS = ["professional body", "meetup group", "community", "union", "network"] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];

/** When an event is, read from its own text. */
export interface EventWhen {
  /** The first day, YYYY-MM-DD; the 1st for a month-only date. */
  date: string;
  precision: "day" | "month";
  /** "Sat 12 Dec", "Tue 2 Feb 2027", "January 2027". */
  label: string;
  /** As written, e.g. "6:00 pm" or "6–8 pm": shown, never turned into a time. */
  time?: string;
}

export type Place = "city" | "online" | "elsewhere" | "unknown";

export interface NetEvent {
  title: string;
  url: string;
  site: string;
  when: EventWhen;
  online: boolean;
  kind: EventKind;
  why: string;
  /** The search's passage from the page, word for word (clipped): what the listing itself says. */
  about?: string;
}

export interface NetGroup {
  name: string;
  url: string;
  site: string;
  kind: GroupKind;
  why: string;
  /** As for an event: the page's own words. */
  about?: string;
}

export interface NetTip {
  tip: string;
  source: { title: string; url: string; site: string } | null;
}

/** A site's own live search, for the job near the learner. */
export interface NetLink {
  name: string;
  url: string;
  note: string;
}

export interface Networking {
  field: string;
  /** The city it was built for, or "Online". */
  city: string;
  events: NetEvent[];
  online: NetEvent[];
  groups: NetGroup[];
  browse: NetLink[];
  tips: NetTip[];
  gapsFrom: "guidance" | "skills" | "none";
  pickedBy: "coach" | "ranked" | "none";
  /** Why it's thin or unreviewed, for the page to say. */
  reason?: string;
  builtAt: string;
}

/* ── Places ───────────────────────────────────────────────────────────────── */

/**
 * Australian cities a learner might live near, with their state: to read a
 * profile's location, to tell an event in another city from one here, and for
 * the sites' city pages.
 */
export const AU_CITIES: ReadonlyArray<{ name: string; state: string }> = [
  { name: "Sydney", state: "NSW" },
  { name: "Melbourne", state: "VIC" },
  { name: "Brisbane", state: "QLD" },
  { name: "Perth", state: "WA" },
  { name: "Adelaide", state: "SA" },
  { name: "Canberra", state: "ACT" },
  { name: "Hobart", state: "TAS" },
  { name: "Darwin", state: "NT" },
  { name: "Gold Coast", state: "QLD" },
  { name: "Sunshine Coast", state: "QLD" },
  { name: "Newcastle", state: "NSW" },
  { name: "Central Coast", state: "NSW" },
  { name: "Wollongong", state: "NSW" },
  { name: "Geelong", state: "VIC" },
  { name: "Ballarat", state: "VIC" },
  { name: "Bendigo", state: "VIC" },
  { name: "Townsville", state: "QLD" },
  { name: "Cairns", state: "QLD" },
  { name: "Toowoomba", state: "QLD" },
  { name: "Mackay", state: "QLD" },
  { name: "Rockhampton", state: "QLD" },
  { name: "Bundaberg", state: "QLD" },
  { name: "Launceston", state: "TAS" },
  { name: "Albury", state: "NSW" },
  { name: "Wagga Wagga", state: "NSW" },
  { name: "Dubbo", state: "NSW" },
  { name: "Tamworth", state: "NSW" },
  { name: "Port Macquarie", state: "NSW" },
  { name: "Coffs Harbour", state: "NSW" },
  { name: "Shepparton", state: "VIC" },
  { name: "Mildura", state: "VIC" },
  { name: "Warrnambool", state: "VIC" },
  { name: "Horsham", state: "VIC" },
  { name: "Mount Gambier", state: "SA" },
  { name: "Bunbury", state: "WA" },
  { name: "Mandurah", state: "WA" },
  { name: "Geraldton", state: "WA" },
  { name: "Kalgoorlie", state: "WA" },
  { name: "Alice Springs", state: "NT" },
];

/** Cities overseas that turn up in Australian searches: an event there is never near. */
export const OVERSEAS = ["London", "New York", "San Francisco", "Singapore", "Auckland", "Wellington", "Toronto", "Dubai", "Bangalore"];

/** Humanitix and Luma have a page per city for these (checked 2026-11-29). */
const HUMANITIX_CITIES = new Set([
  "Canberra", "Central Coast", "Newcastle", "Sydney", "Wollongong", "Darwin", "Brisbane", "Cairns", "Gold Coast",
  "Sunshine Coast", "Toowoomba", "Townsville", "Adelaide", "Hobart", "Ballarat", "Geelong", "Melbourne", "Perth",
]);
const LUMA_CITIES = new Set(["Sydney", "Melbourne", "Brisbane", "Adelaide", "Perth", "Darwin"]);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const mentions = (text: string, name: string) => new RegExp(`\\b${escapeRe(name)}\\b`, "i").test(text);

/** The Australian city in a profile's location ("Sydney NSW", "Melbourne, VIC 3000"), or null ("Remote"). */
export function cityOf(raw: string | null | undefined): { name: string; state: string } | null {
  if (!raw) return null;
  return AU_CITIES.find((c) => mentions(raw, c.name)) ?? null;
}

/**
 * A webinar, a stream, or an event that says it's online: nothing to travel to.
 * Not "online" alone: an event in a hall still says "book online".
 */
const ONLINE =
  /\b(webinars?|zoom|livestream(?:ed)?|live[- ]stream(?:ed)?|(?:ms|microsoft) teams|virtual (?:event|meetup|session|workshop|conference|networking)|online (?:event|meetup|session|workshop|webinar|conference|networking|talk|only)|(?:held|hosted|join(?: us)?|live|attend) online|\(online\))(?![\w-])/i;

/** Where a result says it is: this city, online, another city, or it doesn't say. */
export function placeOf(text: string, city: string): Place {
  if (mentions(text, city)) return "city";
  if (ONLINE.test(text)) return "online";
  const elsewhere = [...AU_CITIES.map((c) => c.name), ...OVERSEAS].some(
    (name) => name.toLowerCase() !== city.toLowerCase() && mentions(text, name),
  );
  return elsewhere ? "elsewhere" : "unknown";
}

/* ── Dates ────────────────────────────────────────────────────────────────── */

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const WEEKDAY = String.raw`(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)`;
const ORD = String.raw`(?:st|nd|rd|th)?`;
const UNTIL = String.raw`(?:\s*(?:-|–|—|to)\s*\d{1,2}${ORD})?`;
/** Before a number, what makes it something other than a day: a price, a floor, an age. */
const NOT_A_DAY = String.raw`(?<![$€£#.\d]|\b(?:level|lvl|floor|suite|room|unit|gate|stage|table|ages?|aged|grade|years?)\s)`;
/** A day or a run of days, then a month and a year: "4–5 December 2026" (weekday, day, last day, month, year). */
const DMY = new RegExp(
  String.raw`\b(?:${WEEKDAY},?\s+)?${NOT_A_DAY}(\d{1,2})${ORD}(?:\s*(?:-|–|—|to)\s*(\d{1,2})${ORD})?\s+(?:of\s+)?${MONTH}\.?,?\s+(20\d{2})\b`,
  "i",
);
/** The words before a page's own date, when it was posted or changed rather than when the event is. */
const PAGE_DATE = /\b(?:updated|posted|published|modified|created|edited)\b[^.]{0,20}$/i;

const monthIndex = (m: string) => MONTH_NAMES.findIndex((n) => n.toLowerCase().startsWith(m.slice(0, 3).toLowerCase()));
const dayIndex = (d: string) => DAY_NAMES.findIndex((n) => n.toLowerCase() === d.slice(0, 3).toLowerCase());

/** A real calendar day as YYYY-MM-DD, or null (31 June, 30 February). */
function ymd(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}
const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Today in Australia (Sydney's day: the other states are at most a few hours behind). */
export function auToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function dayLabel(iso: string, today: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const base = `${DAY_NAMES[weekdayOf(iso)]} ${d} ${MONTH_NAMES[m - 1]!.slice(0, 3)}`;
  return y === Number(today.slice(0, 4)) ? base : `${base} ${y}`;
}

// "6:30 pm" or the Australian "6.30pm"; a 24-hour time only with a colon, so "$12.30" isn't one.
const TIME = new RegExp(
  [
    String.raw`\b\d{1,2}(?:[:.][0-5]\d)?\s*(?:am|pm)?\s*(?:-|–|to)\s*\d{1,2}(?:[:.][0-5]\d)?\s*(?:am|pm)\b`,
    String.raw`\b\d{1,2}(?:[:.][0-5]\d)?\s*(?:am|pm)\b`,
    String.raw`\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:-|–)\s*(?:[01]?\d|2[0-3]):[0-5]\d)?\b`,
  ].join("|"),
  "i",
);

/** A time zone written after a time: kept, so "12:00 pm US Central" isn't read as Sydney's noon. */
const ZONE = /^\s*(AEDT|AEST|ACDT|ACST|AWST|NZDT|NZST|UTC|GMT|BST|CET|IST|SGT|US (?:Central|Eastern|Pacific|Mountain)|PST|PDT|EST|EDT|CST|CDT)\b/i;

/** The first time an event's text gives, as written but tidied: "6:00 pm", "6–8 pm", "12:00 pm US Central". */
function timeOf(text: string): string | undefined {
  const m = TIME.exec(text);
  if (!m) return undefined;
  const time = m[0]
    .toLowerCase()
    .replace(/(\d)\.(\d\d)/g, "$1:$2")
    .replace(/\s*(?:-|–|to)\s*/, "–")
    .replace(/\s*(am|pm)/g, " $1")
    .trim();
  const zone = ZONE.exec(text.slice(m.index + m[0].length))?.[1];
  return zone ? `${time} ${/^us /i.test(zone) ? `US ${zone.slice(3)}` : zone.toUpperCase()}` : time;
}

/** "DevFest Extended, Tue, 1 Dec 2026, 5:30 pm" → "DevFest Extended": the page shows the date beside it. */
export function withoutTrailingDate(title: string): string {
  const cut = title.replace(
    new RegExp(String.raw`[,·|–—-]\s*(?:${WEEKDAY},?\s+)?(?:\d{1,2}${ORD}\s+${MONTH}|${MONTH}\.?\s+\d{1,2}${ORD}),?\s+20\d{2}(?:,?\s+(?:${TIME.source}))?\s*$`, "i"),
    "",
  );
  return cut.trim().length >= 3 ? cut.trim() : title;
}

/**
 * When an event is, from its title and the search's passage, or null.
 *
 * Takes, in this order: a written date ("Thu 12 December 2026", "4–5 Dec
 * 2026", "Dec 15-16, 2026", "12/12/2026" read as day/month), a weekday and
 * date without a year ("Thursday, December 12": the year is the one, from last
 * year to next, whose calendar puts that date on that weekday), a machine date
 * ("2026-12-12", unless it's when the page was posted or updated), or a month
 * and year ("March 2026"). A stated weekday that doesn't fit its date means
 * the text was misread, so nothing is taken from it. A number that's a price,
 * a floor or an age ("$20 – 10 Dec", "Level 3 - 10 Dec") isn't a day.
 */
export function eventWhen(text: string, today: string): EventWhen | null {
  const t = text.replace(/\s+/g, " ");
  const time = timeOf(t);
  const day = (iso: string | null, weekday?: string): EventWhen | null => {
    if (!iso) return null;
    if (weekday && dayIndex(weekday) !== weekdayOf(iso)) return null;
    return { date: iso, precision: "day", label: dayLabel(iso, today), ...(time && { time }) };
  };

  const dmy = t.match(DMY);
  if (dmy) {
    const [, weekday, first, last, month, year] = dmy as unknown as [string, string | undefined, string, string | undefined, string, string];
    // A run of days goes forward ("4–5 December"); a bigger number before the dash ("20 – 10 Dec") isn't its first day.
    const start = last && Number(first) >= Number(last) ? Number(last) : Number(first);
    return day(ymd(Number(year), monthIndex(month) + 1, start), weekday);
  }

  const mdy = t.match(new RegExp(String.raw`\b(?:${WEEKDAY},?\s+)?${MONTH}\.?\s+(\d{1,2})${ORD}${UNTIL},?\s+(20\d{2})\b`, "i"));
  if (mdy) return day(ymd(Number(mdy[4]), monthIndex(mdy[2]!) + 1, Number(mdy[3])), mdy[1]);

  const numeric = t.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
  if (numeric) return day(ymd(Number(numeric[3]), Number(numeric[2]), Number(numeric[1])));

  // A weekday and a date, no year: the year whose calendar agrees.
  const noYear =
    t.match(new RegExp(String.raw`\b${WEEKDAY},?\s+(\d{1,2})${ORD}\s+(?:of\s+)?${MONTH}\b`, "i")) ??
    t.match(new RegExp(String.raw`\b${WEEKDAY},?\s+${MONTH}\.?\s+(\d{1,2})${ORD}\b`, "i"));
  if (noYear) {
    const [, weekday, a, b] = noYear as unknown as [string, string, string, string];
    const [dayNum, monthName] = /^\d/.test(a) ? [Number(a), b] : [Number(b), a];
    const year = Number(today.slice(0, 4));
    for (const y of [year - 1, year, year + 1]) {
      const found = ymd(y, monthIndex(monthName) + 1, dayNum);
      if (found && dayIndex(weekday) === weekdayOf(found)) return day(found);
    }
    return null;
  }

  // A machine date ("2026-12-12") only after the written ones, and never the page's own ("Updated 2026-11-02").
  for (const iso of t.matchAll(/\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g)) {
    const before = t.slice(Math.max(0, (iso.index ?? 0) - 30), iso.index);
    if (!PAGE_DATE.test(before)) return day(ymd(Number(iso[1]), Number(iso[2]), Number(iso[3])));
  }

  const monthYear = t.match(new RegExp(String.raw`\b${MONTH}\.?\s+(20\d{2})\b`, "i"));
  if (monthYear) {
    const m = monthIndex(monthYear[1]!) + 1;
    return { date: `${monthYear[2]}-${String(m).padStart(2, "0")}-01`, precision: "month", label: `${MONTH_NAMES[m - 1]} ${monthYear[2]}` };
  }
  return null;
}

/** Gone by, or too unclear to tell: a month-only date counts only for a month still to come. */
export function isPast(when: EventWhen, today: string): boolean {
  return when.precision === "day" ? when.date < today : when.date.slice(0, 7) <= today.slice(0, 7);
}

/* ── Searches ─────────────────────────────────────────────────────────────── */

export type NetFor = "events" | "groups" | "online";

export interface NetSearch {
  for: NetFor;
  query: string;
  includeDomains?: string[];
  excludeDomains?: string[];
}

/** Where Australian events are listed: searched on their own, so each search returns events. */
export const EVENT_SITES = [
  "meetup.com",
  "eventbrite.com.au",
  "eventbrite.com",
  "humanitix.com",
  "trybooking.com",
  "lu.ma",
  "luma.com",
  "eventfinda.com.au",
];

/** Never an event or a group worth a learner's evening: social sites, and paid "conference alert" lists. */
export const NET_EXCLUDED_SITES = [
  ...KIT_EXCLUDED_SITES,
  "internationalconferencealerts.com",
  "conferenceindex.org",
  "waset.org",
  "allconferencealert.com",
  "conferencealerts.co.in",
];

/**
 * The months the three event searches name, soonest first: this month, this
 * month again and the next; or, once this one is nearly over, this one (for
 * its last days) and the next two.
 */
export function searchMonths(today: string): [string, string, string] {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const month = (offset: number) => {
    const i = m - 1 + offset;
    return `${MONTH_NAMES[i % 12]} ${y + Math.floor(i / 12)}`;
  };
  return d > 20 ? [month(0), month(1), month(2)] : [month(0), month(0), month(1)];
}

const JUNIOR = /\b(junior|graduate|grad|entry|intern|student|apprentice|trainee|early)/i;

/**
 * A build's searches: events in the city for the next two months, the job's
 * associations and groups there, and online events. For a city of "Online",
 * only the online and Australia-wide ones.
 */
export function netSearches(a: { field: string; city: string; state?: string; level?: string | null; today: string }): NetSearch[] {
  const job = a.field.trim();
  const [soon, next, later] = searchMonths(a.today);
  const webinar: NetSearch = { for: "online", query: `${job} webinar online ${soon} Australia`, excludeDomains: NET_EXCLUDED_SITES };
  if (/^online$/i.test(a.city)) {
    const searches: NetSearch[] = [
      webinar,
      { for: "online", query: `${job} online event ${later} Australia`, excludeDomains: NET_EXCLUDED_SITES },
      { for: "groups", query: `${job} professional association Australia events`, excludeDomains: NET_EXCLUDED_SITES },
    ];
    return searches.map(tidy);
  }
  const city = a.city.trim();
  const searches: NetSearch[] = [
    { for: "events", query: `${job} meetup ${city} ${soon}`, includeDomains: EVENT_SITES },
    { for: "events", query: `${job} networking event ${city} ${next}`, excludeDomains: NET_EXCLUDED_SITES },
    { for: "events", query: `${job} events ${city} ${later}`, includeDomains: EVENT_SITES },
    ...(JUNIOR.test(a.level ?? "")
      ? [{ for: "events", query: `${job} graduate student networking ${city} ${soon}`, excludeDomains: NET_EXCLUDED_SITES } satisfies NetSearch]
      : []),
    { for: "groups", query: `${job} professional association ${a.state ?? city} branch events`, excludeDomains: NET_EXCLUDED_SITES },
    { for: "groups", query: `${job} meetup group ${city}`, includeDomains: ["meetup.com"] },
    webinar,
  ];
  return searches.map(tidy);
}

const tidy = (s: NetSearch): NetSearch => ({ ...s, query: s.query.replace(/\s+/g, " ").trim().slice(0, 200) });

/* ── Candidates ───────────────────────────────────────────────────────────── */

export type PageKind = "event" | "listing" | "other";

/** A single event's page, a site's own list of events, or anything else (a group, a body's calendar). */
export function pageKind(url: string): PageKind {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "other";
  }
  const host = u.hostname.replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  if (host === "dev.events") return "listing";
  if (/(^|\.)meetup\.com$/.test(host)) {
    if (/\/events\/\d+/.test(path)) return "event";
    // Meetup's own searches, and a group's list of its events ("…/events/past").
    if (/^(\/[a-z]{2}(-[A-Za-z]{2})?)?\/(find|topics|cities)(\/|$)/.test(path) || /\/events(\/(past|upcoming|calendar))?$/.test(path)) {
      return "listing";
    }
    return "other";
  }
  if (/(^|\.)eventbrite\.com(\.au)?$/.test(host)) return /^\/e\//.test(path) ? "event" : /^\/d\//.test(path) ? "listing" : "other";
  if (host === "events.humanitix.com") return path ? "event" : "listing";
  if (host === "humanitix.com") return /^\/au\/events\//.test(path) ? "listing" : "other";
  if (host === "trybooking.com") {
    if (/^\/events\/landing\/\d+/.test(path) || /^\/[A-Z0-9]{4,6}$/.test(path)) return "event";
    return /^\/search-events/.test(path) ? "listing" : "other";
  }
  if (host === "eventfinda.com.au") return /^\/20\d\d\//.test(path) ? "event" : /^\/(search|whatson)/.test(path) ? "listing" : "other";
  if ((host === "lu.ma" || host === "luma.com") && (/^\/discover/.test(path) || LUMA_CITIES.has(cap(path.slice(1))))) return "listing";
  return "other";
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface NetCandidate {
  id: string;
  title: string;
  url: string;
  site: string;
  /** The passage, short, for the prompt. */
  snippet: string;
  /** The same passage, longer, for the page to show as the listing's own words. */
  about: string;
  /** Read from the title and passage; null when they don't say. */
  when: EventWhen | null;
  place: Place;
  /**
   * Where it can go: "events" (dated, in the city), "online" (dated, online),
   * or "groups" (undated, not an event's page: a group, a body, a calendar).
   */
  bucket: NetFor;
  /** The search that found it, for the fallback when the coach can't pick. */
  found: NetFor;
}

/** The words in a link's path, so "…/neca-industry-nights-bendigo" says where it is. */
const urlWords = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname).replace(/[-_/.]+/g, " ");
  } catch {
    return "";
  }
};

/**
 * Every search's results that could go on the page, numbered once. Left out:
 * repeats, listing pages, anything in another city or overseas, events that
 * have passed, and event pages that don't say when (they might have).
 */
export function netCandidates(a: {
  searches: Array<{ for: NetFor; results: WebResult[] }>;
  city: string;
  today: string;
  perSearch?: number;
}): NetCandidate[] {
  const out: NetCandidate[] = [];
  const seen = new Set<string>();
  const online = /^online$/i.test(a.city);
  for (const s of a.searches) {
    for (const r of s.results.slice(0, a.perSearch ?? 8)) {
      const key = normaliseUrl(r.url);
      if (!key || !/^https:\/\//i.test(r.url) || seen.has(key) || !r.title?.trim()) continue;
      seen.add(key);
      const kind = pageKind(r.url);
      if (kind === "listing") continue;
      const place = online ? (ONLINE.test(`${r.title} ${r.snippet}`) ? "online" : "unknown") : placeOf(`${r.title} ${r.snippet} ${urlWords(r.url)}`, a.city);
      if (place === "elsewhere") continue;
      const when = eventWhen(`${r.title} ${r.snippet}`, a.today);
      if (when && isPast(when, a.today)) continue;
      let bucket: NetFor;
      if (when && (place === "city" || place === "online")) bucket = place === "city" ? "events" : "online";
      else if (!when && kind !== "event") bucket = "groups";
      else continue;
      out.push({
        id: `C${out.length + 1}`,
        title: clip(when ? withoutTrailingDate(withoutSiteName(r.title)) : withoutSiteName(r.title), 140),
        url: r.url,
        site: r.site || siteOf(r.url),
        snippet: clip(r.snippet ?? "", 240),
        about: clip(r.snippet ?? "", 420),
        when,
        place,
        bucket,
        found: s.for,
      });
    }
  }
  return out;
}

/** The heading a candidate sits under in the prompt. */
export function netHeading(c: NetCandidate, city: string): string {
  return {
    events: `Coming up in ${city} (each date is read from the page's own text)`,
    online: "Online, with a date",
    groups: "Groups, associations and event calendars (no date: for following, not a single event)",
  }[c.bucket];
}

/* ── The coach's picks ────────────────────────────────────────────────────── */

const idOf = (raw: unknown) => (typeof raw === "string" ? raw.trim().toUpperCase().replace(/^\[|\]$/g, "") : "");

/** A candidate's title cut to its name: "Tech Job Fair Sydney | HackerX" → "Tech Job Fair Sydney". */
export function shortName(title: string): string {
  const cut = (title.split(/\s+[|·–—-]\s+|:\s+/)[0] ?? "").replace(/\s*\([^)]*\)/g, "").trim();
  return cut.length >= 3 ? cut : title;
}

/**
 * The coach's text with its own reference ids gone: bracketed ones removed
 * (withoutIds), and any it wrote into a sentence ("join C1 and C15") replaced
 * by that candidate's name, so the sentence still reads. "C1 English" (a
 * language level) and ids that match no candidate are left alone.
 */
export function withNames(text: string, byId: Map<string, NetCandidate>): string {
  return (
    withoutIds(text)
      // "C7 (Hacks of Kindness)": the name is already there.
      .replace(/\bC(\d{1,3})\s*\(([^)]+)\)/g, (m, n: string, name: string) => (byId.has(`C${n}`) ? name.trim() : m))
      .replace(/\bC(\d{1,3})\b(?!\s+(?:english|level|french|german|spanish|mandarin|chinese|japanese|korean))/gi, (m, n: string) => {
        const c = byId.get(`C${n}`);
        return c ? shortName(c.title) : m;
      })
  );
}

function eventKind(raw: unknown): EventKind {
  const k = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (EVENT_KINDS as readonly string[]).includes(k) ? (k as EventKind) : "networking";
}

function groupKind(raw: unknown, c: NetCandidate): GroupKind {
  const k = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  // The coach calls user groups "professional bodies"; a user group or meetup isn't one.
  const notBody = k === "professional body" && /\b(user group|meetup|community|developers)\b/i.test(c.title);
  if ((GROUP_KINDS as readonly string[]).includes(k) && !notBody) return k as GroupKind;
  return /(^|\.)meetup\.com$/.test(c.site) ? "meetup group" : "community";
}

const toEvent = (c: NetCandidate, why: string, kind: EventKind): NetEvent => ({
  title: c.title,
  url: c.url,
  site: c.site,
  when: c.when!,
  online: c.place === "online",
  kind,
  why,
  ...(c.about && { about: c.about }),
});
const toGroup = (c: NetCandidate, why: string, kind: GroupKind): NetGroup => ({
  name: c.title,
  url: c.url,
  site: c.site,
  kind,
  why,
  ...(c.about && { about: c.about }),
});

const soonest = (a: NetEvent, b: NetEvent) => a.when.date.localeCompare(b.when.date);

type NetBuilt = Pick<Networking, "events" | "online" | "groups" | "tips">;

/**
 * The coach's answer as the page. The coach lists its picks in one list and
 * each is filed by what its candidate is (a dated event here, a dated one
 * online, an undated group), so it can't put a group among the events. Each
 * candidate once, a few per section, soonest first. Section lists
 * ("events", "online", "groups") are read the same way, in case the answer
 * comes in that shape. `answered` and `named` tell an answer that couldn't be
 * read from an empty one, as for the kit.
 */
export function applyNetPicks(
  candidates: NetCandidate[],
  raw: unknown,
): NetBuilt & { picked: number; named: number; answered: boolean } {
  const answer = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const lists = ["picks", "events", "online", "groups"].filter((k) => Array.isArray(answer[k]));
  const answered = lists.length > 0;
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const used = new Set<string>();
  let named = 0;

  const events: NetEvent[] = [];
  const online: NetEvent[] = [];
  const groups: NetGroup[] = [];
  for (const p of lists.flatMap((k) => answer[k] as unknown[])) {
    const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    const id = idOf(o.id);
    if (id) named += 1;
    const c = byId.get(id);
    if (!c || used.has(id)) continue;
    const why = typeof o.why === "string" ? clip(withNames(o.why, byId), 300) : "";
    if (c.bucket === "events" && events.length < EVENTS_MAX) events.push(toEvent(c, why, eventKind(o.kind)));
    else if (c.bucket === "online" && online.length < ONLINE_MAX) online.push(toEvent(c, why, eventKind(o.kind)));
    else if (c.bucket === "groups" && groups.length < GROUPS_MAX) groups.push(toGroup(c, why, groupKind(o.kind, c)));
    else continue;
    used.add(id);
  }
  events.sort(soonest);
  online.sort(soonest);
  const picked = used.size;

  const tips: NetTip[] = [];
  for (const t of Array.isArray(answer.tips) ? answer.tips : []) {
    if (tips.length === NET_TIPS_MAX) break;
    const text = typeof t?.tip === "string" ? clip(withNames(t.tip, byId), 280) : "";
    if (!text) continue;
    const basis = byId.get(idOf(t?.basedOn));
    tips.push({ tip: text, source: basis ? { title: basis.title, url: basis.url, site: basis.site } : null });
  }
  return { events, online, groups, tips, picked, named, answered };
}

/** When the coach couldn't pick: the dated events soonest first, and what the group searches found first. */
export function rankedNet(candidates: NetCandidate[]): NetBuilt {
  const of = (bucket: NetFor) => candidates.filter((c) => c.bucket === bucket);
  return {
    events: of("events").map((c) => toEvent(c, "", "networking")).sort(soonest).slice(0, 6),
    online: of("online").map((c) => toEvent(c, "", "networking")).sort(soonest).slice(0, 3),
    groups: of("groups")
      .filter((c) => c.found === "groups")
      .slice(0, 4)
      .map((c) => toGroup(c, "", groupKind(undefined, c))),
    tips: [],
  };
}

/** Everything on the page that came from a search. */
export const netCount = (n: Pick<Networking, "events" | "online" | "groups">) => n.events.length + n.online.length + n.groups.length;

/* ── Each site's own live search ──────────────────────────────────────────── */

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * Links to each site's own search for the job near the learner, always
 * current because the site runs them. Humanitix and Luma have a page per city
 * rather than a search, so they're only offered where that page exists, and
 * dev.events only lists tech events.
 */
export function browseLinks(a: { field: string; city: string; state?: string; tech: boolean }): NetLink[] {
  const job = a.field.trim();
  const city = a.city.trim();
  const q = encodeURIComponent;
  if (/^online$/i.test(city)) {
    return [
      { name: "Meetup", url: `https://www.meetup.com/find/?keywords=${q(job)}&eventType=online&source=EVENTS`, note: `Online events for ${job}` },
      { name: "Eventbrite", url: `https://www.eventbrite.com.au/d/online/${slug(job)}/`, note: `Online ${job} events` },
      { name: "Luma", url: "https://luma.com/discover", note: "Events and communities, many online" },
    ];
  }
  const links: Array<NetLink | null> = [
    { name: "Meetup", url: `https://www.meetup.com/find/?keywords=${q(job)}&location=${q(`au--${city}`)}&source=EVENTS`, note: `Groups and events for ${job} near ${city}` },
    { name: "Eventbrite", url: `https://www.eventbrite.com.au/d/australia--${slug(city)}/${slug(job)}/`, note: `${job} events in ${city}` },
    HUMANITIX_CITIES.has(city) && a.state
      ? { name: "Humanitix", url: `https://humanitix.com/au/events/au--${a.state.toLowerCase()}--${slug(city)}`, note: `Everything on in ${city}` }
      : null,
    { name: "TryBooking", url: `https://www.trybooking.com/search-events?q=${q(`${job} ${city}`)}`, note: `${job} events in ${city}` },
    LUMA_CITIES.has(city) ? { name: "Luma", url: `https://luma.com/${slug(city)}`, note: `Events and communities in ${city}` } : null,
    { name: "Eventfinda", url: `https://www.eventfinda.com.au/search?q=${q(`${job} ${city}`)}`, note: `${job} events in ${city}` },
    a.tech ? { name: "dev.events", url: `https://dev.events/meetups/OC/AU/${q(city)}`, note: `Tech meetups in ${city}` } : null,
  ];
  return links.filter((l): l is NetLink => l !== null);
}
