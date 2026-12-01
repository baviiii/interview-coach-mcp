import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { assembleLearnerContext } from "../context/assemble.js";
import { saveResult } from "../context/saved-results.js";
import { readLinkedIn } from "../domain/linkedin.js";
import { linkedinPrompt } from "../domain/prompts.js";
import * as S from "../schemas.js";
import { err, ok } from "./_util.js";
import type { ToolDeps } from "./interview.js";

/** Less than this, between the résumé and the LinkedIn text, is too little to write a profile from. */
const ENOUGH_TO_WRITE = 100;

/**
 * Craft → LinkedIn: the learner's profile written for the job they're going
 * for (see domain/linkedin.ts). One model call, no searches. Saved against the
 * job, so the page opens on the last one written.
 */
export function registerLinkedInTools(server: McpServer, deps: ToolDeps): void {
  const { auth, horus } = deps;

  server.registerTool(
    "write_linkedin",
    {
      title: "Write the learner's LinkedIn profile for their job",
      description:
        "Craft → LinkedIn: three headlines, an About section, each job rewritten for LinkedIn, skills (the first five as Top skills), job titles for Open to work and, when the learner's LinkedIn as it is now is given, what to fix on it. Written for the job they're going for from their résumé and their LinkedIn text, which the page sends; who the learner is comes from their sign-in. Never adds a job, a number or a skill they didn't give. One model call; saved, so the page opens on it.",
      inputSchema: S.linkedinInput,
    },
    async (args) => {
      const resume = args.resume?.trim() || undefined;
      const linkedin = args.linkedin?.trim() || undefined;
      if ((resume?.length ?? 0) + (linkedin?.length ?? 0) < ENOUGH_TO_WRITE) {
        return err("Pick a résumé or add your LinkedIn first: there isn't enough to write from yet.");
      }
      const ctx = await assembleLearnerContext(auth.db, auth.userId, { field: args.field });
      const field = (args.field ?? ctx.goal?.targetField ?? ctx.targetField ?? ctx.job?.title)?.trim();
      if (!field) return err("Which job is this for? Pass `field`, or set a career goal first.");
      const level = args.seniority?.trim() || ctx.goal?.seniority || ctx.targetSeniority || null;

      const { system, user, schema } = linkedinPrompt({ field, level, resume, linkedin });
      const res = await horus.infer({
        task: "craft.linkedin",
        system,
        messages: [{ role: "user", content: user }],
        schema,
        schemaName: "LinkedInProfile",
        model: "deep",
        temperature: 0.4,
        userRef: auth.userId,
        userToken: auth.jwt,
      });
      const draft = readLinkedIn(res.data, { resume, linkedin, field });
      if (!draft) return err("The coach couldn't write this just now. Try again in a moment.");

      // What it was written from, for the page to say; never the texts themselves.
      const from = { ...(resume && args.resumeName && { resume: args.resumeName }), linkedin: Boolean(linkedin) };
      const recommendationId = await saveResult(auth.db, auth.userId, {
        type: "linkedin_profile",
        title: `LinkedIn: ${field}`,
        subject: field,
        payload: { linkedin: draft, field, from, writtenAt: new Date().toISOString() },
      });
      return ok({ linkedin: draft, field, from, recommendationId, _meta: { model: res.model } });
    },
  );
}
