import { webSearch, type WebResult } from "../adapters/web-search/index.js";
import { config } from "../config.js";

/**
 * Web searches remembered a day per Lambda copy and shared: everyone going for
 * the same job (in the same city, for Networking) runs the same searches, and
 * each one is paid. A failure isn't remembered, so it's tried again.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CACHED = 300;
const searches = new Map<string, { at: number; results: WebResult[] }>();

type Search = { query: string; includeDomains?: string[]; excludeDomains?: string[] };

const keyOf = (s: Search, max: number) =>
  [config.market, max, s.query, (s.includeDomains ?? []).join(","), (s.excludeDomains ?? []).join(",")].join("|").toLowerCase();

const fresh = (hit: { at: number } | undefined, now = Date.now()) => Boolean(hit && now - hit.at < DAY_MS);

/** Whether this search ran in the last day (on this Lambda copy), so running it again costs nothing. */
export function isCached(s: Search, max = 8): boolean {
  return fresh(searches.get(keyOf(s, max)));
}

export async function cachedSearch(s: Search, max = 8): Promise<{ results: WebResult[]; failed: boolean }> {
  const key = keyOf(s, max);
  const hit = searches.get(key);
  if (hit && fresh(hit)) return { results: hit.results, failed: false };
  const out = await webSearch({ query: s.query, max, includeDomains: s.includeDomains, excludeDomains: s.excludeDomains });
  const failed = out.results.length === 0 && /failed|configured/.test(out.reason ?? "");
  if (!failed) remember(key, out.results);
  return { results: out.results, failed };
}

/**
 * Kept oldest first, so the first one out is the one longest unused: a search
 * run again moves to the end, and when the cache is full what has expired goes
 * before anything still fresh.
 */
function remember(key: string, results: WebResult[]): void {
  searches.delete(key);
  if (searches.size >= MAX_CACHED) {
    const now = Date.now();
    for (const [k, v] of searches) if (!fresh(v, now)) searches.delete(k);
    if (searches.size >= MAX_CACHED) searches.delete(searches.keys().next().value!);
  }
  searches.set(key, { at: Date.now(), results });
}
