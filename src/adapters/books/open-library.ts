/**
 * Open Library's book search (openlibrary.org, run by the Internet Archive):
 * is the book the coach named a real one, and what are its cover, year, Dewey
 * number and free copy? Free, and needs no key.
 *
 * Only the search is called, with a title and an author's surname, from this
 * server; the learner's browser only ever loads a cover image. Answers are
 * remembered a day per Lambda copy. A failed search is null, not "no such
 * book", so the caller can tell the two apart (either way the book is dropped).
 */

import type { BookRecord } from "../../domain/shelf.js";

const SEARCH = "https://openlibrary.org/search.json";
const FIELDS = "key,title,subtitle,author_name,first_publish_year,cover_i,ia,ebook_access,ddc";
const TIMEOUT_MS = 5000;
const CACHE_MS = 24 * 60 * 60 * 1000;
// Open Library asks callers to say who they are.
const UA = "FaircopyCoach/1.0 (https://www.faircopy.au)";

const cache = new Map<string, { at: number; records: BookRecord[] }>();

const isRecord = (d: unknown): d is BookRecord =>
  Boolean(d) && typeof (d as BookRecord).key === "string" && typeof (d as BookRecord).title === "string";

/** The first few works Open Library finds for a title (and author), best first; null when the search failed. */
export async function findBooks(title: string, author?: string): Promise<BookRecord[] | null> {
  const params = new URLSearchParams({ title, fields: FIELDS, limit: "5" });
  if (author) params.set("author", author);
  const url = `${SEARCH}?${params}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.records;
  let records: BookRecord[];
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { docs?: unknown };
    records = (Array.isArray(body.docs) ? body.docs : []).filter(isRecord);
  } catch {
    return null;
  }
  if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
  cache.set(url, { at: Date.now(), records });
  return records;
}
