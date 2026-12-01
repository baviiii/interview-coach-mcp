import { z } from "zod";

import { FRAMEWORK_IDS, NSW_LEVELS } from "./domain/competencies.js";
import { FOLLOW_UP_MAX } from "./domain/event-prep.js";
import { SOURCE_MAX } from "./domain/linkedin.js";
import { ROUND_TYPES } from "./domain/interview-loop.js";

/** Tool input shapes (ZodRawShape — plain objects of zod validators, as the
 *  MCP SDK expects). Identity is NEVER an input; it comes from the JWT. */

/** Clamp instead of reject: LLM callers routinely ask for odd counts. */
const loopSize = z.coerce
  .number()
  .int()
  .optional()
  .transform((n) => (n === undefined ? undefined : Math.min(Math.max(n, 1), 10)));

const roundType = z
  .enum(ROUND_TYPES)
  .optional()
  .describe(
    "Which kind of round: full (a mixed final-round loop, the default), behavioral (past situations only, STAR), technical (the work itself), or screen (a recruiter's first phone call: pitch, motivation, salary, logistics).",
  );

const framework = z
  .enum(FRAMEWORK_IDS)
  .optional()
  .describe(
    "Public-sector capability framework the panel marks against: aps (APS Integrated Leadership System) or nsw (NSW Public Sector Capability Framework). Story questions then target its capabilities.",
  );

const frameworkLevel = z.enum(NSW_LEVELS).optional().describe("NSW capability level to pitch story questions at.");

/** A question to ask exactly as given — practising one question again. */
const fixedQuestion = z.object({
  question: z.string().min(5).max(2000),
  stage: z.string().max(40).optional(),
  type: z.string().max(40).optional(),
  difficulty: z.enum(["easy", "medium", "hard", "expert"]).optional(),
  expectedTopics: z.array(z.string().max(200)).max(10).optional(),
  competency: z.string().max(60).optional(),
});

/** A saved job is one of the learner’s own job-tracker applications. */
const JOB_ID_HELP =
  "An application id from the learner’s job tracker (job_applications.id); the coach reads that job’s title, company and description.";

export const buildPlanInput = {
  source: z.object({
    type: z.enum(["saved_job", "paste", "role"]),
    jobId: z.string().uuid().optional().describe(JOB_ID_HELP),
    jobDescription: z.string().max(20000).optional(),
    field: z.string().optional(),
    seniority: z.string().optional(),
  }),
  timeBudgetMinutes: z.number().int().min(15).max(180).optional(),
  rounds: z.array(z.string()).optional(),
};

export const generateQuestionsInput = {
  field: z.string().min(1),
  seniority: z.string().optional(),
  jobId: z.string().uuid().optional().describe(JOB_ID_HELP),
  jobDescription: z.string().max(20000).optional(),
  focusAreas: z.array(z.string()).optional(),
  // Clamp instead of reject: LLM callers routinely ask for 1-2 questions,
  // and a hard minimum turns that into a tool error mid-conversation.
  count: loopSize,
  roundType,
  framework,
  frameworkLevel,
};

export const startSessionInput = {
  field: z.string().min(1),
  seniority: z.string().optional(),
  jobId: z.string().uuid().optional().describe(JOB_ID_HELP),
  jobDescription: z.string().max(20000).optional(),
  // Round focus (e.g. from build_interview_plan) — steers question coverage.
  focusAreas: z.array(z.string().max(200)).max(12).optional(),
  /** How many questions to generate now. */
  questionCount: loopSize,
  /**
   * How long the whole round will be, when that's more than questionCount —
   * Realistic mode generates only the opener and asks the rest adaptively, but
   * the opener must still be slot 1 of the round actually planned.
   */
  plannedCount: loopSize,
  roundType,
  framework,
  frameworkLevel,
  /** Ask these exact questions instead of generating — "practise this question again". */
  fixedQuestions: z.array(fixedQuestion).min(1).max(5).optional(),
  /** Put this competency's story first (practising one story from the library). */
  competency: z.string().max(60).optional(),
};

export const submitAnswerInput = {
  sessionId: z.string().uuid(),
  questionText: z.string().min(1),
  questionType: z.string().optional(),
  answerText: z.string().min(1).max(20000),
  field: z.string().min(1),
  seniority: z.string().optional(),
  expectedTopics: z.array(z.string()).optional(),
  questionId: z.string().uuid().optional(),
  timeTakenSeconds: z.number().int().nonnegative().optional(),
  roundType,
  framework,
  /** 1 for a first answer; 2+ when they're retrying the same question. */
  attempt: z.number().int().min(1).max(20).optional(),
  /** Their last attempt at this question, so feedback can say what changed. */
  previousAnswer: z.string().max(20000).optional(),
  previousScore: z.number().min(0).max(10).optional(),
};

export const nextQuestionInput = {
  sessionId: z.string().uuid(),
  field: z.string().min(1),
  seniority: z.string().optional(),
  // Round focus (e.g. from build_interview_plan) — steers what gets probed next.
  focusAreas: z.array(z.string().max(200)).max(12).optional(),
  /** The round's planned length, so the next slot is the one actually planned. */
  plannedCount: loopSize,
  roundType,
  framework,
  frameworkLevel,
};

export const finishInput = {
  sessionId: z.string().uuid(),
  field: z.string().min(1),
  seniority: z.string().optional(),
  roundType,
  framework,
  plannedCount: loopSize,
  /** Wall-clock length of the session, for the learner's practice-time totals. */
  durationSeconds: z.number().int().nonnegative().max(86400).optional(),
};

export const rankResourcesInput = {
  skills: z.array(z.string()).optional(),
  skillIds: z.array(z.string().uuid()).optional(),
  goal: z.string().optional(),
  maxResults: z.number().int().min(1).max(20).optional(),
};

export const learningPathwayInput = {
  /** Overrides the derived targets (defaults: last debrief → weak skills → field). */
  skills: z.array(z.string().max(100)).max(8).optional(),
  field: z.string().max(100).optional(),
  goal: z.string().max(500).optional(),
  weeks: z.number().int().min(1).max(12).optional(),
  hoursPerWeek: z.number().int().min(1).max(60).optional(),
  /**
   * Something to explore, in the learner's words ("cloud security", "moving
   * into aged care"). The plan is built around it instead of their weakest
   * skills, and saved beside their other plans rather than replacing them.
   */
  explore: z.string().trim().min(2).max(120).optional(),
};

export const skillVideosInput = {
  skill: z.string().min(1).max(100),
  /** The job; defaults to the learner's career goal. */
  field: z.string().max(100).optional(),
  max: z.number().int().min(1).max(3).optional(),
};

export const brandSitesInput = {
  /** Skills, certifications, tools or lines of advice shown on the page; up to 40 at a time. */
  names: z.array(z.string().trim().min(1).max(300)).min(1).max(40),
};

export const skillWebInput = {
  skill: z.string().min(1).max(100),
  /** The job; defaults to the learner's career goal. */
  field: z.string().max(100).optional(),
  max: z.number().int().min(1).max(5).optional(),
};

export const explainInput = {
  recommendationId: z.string().uuid(),
};

const JOB_HELP = "The job being prepared for (e.g. 'Registered Nurse'). Research and proof links follow the job, not the skill.";

export const provenTipsInput = {
  skill: z.string().optional(),
  field: z.string().max(100).optional().describe(JOB_HELP),
  question: z.string().max(4000).optional(),
  count: z.number().int().min(1).max(8).optional(),
};

export const provenResourcesInput = {
  skills: z.array(z.string()).optional(),
  field: z.string().max(100).optional().describe(JOB_HELP),
  goal: z.string().optional(),
  maxResults: z.number().int().min(1).max(12).optional(),
};

export const resourceKitInput = {
  field: z.string().trim().min(1).max(100).optional().describe(JOB_HELP),
  /** Where they are in it ("Junior", "Graduate nurse"), so picks suit their stage. */
  seniority: z.string().trim().max(60).optional(),
};

export const networkingInput = {
  field: z.string().trim().min(1).max(100).optional().describe(JOB_HELP),
  seniority: z.string().trim().max(60).optional(),
  /** Only a search term: who the learner is comes from their sign-in, never from here. */
  city: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .describe('The Australian city to find events near, e.g. "Sydney" or "Geelong", or "Online" for online events only'),
};

/** One event from the learner's Networking page, as the page shows it: only a description, never who they are. */
const netEventRef = z.object({
  title: z.string().trim().min(2).max(200),
  url: z
    .string()
    .trim()
    .max(2048)
    .regex(/^https?:\/\/\S+$/i, "the event's web link"),
  site: z.string().trim().max(120).optional(),
  kind: z.string().trim().max(40).optional(),
  /** As the page shows it: "Thursday 4 December 2026 · 6:00 pm". */
  when: z.string().trim().max(120).optional(),
  /** The city, or "Online". */
  place: z.string().trim().max(60).optional(),
  why: z.string().trim().max(500).optional(),
  /** The listing's own words, as the page shows them. */
  about: z.string().trim().max(1000).optional(),
});

export const eventPrepInput = {
  field: z.string().trim().min(1).max(100).optional().describe(JOB_HELP),
  seniority: z.string().trim().max(60).optional(),
  event: netEventRef,
};

export const eventFollowUpInput = {
  field: z.string().trim().min(1).max(100).optional().describe(JOB_HELP),
  event: netEventRef,
  /** Who they met, with what they'd like the note to mention: their own shorthand. */
  people: z
    .array(z.object({ name: z.string().trim().min(1).max(80), note: z.string().trim().max(300).optional() }))
    .min(1)
    .max(FOLLOW_UP_MAX),
};

/**
 * Craft → LinkedIn. Both texts describe the learner and come from them (the
 * site turns a saved résumé into text, and reads LinkedIn's "Save to PDF"
 * file in the browser); who the learner is comes from their sign-in.
 */
export const linkedinInput = {
  field: z.string().trim().min(1).max(100).optional().describe(JOB_HELP),
  seniority: z.string().trim().max(60).optional(),
  resume: z.string().trim().max(SOURCE_MAX).optional().describe("Their résumé as text"),
  /** The résumé's name in My Résumés, to show on the page. */
  resumeName: z.string().trim().max(120).optional(),
  linkedin: z
    .string()
    .trim()
    .max(SOURCE_MAX)
    .optional()
    .describe('Their LinkedIn as it is now: the text of LinkedIn\'s "Save to PDF", or what they pasted'),
};

export const analyzePatternsInput = {
  field: z.string().optional(),
  seniority: z.string().optional(),
};

export const weeklyInsightInput = {
  field: z.string().optional(),
  seniority: z.string().optional(),
};

/* ── career.* ─────────────────────────────────────────────────────────────── */

export const careerGuidanceInput = {
  question: z.string().max(4000).optional(),
  targetRole: z.string().max(200).optional(),
  targetField: z.string().max(100).optional(),
  horizonMonths: z.number().int().min(1).max(36).optional(),
};

export const analyzeCertificationsInput = {
  targetRole: z.string().max(200).optional(),
  targetField: z.string().max(100).optional(),
};

export const recommendCertificationsInput = {
  targetField: z.string().max(100).optional(),
  seniority: z.string().max(50).optional(),
  /** Australian dollars. */
  budgetAud: z.number().nonnegative().max(150000).optional(),
  /** Older clients sent US dollars. */
  budgetUsd: z.number().nonnegative().max(100000).optional(),
  hoursPerWeek: z.number().int().min(1).max(60).optional(),
  count: z.number().int().min(1).max(5).optional(),
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

export const logCertificationInput = {
  name: z.string().min(2).max(200),
  issuer: z.string().max(200).optional(),
  issueDate: isoDate.optional(),
  expiryDate: isoDate.optional(),
  credentialId: z.string().max(200).optional(),
  credentialUrl: z.string().url().max(500).optional(),
};

export const setCareerGoalInput = {
  targetField: z.string().min(1).max(100),
  targetRole: z.string().max(200).optional(),
  seniority: z.string().max(50).optional(),
  jobRoleType: z.string().max(100).optional(),
  interviewTypes: z.array(z.string().max(50)).max(10).optional(),
};

export const describeFieldInput = {
  field: z.string().min(1).max(100),
};

export const buildRoadmapInput = {
  // Optional: the tool falls back to the learner's stated goal / target job, so
  // the UI doesn't have to re-ask for something they already told us.
  targetRole: z.string().min(2).max(200).optional(),
  targetField: z.string().max(100).optional(),
  horizonWeeks: z.number().int().min(2).max(52).optional(),
  hoursPerWeek: z.number().int().min(1).max(60).optional(),
};

/* ── study.* ──────────────────────────────────────────────────────────────── */

export const buildStudyPlanInput = {
  skills: z.array(z.string().max(100)).max(8).optional(),
  weeks: z.number().int().min(1).max(12).optional(),
  hoursPerWeek: z.number().int().min(1).max(60).optional(),
  goal: z.string().max(500).optional(),
};

export const nextDrillInput = {
  skill: z.string().max(100).optional(),
  field: z.string().max(100).optional(),
  /** A task from the learner's study plan to build the drill around ("Flashcards on Active Record query methods…"). */
  focus: z.string().trim().max(600).optional(),
};

export const recordDrillResultInput = {
  skill: z.string().min(1).max(100),
  score: z
    .number()
    .min(0)
    .max(10)
    .optional()
    .describe("Self-rated, 0-10. Ignored when answerText is given: the coach marks the answer instead."),
  answerText: z.string().max(8000).optional().describe("The learner's answer to the drill, for the coach to mark."),
  drill: z
    .object({
      prompt: z.string().min(5).max(4000),
      type: z.string().max(40).optional(),
      difficulty: z.string().max(20).optional(),
      idealAnswerPoints: z.array(z.string().max(500)).max(12).optional(),
    })
    .optional()
    .describe("The drill the answer is for, as next_drill returned it. Required with answerText."),
  field: z.string().max(100).optional(),
  drillType: z.string().max(50).optional(),
  notes: z.string().max(2000).optional(),
};

export const explainConceptInput = {
  concept: z.string().min(2).max(200),
  level: z.enum(["eli5", "working", "interview"]).optional(),
  field: z.string().max(100).optional(),
};

export const trackResourceProgressInput = {
  resourceId: z.string().uuid().optional().describe("A learning_resources row. Pass this or url."),
  url: z.string().url().max(2000).optional().describe("A link the coach found or suggested. Pass this or resourceId."),
  title: z.string().max(300).optional(),
  provider: z.string().max(120).optional(),
  skill: z.string().max(100).optional().describe("The skill finishing it counts towards (a pathway item's forSkill)."),
  status: z.enum(["saved", "in_progress", "completed"]),
  progressPercent: z.number().int().min(0).max(100).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  notes: z.string().max(2000).optional(),
};

/* ── selection criteria ───────────────────────────────────────────────────── */

export const selectionCriterionInput = {
  /** The criterion as the ad or role description words it. */
  criterion: z.string().min(10).max(2000),
  framework,
  frameworkLevel,
  /** Australian applications usually cap each response; 250-350 words is common. */
  wordLimit: z.number().int().min(100).max(1000).optional(),
  jobDescription: z.string().max(20000).optional(),
  /** Build from this story in their library rather than letting the coach pick. */
  competency: z.string().max(60).optional(),
};

/* ── interview hint + profile ─────────────────────────────────────────────── */

export const interviewHintInput = {
  sessionId: z.string().uuid().optional(),
  questionText: z.string().min(1).max(4000),
  currentThinking: z.string().max(8000).optional(),
  field: z.string().max(100).optional(),
};

export const refreshPersonaInput = {
  focus: z.string().max(500).optional(),
};
