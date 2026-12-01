import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { assembleLearnerContext } from "../context/assemble.js";
import { resolveFieldProfile } from "../context/field-profile.js";
import { latestSaved, saveResult } from "../context/saved-results.js";
import {
  applyNetPicks,
  auToday,
  browseLinks,
  cityOf,
  netCandidates,
  netCount,
  netSearches,
  rankedNet,
  type Networking,
} from "../domain/networking.js";
import {
  applyCommunityPicks,
  communityCandidates,
  communitySearches,
  rankedCommunities,
  type Communities,
} from "../domain/communities.js";
import { readNotes, readPrep } from "../domain/event-prep.js";
import { communitiesPrompt, eventPrepPrompt, followUpPrompt, networkingPrompt } from "../domain/prompts.js";
import { kitGaps, kitRank } from "../domain/resource-kit.js";
import * as S from "../schemas.js";
import { err, ok, techJob } from "./_util.js";
import type { ToolDeps } from "./interview.js";
import { allowNewSearch } from "./videos.js";
import { cachedSearch, isCached } from "./web-cache.js";

/** Results asked of each search. */
const NET_RESULTS = 10;

/**
 * Grow → Networking: events, groups and each site's live search for one
 * learner's job near them (see domain/networking.ts for the rules).
 *
 * One build is about six web searches, shared for a day by everyone going for
 * the same job in the same city, and one model call that picks only from what
 * they returned and says why each suits this learner (their level, their
 * Guidance gaps). It's saved, so the page opens on it; a refresh that finds
 * less than the saved one for the same city leaves it alone.
 */
export function registerNetworkingTools(server: McpServer, deps: ToolDeps): void {
  const { auth, horus } = deps;

  // ── build_networking ────────────────────────────────────────────────────
  server.registerTool(
    "build_networking",
    {
      title: "Find networking events and groups for the learner's job",
      description:
        "Grow → Networking, for the learner's job near their city (or online): upcoming events whose date and place the search results themselves state, the professional bodies, meetup groups and communities that run events for the job, online events, and links to each event site's own search. Found with the web search and chosen by the coach, which can only pick what the searches returned. Saved, so the site opens on it.",
      inputSchema: S.networkingInput,
    },
    async (args) => {
      const ctx = await assembleLearnerContext(auth.db, auth.userId, { field: args.field });
      const field = (args.field ?? ctx.goal?.targetField ?? ctx.targetField ?? ctx.job?.title)?.trim();
      if (!field) return err("Which job is this for? Pass `field`, or set a career goal first.");
      const known = cityOf(args.city);
      const city = /^online$/i.test(args.city) ? "Online" : (known?.name ?? args.city);
      const level = args.seniority?.trim() || ctx.goal?.seniority || ctx.targetSeniority || null;
      const today = auToday();
      const planned = netSearches({ field, city, state: known?.state, level, today });
      // Each build is several paid searches and a model call. One whose searches all ran today
      // (for anyone going for this job here) costs only the model call, so it doesn't count.
      if (planned.some((s) => !isCached(s, NET_RESULTS)) && !allowNewSearch(`net:${auth.userId}`)) {
        return err("You've looked for events a few times in the last hour. Try again a little later.");
      }

      // Guidance's gaps, so each "why" can say which one an event helps with.
      const guidance = await latestSaved<{ guidance?: { gapsToClose?: unknown } }>(
        auth.db,
        auth.userId,
        "career_guidance",
        field,
      );
      const { gaps, from: gapsFrom } = kitGaps(guidance?.payload?.guidance?.gapsToClose, ctx.weakSkills);

      const [found, profile] = await Promise.all([
        Promise.all(planned.map(async (s) => ({ for: s.for, ...(await cachedSearch(s, NET_RESULTS)) }))),
        resolveFieldProfile(horus, field, { userRef: auth.userId, userToken: auth.jwt }),
      ]);
      const candidates = netCandidates({ searches: found, city, today });
      const searchesFailed = found.length > 0 && found.every((f) => f.failed);

      let built = rankedNet([]);
      let pickedBy: Networking["pickedBy"] = "none";
      let reason: string | undefined;
      let model: string | undefined;

      if (candidates.length) {
        try {
          const { system, user, schema } = networkingPrompt({
            field,
            level,
            city,
            state: known?.state,
            today,
            gaps,
            gapsFrom,
            candidates,
            ctx,
          });
          const res = await horus.infer({
            task: "grow.pick_networking",
            system,
            messages: [{ role: "user", content: user }],
            schema,
            schemaName: "Networking",
            model: "fast",
            temperature: 0.2,
            userRef: auth.userId,
            userToken: auth.jwt,
          });
          const applied = applyNetPicks(candidates, res.data);
          // As for the kit: an answer that isn't one, or names only ids that don't exist,
          // couldn't be read, so the search order stands in; an empty one is the coach's verdict.
          if (!applied.answered || (applied.named > 0 && applied.picked === 0)) {
            throw new Error("the coach's answer named no candidate");
          }
          if (applied.picked > 0) {
            built = applied;
            pickedBy = "coach";
            model = res.model;
          }
        } catch {
          built = rankedNet(candidates);
          pickedBy = "ranked";
          reason = "in the search engine's order: the coach couldn't review these";
        }
      }

      if (netCount(built) === 0) {
        pickedBy = "none";
        reason = searchesFailed
          ? "the web search is unavailable right now"
          : candidates.length
            ? "nothing good enough turned up"
            : city === "Online"
              ? "nothing online with a date turned up"
              : `nothing with a date turned up for ${city}`;
      }

      const { events, online, groups, tips } = built;
      const networking: Networking = {
        field,
        city,
        events,
        online,
        groups,
        tips,
        browse: browseLinks({ field, city, state: known?.state, tech: techJob(profile) }),
        gapsFrom,
        pickedBy,
        ...(reason && { reason }),
        builtAt: new Date().toISOString(),
      };

      // A refresh never swaps the saved page for one with less on it, for the same city.
      if (pickedBy !== "coach") {
        const current = await latestSaved<{ networking?: { pickedBy?: unknown; city?: unknown } }>(
          auth.db,
          auth.userId,
          "networking",
          field,
          city,
        );
        const had = current?.payload?.networking;
        if (had && had.city === city && kitRank(had.pickedBy) > kitRank(pickedBy)) {
          return err(
            pickedBy === "ranked"
              ? "The coach couldn't review new events just now, so your saved page is unchanged. Try Refresh again later."
              : searchesFailed
                ? "The web search is unavailable right now, so your saved page is unchanged. Try Refresh again later."
                : "Nothing new turned up just now, so your saved page is unchanged.",
          );
        }
      }

      // Nothing found isn't saved: the next visit should look again, not open on nothing.
      const recommendationId =
        pickedBy === "none"
          ? null
          : await saveResult(auth.db, auth.userId, {
              type: "networking",
              title: `Networking: ${field}, ${city}`,
              description: gapsFrom === "guidance" ? "With the gaps in their latest Guidance read" : null,
              subject: field,
              // One saved page per city: building Melbourne doesn't replace Sydney's.
              level: city,
              payload: { networking },
            });

      return ok({
        networking,
        recommendationId,
        _meta: {
          ...(model && { model }),
          searches: planned.length,
          searchesFailed,
          candidates: candidates.length,
          picks: netCount(built),
        },
      });
    },
  );

  // ── find_communities ────────────────────────────────────────────────────
  server.registerTool(
    "find_communities",
    {
      title: "Find online groups to join for the learner's job",
      description:
        "Networking → Groups to join, for the learner's job near their city (or online): the Facebook groups, subreddits and LinkedIn groups where people in the job talk, the city's first, then Australia's. Found with the web search (group pages are never fetched) and chosen by the coach, which can only pick what the searches returned. Saved, so the site opens on it.",
      inputSchema: S.networkingInput,
    },
    async (args) => {
      const ctx = await assembleLearnerContext(auth.db, auth.userId, { field: args.field });
      const field = (args.field ?? ctx.goal?.targetField ?? ctx.targetField ?? ctx.job?.title)?.trim();
      if (!field) return err("Which job is this for? Pass `field`, or set a career goal first.");
      const known = cityOf(args.city);
      const city = /^online$/i.test(args.city) ? "Online" : (known?.name ?? args.city);
      const level = args.seniority?.trim() || ctx.goal?.seniority || ctx.targetSeniority || null;
      const planned = communitySearches({ field, city });
      // As for events: only searches that haven't run today count towards the hour's allowance.
      if (planned.some((s) => !isCached(s, NET_RESULTS)) && !allowNewSearch(`groups:${auth.userId}`)) {
        return err("You've looked for groups a few times in the last hour. Try again a little later.");
      }

      const found = await Promise.all(planned.map((s) => cachedSearch(s, NET_RESULTS)));
      const candidates = communityCandidates({ searches: found, city, state: known?.state });
      const searchesFailed = found.length > 0 && found.every((f) => f.failed);

      let groups: Communities["groups"] = [];
      let pickedBy: Communities["pickedBy"] = "none";
      let reason: string | undefined;
      let model: string | undefined;
      if (candidates.length) {
        try {
          const { system, user, schema } = communitiesPrompt({ field, level, city, state: known?.state, candidates });
          const res = await horus.infer({
            task: "grow.pick_communities",
            system,
            messages: [{ role: "user", content: user }],
            schema,
            schemaName: "Communities",
            model: "fast",
            temperature: 0.2,
            userRef: auth.userId,
            userToken: auth.jwt,
          });
          const applied = applyCommunityPicks(candidates, res.data);
          if (!applied.answered || (applied.named > 0 && applied.picked === 0)) {
            throw new Error("the coach's answer named no candidate");
          }
          // An empty answer is the coach's verdict: nothing good enough.
          groups = applied.groups;
          pickedBy = groups.length ? "coach" : "none";
          model = res.model;
        } catch {
          groups = rankedCommunities(candidates);
          pickedBy = "ranked";
          reason = "in the search engine's order: the coach couldn't review these";
        }
      }
      if (groups.length === 0) {
        pickedBy = "none";
        reason = searchesFailed
          ? "the web search is unavailable right now"
          : candidates.length
            ? "nothing good enough turned up"
            : "no groups for the job turned up";
      }

      const communities: Communities = { field, city, groups, pickedBy, ...(reason && { reason }), builtAt: new Date().toISOString() };

      // As for events: a refresh never swaps the saved groups for fewer, for the same city.
      if (pickedBy !== "coach") {
        const current = await latestSaved<{ communities?: { pickedBy?: unknown; city?: unknown } }>(
          auth.db,
          auth.userId,
          "net_communities",
          field,
          city,
        );
        const had = current?.payload?.communities;
        if (had && had.city === city && kitRank(had.pickedBy) > kitRank(pickedBy)) {
          return err(
            searchesFailed
              ? "The web search is unavailable right now, so your saved groups are unchanged. Try again later."
              : "Nothing new turned up just now, so your saved groups are unchanged.",
          );
        }
      }

      const recommendationId =
        pickedBy === "none"
          ? null
          : await saveResult(auth.db, auth.userId, {
              type: "net_communities",
              title: `Groups to join: ${field}, ${city}`,
              subject: field,
              level: city,
              payload: { communities },
            });

      return ok({
        communities,
        recommendationId,
        _meta: { ...(model && { model }), searches: planned.length, searchesFailed, candidates: candidates.length, picks: groups.length },
      });
    },
  );

  // ── prep_event ──────────────────────────────────────────────────────────
  server.registerTool(
    "prep_event",
    {
      title: "Get the learner ready for one networking event",
      description:
        "Networking → Get ready, for one event on the learner's page: what they'll say when someone asks what they do (first person, from their own résumé and practice stories only), questions to ask the people there, and one thing to look up first. The event is only a description, from the page; who the learner is comes from their sign-in. One model call, no searches. Saved against the event's link, so the page opens on it.",
      inputSchema: S.eventPrepInput,
    },
    async (args) => {
      const ctx = await assembleLearnerContext(auth.db, auth.userId, { field: args.field });
      const field = (args.field ?? ctx.goal?.targetField ?? ctx.targetField ?? ctx.job?.title)?.trim();
      if (!field) return err("Which job is this for? Pass `field`, or set a career goal first.");
      const level = args.seniority?.trim() || ctx.goal?.seniority || ctx.targetSeniority || null;

      const { system, user, schema } = eventPrepPrompt({ field, level, event: args.event, ctx });
      const res = await horus.infer({
        task: "grow.event_prep",
        system,
        messages: [{ role: "user", content: user }],
        schema,
        schemaName: "EventPrep",
        model: "deep",
        temperature: 0.4,
        userRef: auth.userId,
        userToken: auth.jwt,
      });
      const prep = readPrep(res.data);
      if (!prep) return err("The coach couldn't get this ready just now. Try again in a moment.");

      // The exact link and job go in too: the subject is filed lower-cased and shortened, so the
      // site only shows a saved one for the event (and job) it was written for.
      const recommendationId = await saveResult(auth.db, auth.userId, {
        type: "event_prep",
        title: `Get ready: ${args.event.title}`,
        subject: args.event.url,
        payload: { prep, url: args.event.url, field, preparedAt: new Date().toISOString() },
      });
      return ok({ prep, field, recommendationId, _meta: { model: res.model } });
    },
  );

  // ── follow_up_event ─────────────────────────────────────────────────────
  server.registerTool(
    "follow_up_event",
    {
      title: "Write a note to each person the learner met at an event",
      description:
        "Networking, after an event: a short note for each person the learner met (at most five), to send with a LinkedIn invitation, from what they noted about each. Never invents what was said. One model call; not saved here, as the site keeps the notes with the event.",
      inputSchema: S.eventFollowUpInput,
    },
    async (args) => {
      // The page sends the job; only without one is the learner's context read for it.
      const ctx = args.field ? null : await assembleLearnerContext(auth.db, auth.userId, {});
      const field = args.field?.trim() || ctx?.goal?.targetField || ctx?.targetField || null;
      const { system, user, schema } = followUpPrompt({ field, event: args.event, people: args.people });
      const res = await horus.infer({
        task: "grow.event_follow_up",
        system,
        messages: [{ role: "user", content: user }],
        schema,
        schemaName: "FollowUpNotes",
        model: "fast",
        temperature: 0.5,
        userRef: auth.userId,
        userToken: auth.jwt,
      });
      const notes = readNotes(res.data, args.people);
      if (!notes.length) return err("The coach couldn't write these just now. Try again in a moment.");
      return ok({ notes, _meta: { model: res.model } });
    },
  );
}
