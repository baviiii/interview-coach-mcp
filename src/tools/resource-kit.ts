import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { webSearch, type WebResult } from "../adapters/web-search/index.js";
import { config } from "../config.js";
import { assembleLearnerContext } from "../context/assemble.js";
import { resolveFieldProfile } from "../context/field-profile.js";
import { finishedUrls, normaliseUrl } from "../context/resources.js";
import { latestSaved, saveResult } from "../context/saved-results.js";
import { resourceKitPrompt, suggestResourcesPrompt } from "../domain/prompts.js";
import {
  applyKitPicks,
  kitCandidates,
  kitGaps,
  kitPicks,
  kitRank,
  kitSearches,
  rankedKit,
  withoutNegation,
  type KitSearch,
  type KitSuggestion,
  type ResourceKit,
} from "../domain/resource-kit.js";
import * as S from "../schemas.js";
import { err, ok, researchMeta, researchSafely, techJob } from "./_util.js";
import type { ToolDeps } from "./interview.js";
import { withCheckedLinks } from "./suggested-links.js";
import { allowNewSearch } from "./videos.js";

/**
 * Learning → Resources: one learner's kit for their job (see
 * domain/resource-kit.ts for what's in one and why).
 *
 * One build is about seven web searches (one per gap, then the job's
 * references, interviews, forums and communities), one knowledge-base search
 * (shared by everyone going for the job, six hours) and one model call, which
 * can only pick pages those returned. The kit is saved, so the site opens on
 * it and only builds again on Refresh. No YouTube data is saved: the kit names
 * a skill, and the site finds its video through Study's search, which keeps
 * results a day in memory as YouTube's policies allow.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_CACHED = 300;
/** The coach's own suggestions are one more model call: not once a build has already run this long. */
const SUGGEST_WITHIN_MS = 45_000;
const searches = new Map<string, { at: number; results: WebResult[] }>();

/**
 * One kit search. Results are remembered a day per Lambda copy and shared:
 * everyone going for the same job runs the same reference, interview and
 * community searches. A failure isn't remembered, so it's tried again.
 */
async function kitSearch(s: KitSearch): Promise<{ results: WebResult[]; failed: boolean }> {
  const key = [config.market, s.query, (s.includeDomains ?? []).join(","), (s.excludeDomains ?? []).join(",")]
    .join("|")
    .toLowerCase();
  const hit = searches.get(key);
  if (hit && Date.now() - hit.at < DAY_MS) return { results: hit.results, failed: false };
  const out = await webSearch({ query: s.query, max: 8, includeDomains: s.includeDomains, excludeDomains: s.excludeDomains });
  const failed = out.results.length === 0 && /failed|configured/.test(out.reason ?? "");
  if (!failed) {
    if (searches.size >= MAX_CACHED) searches.delete(searches.keys().next().value!);
    searches.set(key, { at: Date.now(), results: out.results });
  }
  return { results: out.results, failed };
}

export function registerResourceKitTools(server: McpServer, deps: ToolDeps): void {
  const { auth, horus } = deps;

  // ── build_resource_kit ──────────────────────────────────────────────────
  server.registerTool(
    "build_resource_kit",
    {
      title: "Build a resource kit for the learner's job",
      description:
        "Learning → Resources, for the learner's job: material for each gap in their latest Guidance read (or their weakest tested skills), the job's professional bodies and standards, Australian career guides from the knowledge base, interview guides, and where people in the job talk. Found with the web search, the knowledge base and community sources, then chosen by the coach, which can only pick pages those returned. Saved, so the site opens on it.",
      inputSchema: S.resourceKitInput,
    },
    async (args) => {
      const started = Date.now();
      const ctx = await assembleLearnerContext(auth.db, auth.userId, { field: args.field });
      const field = (args.field ?? ctx.goal?.targetField ?? ctx.targetField ?? ctx.job?.title)?.trim();
      if (!field) return err("Which job is this kit for? Pass `field`, or set a career goal first.");
      // Each build is several paid searches and a model call.
      if (!allowNewSearch(`kit:${auth.userId}`)) {
        return err("You've built a few kits in the last hour. Try again a little later.");
      }
      const level = args.seniority?.trim() || ctx.goal?.seniority || ctx.targetSeniority || null;

      // Guidance's gaps decide the first searches, so it's read first (one small query).
      const guidance = await latestSaved<{ guidance?: { gapsToClose?: unknown } }>(
        auth.db,
        auth.userId,
        "career_guidance",
        field,
      );
      const { gaps, from: gapsFrom } = kitGaps(guidance?.payload?.guidance?.gapsToClose, ctx.weakSkills);
      const planned = kitSearches(field, config.market, gaps);

      const [found, research, profile] = await Promise.all([
        Promise.all(planned.map(async (s) => ({ for: s.for, ...(await kitSearch(s)) }))),
        researchSafely(deps.research, {
          field,
          role: ctx.goal?.targetRole,
          intents: ["resource", "question"],
          max: 8,
          // Australian career documents, searched as the learner (one search per job, shared).
          knowledgeIndex: true,
          userToken: auth.jwt,
        }),
        resolveFieldProfile(horus, field, { userRef: auth.userId, userToken: auth.jwt }),
      ]);

      const done = finishedUrls(ctx.resources);
      const tech = techJob(profile);
      const posts = [...research.resources, ...research.questions].filter((s) => s.origin !== "knowledge-index");
      const candidates = kitCandidates({
        searches: found,
        library: research.resources.filter((s) => s.origin === "knowledge-index"),
        // Hacker News only fits technical jobs (its launches are already dropped at the source).
        community: posts.filter((s) => s.sourceLabel !== "Hacker News" || tech),
        done,
      });
      const searchesFailed = found.length > 0 && found.every((f) => f.failed);

      let built = rankedKit([], gaps);
      let pickedBy: ResourceKit["pickedBy"] = "none";
      let reason: string | undefined;
      let model: string | undefined;
      let suggested: KitSuggestion[] = [];

      if (candidates.length) {
        try {
          const { system, user, schema } = resourceKitPrompt({
            field,
            level,
            market: config.market,
            gaps,
            gapsFrom,
            candidates,
            ctx,
          });
          const res = await horus.infer({
            task: "study.pick_kit",
            system,
            messages: [{ role: "user", content: user }],
            schema,
            schemaName: "ResourceKit",
            model: "fast",
            temperature: 0.2,
            userRef: auth.userId,
            userToken: auth.jwt,
          });
          const applied = applyKitPicks(candidates, gaps, res.data);
          // No kit's shape, or ids that match nothing: the answer couldn't be read, so the
          // search order stands in. An empty kit is the coach finding nothing good enough,
          // as its prompt allows, and goes on to its own suggestions below.
          if (!applied.answered || (applied.named > 0 && applied.picked === 0)) {
            throw new Error("the coach's answer named no candidate");
          }
          if (applied.picked > 0) {
            built = applied;
            pickedBy = "coach";
            model = res.model;
          }
        } catch {
          built = rankedKit(candidates, gaps);
          pickedBy = "ranked";
          reason = "in the search engine's order: the coach couldn't review these";
        }
      }

      if (kitPicks(built).length === 0) {
        // Nothing turned up, or nothing good enough (the web search down, a rare job).
        // Rather than an empty page, the coach names what a practitioner would, labelled as its own.
        reason = searchesFailed
          ? "the web search is unavailable right now"
          : candidates.length
            ? "nothing good enough turned up for this job"
            : "nothing turned up for this job";
        pickedBy = "none";
        if (Date.now() - started < SUGGEST_WITHIN_MS) {
          try {
            const { system, user, schema } = suggestResourcesPrompt({
              field,
              skills: gaps.map((g) => g.skill ?? withoutNegation(g.gap)),
              count: 5,
              ctx,
            });
            const res = await horus.infer<{
              resources?: Array<{ title?: string; type?: string; whyRecommended?: string; howToFind?: string; url?: unknown; search?: unknown }>;
            }>({
              task: "study.suggest_resources",
              expect: ["resources"],
              schema,
              schemaName: "ResourceSuggestions",
              system,
              messages: [{ role: "user", content: user }],
              model: "fast",
              userRef: auth.userId,
              userToken: auth.jwt,
            });
            const named = (Array.isArray(res.data.resources) ? res.data.resources : [])
              .filter((r) => typeof r.title === "string" && r.title.trim())
              .slice(0, 6)
              .map((r) => ({ ...r, title: r.title!.trim() }));
            suggested = (await withCheckedLinks(named, field))
              .filter((r) => !done.has(normaliseUrl(r.url)!))
              .map((r) => ({
                title: r.title,
                url: r.url,
                linkKind: r.linkKind,
                why: r.whyRecommended?.trim() ?? "",
                howToFind: r.howToFind?.trim() ?? "",
                type: r.type ?? "reading",
              }));
            if (suggested.length) pickedBy = "suggested";
            model = res.model;
          } catch {
            /* best-effort: an empty kit, with its reason, is still an honest answer */
          }
        }
      }

      // A refresh never swaps the saved kit for a worse one: with Horus or the web
      // search down, the learner keeps what they had and is told why.
      if (pickedBy !== "coach") {
        const current = await latestSaved<{ kit?: { pickedBy?: unknown } }>(auth.db, auth.userId, "resource_kit", field);
        if (current && kitRank(current.payload?.kit?.pickedBy) > kitRank(pickedBy)) {
          return err(
            pickedBy === "ranked"
              ? "The coach couldn't review new links just now, so your saved kit is unchanged. Try Refresh again later."
              : searchesFailed
                ? "The web search is unavailable right now, so your saved kit is unchanged. Try Refresh again later."
                : "Nothing better turned up just now, so your saved kit is unchanged.",
          );
        }
      }

      const { startWith, gaps: gapShelves, official, guides, interviews, people, watchSkill, tips } = built;
      const kit: ResourceKit = {
        field,
        gapsFrom,
        startWith,
        gaps: gapShelves,
        official,
        guides,
        interviews,
        people,
        watchSkill,
        tips,
        suggested,
        pickedBy,
        ...(reason && { reason }),
        builtAt: new Date().toISOString(),
      };

      // An empty kit isn't saved: the next visit should try again, not open on nothing.
      const recommendationId =
        pickedBy === "none"
          ? null
          : await saveResult(auth.db, auth.userId, {
              type: "resource_kit",
              title: `Resource kit: ${field}`,
              description: gapsFrom === "guidance" ? "For the gaps in their latest Guidance read" : null,
              subject: field,
              payload: { kit },
            });

      return ok({
        kit,
        recommendationId,
        _meta: {
          ...(model && { model }),
          searches: planned.length,
          searchesFailed,
          candidates: candidates.length,
          picks: kitPicks(built).length,
          research: researchMeta(research),
        },
      });
    },
  );
}
