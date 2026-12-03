/**
 * Learning → Resources, the shelf (see domain/shelf.ts): one model call that
 * names what people in the job keep coming back to, then a check of each one,
 * all at once. A book is looked up in Open Library; anything else has to open
 * on a page whose title matches, or, on a site that turns the checker away,
 * be found under a matching title by a web search of that site. What fails
 * is dropped.
 *
 * It needs nothing the kit's searches find, so the kit starts it alongside
 * them and it costs no extra time. Never throws: a shelf that couldn't be
 * built is empty, with a reason, and the rest of the kit carries on.
 */

import { findBooks } from "../adapters/books/open-library.js";
import type { ModelProvider } from "../adapters/horus/port.js";
import { hostExists, openedPageTitle } from "../adapters/research/link-check.js";
import { normaliseUrl } from "../context/resources.js";
import { shelfPrompt } from "../domain/prompts.js";
import type { KitGap } from "../domain/resource-kit.js";
import { mainTitle, pageMatches, readShelf, shelvedBook, surnames, type NamedItem, type ShelfItem } from "../domain/shelf.js";
import type { LearnerContext } from "../types.js";
import { cachedSearch } from "./web-cache.js";

/** Paid searches a shelf may use to find pages its check couldn't open. */
const MAX_SEARCHES = 4;

export interface ShelfBuild {
  shelf: ShelfItem[];
  /** How many the coach named, before the checks. */
  named: number;
  /** Web searches run for pages the check couldn't open. */
  searches: number;
  model?: string;
  reason?: string;
}

export async function buildShelf(
  horus: ModelProvider,
  args: {
    field: string;
    level?: string | null;
    market: string;
    gaps: KitGap[];
    gapsFrom: "guidance" | "skills" | "none";
    ctx?: LearnerContext;
    /** Links the learner has finished: not shelved again. */
    done: Set<string>;
    userRef: string;
    userToken?: string;
  },
): Promise<ShelfBuild> {
  let named: NamedItem[];
  let model: string;
  try {
    const { system, user, schema } = shelfPrompt(args);
    const res = await horus.infer({
      task: "study.shelf",
      system,
      messages: [{ role: "user", content: user }],
      schema,
      schemaName: "Shelf",
      expect: ["items"],
      model: "fast",
      temperature: 0.3,
      userRef: args.userRef,
      userToken: args.userToken,
    });
    named = readShelf(res.data, args.gaps.length);
    model = res.model;
  } catch {
    return { shelf: [], named: 0, searches: 0, reason: "the coach couldn't name a shelf just now" };
  }
  const budget = { left: MAX_SEARCHES };
  const checked = await Promise.all(named.map((item) => checkItem(item, budget)));
  const shelf = checked.filter((item): item is ShelfItem => item !== null && !args.done.has(normaliseUrl(item.url) ?? ""));
  return { shelf, named: named.length, searches: MAX_SEARCHES - budget.left, model };
}

/** One named item, checked: the shelved item, or null when it fails. Never throws. */
export async function checkItem(item: NamedItem, budget: { left: number }): Promise<ShelfItem | null> {
  try {
    return item.kind === "book" ? await checkBook(item) : await checkPage(item, budget);
  } catch {
    return null;
  }
}

/**
 * A course, practice site or reference: its page opens with a title that says
 * it's the one named. Some real sites turn the checker away (a firewall, or a
 * page drawn by script: ahpra.gov.au, freecodecamp.org), so for those the web
 * search, kept to that site, has to find a page under a matching title. A site
 * that doesn't exist isn't searched.
 */
async function checkPage(item: NamedItem, budget: { left: number }): Promise<ShelfItem | null> {
  const title = await openedPageTitle(item.url);
  if (title && pageMatches(item, title)) return { ...item, checked: "link" };
  const host = new URL(item.url).hostname.toLowerCase().replace(/^www\./, "");
  if (budget.left <= 0 || !(await hostExists(host))) return null;
  // Asked again: the other items may have spent the searches while DNS answered.
  if (budget.left <= 0) return null;
  budget.left -= 1;
  const { results } = await cachedSearch({ query: `${item.title} ${item.by}`.slice(0, 200), includeDomains: [host] }, 5);
  const found = results.find((r) => /^https:\/\//i.test(r.url) && pageMatches(item, r.title));
  return found ? { ...item, url: found.url, checked: "search" } : null;
}

/**
 * A book has to be in Open Library under its title and an author. The search
 * names the first author; a book whose authors the coach listed in another
 * order gets one more search, by title alone. A free edition the coach linked
 * counts only when it opens as that book.
 */
async function checkBook(item: NamedItem): Promise<ShelfItem | null> {
  const title = mainTitle(item.title);
  const [byAuthor, own] = await Promise.all([
    findBooks(title, surnames(item.by)[0]),
    item.url ? openedPageTitle(item.url) : Promise.resolve(null),
  ]);
  const ownCopy = own && pageMatches(item, own) ? item.url : undefined;
  const found = shelvedBook(item, byAuthor ?? [], ownCopy);
  if (found || byAuthor === null) return found;
  return shelvedBook(item, (await findBooks(title)) ?? [], ownCopy);
}
