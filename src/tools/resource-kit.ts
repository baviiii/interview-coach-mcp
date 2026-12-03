import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { config } from "../config.js";
import { assembleLearnerContext } from "../context/assemble.js";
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
  type KitSuggestion,
  type ResourceKit,
} from "../domain/resource-kit.js";
import * as S from "../schemas.js";
import { err, ok, researchMeta, researchSafely } from "./_util.js";
import type { ToolDeps } from "./interview.js";
import { carriedShelf, sameGaps } from "../domain/shelf.js";
import { buildShelf } from "./shelf.js";
import { withCheckedLinks } from "./suggested-links.js";
import { allowNewSearch } from "./videos.js";
import { cachedSearch } from "./web-cache.js";

/**
 * Learning → Resources: one learner's kit for their job (see
 * domain/resource-kit.ts for what's in one and why).
 *
 * One build is up to four web searches (one per gap, then the job's bodies),
 * one knowledge-base search (shared by everyone going for the job, six hours)
 * and one model call, which can only pick pages those returned. Alongside
 * them, a second model call names the shelf, and each thing on it is checked
 * (tools/shelf.ts: Open Library, the page itself, or a search of its site for
 * the few that turn the checker away). The kit is saved, so the site opens on
 * it and only builds again on Refresh. No YouTube data is saved: the kit names
 * a skill, and the site finds its video through Study's search, which keeps
 * results a day in memory as YouTube's policies allow.
 */

/** The coach's own suggestions are one more model call: not once a build has already run this long. */
const SUGGEST_WITHIN_MS = 45_000;

export function registerResourceKitTools(server: McpServer, deps: ToolDeps): void {
  const { auth, horus } = deps;

  // ── build_resource_kit ──────────────────────────────────────────────────
  server.registerTool(
    "build_resource_kit",
    {
      title: "Build a resource kit for the learner's job",
      description:
        "Learning → Resources, for the learner's job: material for each gap in their latest Guidance read (or their weakest tested skills), the job's professional bodies and Australian career guides from the knowledge base, found with the web search and the knowledge base and chosen by the coach, which can only pick pages those returned; and a shelf of books, courses, practice and references the coach names, each one checked (in Open Library, on its own page, or by a search of its site) before it's kept. Saved, so the site opens on it.",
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
      const done = finishedUrls(ctx.resources);

      // The shelf needs nothing the searches find, so it runs alongside them. It never throws.
      const shelfBuild = buildShelf(horus, {
        field,
        level,
        market: config.market,
        gaps,
        gapsFrom,
        ctx,
        done,
        userRef: auth.userId,
        userToken: auth.jwt,
      });

      const [found, research] = await Promise.all([
        Promise.all(planned.map(async (s) => ({ for: s.for, ...(await cachedSearch(s)) }))),
        researchSafely(deps.research, {
          field,
          role: ctx.goal?.targetRole,
          // Only the career library is used, so the other sources are asked for the least.
          intents: ["resource"],
          max: 8,
          // Australian career documents, searched as the learner (one search per job, shared).
          knowledgeIndex: true,
          userToken: auth.jwt,
        }),
      ]);

      const candidates = kitCandidates({
        searches: found,
        library: research.resources.filter((s) => s.origin === "knowledge-index"),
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

      const { shelf: shelfBuilt, ...shelfMeta } = await shelfBuild;
      let shelf = shelfBuilt;

      // The saved kit, read once: for the refresh rule below, and to keep its shelf when
      // this build's came back empty (the coach's call failed, or Open Library was down).
      const current =
        pickedBy !== "coach" || !shelf.length
          ? await latestSaved<{ kit?: { pickedBy?: unknown; shelf?: unknown; gaps?: unknown } }>(
              auth.db,
              auth.userId,
              "resource_kit",
              field,
            )
          : null;
      const savedKit = current?.payload?.kit;
      let carried = false;
      if (!shelf.length && savedKit) {
        shelf = carriedShelf(savedKit.shelf, done, sameGaps(savedKit.gaps, gaps));
        carried = shelf.length > 0;
      }

      if (kitPicks(built).length === 0) {
        // Nothing turned up, or nothing good enough (the web search down, a rare job).
        // Rather than an empty page, the coach names what a practitioner would, labelled as
        // its own: unless the shelf already holds what it named, checked.
        reason = searchesFailed
          ? "the web search is unavailable right now"
          : candidates.length
            ? "nothing good enough turned up for this job"
            : "nothing turned up for this job";
        pickedBy = "none";
        if (!shelf.length && Date.now() - started < SUGGEST_WITHIN_MS) {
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
        if (current && kitRank(savedKit?.pickedBy, savedKit?.shelf) > kitRank(pickedBy, shelf)) {
          return err(
            pickedBy === "ranked"
              ? "The coach couldn't review new links just now, so your saved kit is unchanged. Try Refresh again later."
              : searchesFailed
                ? "The web search is unavailable right now, so your saved kit is unchanged. Try Refresh again later."
                : "Nothing better turned up just now, so your saved kit is unchanged.",
          );
        }
      }

      const { startWith, gaps: gapShelves, official, guides, watchSkill, tips } = built;
      const kit: ResourceKit = {
        field,
        gapsFrom,
        startWith,
        gaps: gapShelves,
        official,
        guides,
        watchSkill,
        tips,
        shelf,
        suggested,
        pickedBy,
        ...(reason && { reason }),
        builtAt: new Date().toISOString(),
      };

      // An empty kit isn't saved: the next visit should try again, not open on nothing.
      const recommendationId =
        pickedBy === "none" && !shelf.length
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
          shelf: {
            named: shelfMeta.named,
            kept: shelf.length,
            searches: shelfMeta.searches,
            ...(carried && { carried }),
            ...(shelfMeta.reason && { reason: shelfMeta.reason }),
          },
          research: researchMeta(research),
        },
      });
    },
  );
}
