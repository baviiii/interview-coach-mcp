/**
 * The exact JSON each interview call must return, as JSON Schema.
 *
 * Without a schema the model is only made to return "a JSON object", and it
 * can stop after the first section it writes — that is how interviews started
 * with no questions on 2026-11-01. With one, Horus makes the model fill these
 * fields, in this order. Each shape mirrors the "Return ONLY JSON" block of
 * its prompt in prompts.ts, and the prompt function returns it alongside the
 * text, built from the same inputs, so the two can't drift apart.
 *
 * Types are kept loose (strings, not enums) where the prompt already pins the
 * value: the schema guarantees the fields are there; the prompt and the
 * server's own checks decide what goes in them.
 */

export type JsonSchema = Record<string, unknown>;

const str = (description?: string): JsonSchema => ({ type: "string", ...(description && { description }) });
const num = (): JsonSchema => ({ type: "number" });
const bool = (): JsonSchema => ({ type: "boolean" });
const list = (items: JsonSchema): JsonSchema => ({ type: "array", items });
/** Every property listed is required unless named in `optional`. */
function obj(properties: Record<string, JsonSchema>, optional: string[] = []): JsonSchema {
  return { type: "object", properties, required: Object.keys(properties).filter((k) => !optional.includes(k)) };
}
const nullable = (schema: JsonSchema): JsonSchema => ({ ...schema, type: [schema.type, "null"] });

const question = (extra: Record<string, JsonSchema> = {}): JsonSchema =>
  obj(
    {
      id: num(),
      question: str(),
      stage: str(),
      type: str(),
      difficulty: str(),
      category: str(),
      skillsTested: list(str()),
      expectedTopics: list(str()),
      ...extra,
      whyThisQuestion: str(),
      followUps: list(str()),
    },
    ["category", "skillsTested", "expectedTopics", "whyThisQuestion", "followUps", ...Object.keys(extra)],
  );

/** generateQuestionsPrompt: the questions first, then the short analysis. */
export function questionsShape(): JsonSchema {
  return obj(
    {
      questions: list(
        question({ timeAllocationMinutes: num(), signalsSought: list(str()) }),
      ),
      analysis: obj({ roleUnderstanding: str(), keyCompetencies: list(str()) }),
    },
    ["analysis"],
  );
}

/** nextQuestionPrompt: one question. */
export function nextQuestionShape(): JsonSchema {
  return question();
}

const dimension = obj({ score: num(), note: str() });
const STAR_PART = "present|thin|missing";

/** evaluateAnswerPrompt. Story questions add the STAR read; `askCompetency` when the slot didn't name one. */
export function evaluationShape(opts: { star: boolean; askCompetency: boolean }): JsonSchema {
  const story: Record<string, JsonSchema> = opts.star
    ? {
        starBreakdown: obj({
          situation: str(STAR_PART),
          task: str(STAR_PART),
          action: str(STAR_PART),
          result: str(STAR_PART),
          reflection: str(STAR_PART),
          note: str(),
        }),
        starQuotes: list(obj({ part: str(), quote: str("an exact, contiguous quote from their answer") })),
        ...(opts.askCompetency && { competency: nullable(str("the competency key, or null")) }),
        storyTitle: str(),
      }
    : {};
  return obj(
    {
      score: num(),
      scoreBreakdown: obj({ content: dimension, communication: dimension, behavioral: dimension, strategic: dimension }),
      cap: nullable(obj({ max: num(), reason: str() })),
      rubricApplied: str(),
      ...story,
      skillsAssessed: list(obj({ skill: str(), proficiencyDemonstrated: num(), evidence: str() })),
      validation: obj({ strengths: list(str()), missing: list(str()), redFlags: list(str()) }),
      improvedAnswer: obj({ rewritten: str(), keyChanges: list(str()) }),
      coachingTips: list(obj({ priority: str("high|medium|low"), tip: str() })),
      followUpQuestion: str(),
      suggestedFollowup: str(),
    },
    ["rubricApplied", "followUpQuestion", "suggestedFollowup"],
  );
}

/** suggestResourcesPrompt: the coach's own picks, and (Australia) which skills call for accredited training. */
export function suggestionsShape(opts: { accreditedTraining: boolean }): JsonSchema {
  return obj(
    {
      resources: list(
        obj(
          {
            title: str(),
            type: str("practice|reading|project|course|community"),
            forSkill: str(),
            whyRecommended: str(),
            priority: num(),
            howToFind: str(),
            url: nullable(str("the exact page, only when sure it exists")),
            search: str("3-7 words to search the web for it"),
          },
          ["forSkill", "priority", "howToFind"],
        ),
      ),
      ...(opts.accreditedTraining && {
        accreditedTraining: list(obj({ skill: str(), searchTerm: str() })),
      }),
    },
  );
}

/** videoPickPrompt: the videos worth watching, best first; none when nothing is good enough. */
export function videoPicksShape(): JsonSchema {
  return obj({
    picks: list(obj({ id: str("the candidate's id, exactly"), why: str("one sentence: what they'll learn") })),
  });
}

/**
 * certificationRecommendPrompt. Without it a model once returned the whole
 * "recommendations" list as one JSON string, and the site drew every
 * character of it as a step (2026-11-06).
 */
export function certificationPlanShape(): JsonSchema {
  return obj({
    recommendations: list(
      obj(
        {
          certificationId: nullable(str()),
          name: str(),
          issuer: str("who awards it"),
          issuerDomain: nullable(str("the issuer's main website domain, e.g. aws.amazon.com")),
          priority: num(),
          source: str(),
          whyThisOne: str(),
          prepPlan: str(),
          estimatedWeeks: num(),
          examCostAud: nullable(num()),
          costIsEstimate: bool(),
          roi: str(),
        },
        ["certificationId", "issuerDomain", "source", "costIsEstimate"],
      ),
    ),
    skipForNow: list(obj({ name: str(), why: str() })),
    sequencingNote: str(),
  });
}

/** brandSitesPrompt: each numbered item's organisation's website, or null. */
export function brandSitesShape(): JsonSchema {
  return obj({
    sites: list(obj({ id: str("the item's number, exactly"), domain: nullable(str("a bare domain like ahpra.gov.au")) })),
  });
}

/** webPickPrompt: the discussions and the guides worth opening, best first. */
export function webPicksShape(): JsonSchema {
  const pick = obj({ id: str("the candidate's id, exactly, e.g. D2 or G1"), why: str("one sentence: what they'll get from it") });
  return obj({ discussions: list(pick), guides: list(pick) });
}

/**
 * resourceKitPrompt. Every pick names a numbered candidate, so the answer only
 * carries ids, kinds and the coach's lines; the links come from the searches.
 * "startWith" is an object with an empty id for none, not a nullable object.
 */
export function resourceKitShape(): JsonSchema {
  const lines = {
    kind: str("guide|course|standard|reference|discussion|community|tool"),
    why: str("one sentence to the learner: what they'll get from it"),
    get: str("what they'll be able to do after it"),
    effort: str("about how long it takes"),
    cost: str("free|free-tier|through-work|paid, or an empty string"),
    when: str("now|next|later"),
  };
  const pick = obj({ id: str("a candidate's id, exactly, e.g. C4"), ...lines });
  return obj({
    startWith: obj({ id: str("a candidate's id, or an empty string for none"), ...lines }),
    gaps: list(obj({ gap: num(), picks: list(pick) })),
    official: list(pick),
    guides: list(pick),
    watchSkill: nullable(str("2-5 words naming a skill")),
    tips: list(obj({ tip: str(), basedOn: nullable(str("a candidate's id")) })),
  });
}

/** shelfPrompt: things the coach names from what it knows; code checks each one before it's kept. */
export function shelfShape(): JsonSchema {
  return obj({
    items: list(
      obj({
        kind: str("book|course|practice|docs"),
        title: str("exactly as on the cover, or as the page shows it"),
        by: str("a book's authors; otherwise who runs or publishes it"),
        url: str("https, or an empty string for a book without a free online edition"),
        why: str("one sentence to the learner"),
        get: str("what they'll be able to do after it"),
        effort: str("about how long it takes"),
        cost: str("free|free-tier|through-work|paid"),
        when: str("now|next|later"),
        use: str("where to start or what to skip, or an empty string"),
        forGaps: list(num()),
      }),
    ),
  });
}

/**
 * networkingPrompt. One list of picks, not a list per section: asked for
 * events, online and groups apart, the model answered only "events" (and put
 * groups in it), 2026-11-29. Code files each pick by what its candidate is.
 */
export function networkingShape(): JsonSchema {
  return obj({
    picks: list(
      obj({
        id: str("a candidate's id, exactly, e.g. C4"),
        kind: str("an event: meetup|networking|workshop|talk|conference|careers|social; a group: professional body|meetup group|community|union|network"),
        why: str("one sentence to the learner: why this one, for them"),
      }),
    ),
    tips: list(obj({ tip: str(), basedOn: nullable(str("a candidate's id")) })),
  });
}

/** communitiesPrompt: the online groups worth joining, best first. */
export function communitiesShape(): JsonSchema {
  return obj({
    picks: list(
      obj({
        id: str("a candidate's id, exactly, e.g. C4"),
        why: str("one sentence to the learner: why this group, for them"),
      }),
    ),
  });
}

/** linkedinPrompt: the learner's LinkedIn profile, part by part, in the order LinkedIn shows it. */
export function linkedinShape(): JsonSchema {
  return obj({
    headlines: list(str("at most 220 characters, the job first")),
    about: str("3 to 5 short paragraphs, first person"),
    roles: list(
      obj({
        title: str("exactly as their record has it"),
        company: str("exactly as their record has it"),
        text: str("first person; lines starting with \"• \""),
        skills: list(str()),
      }),
    ),
    skills: list(str("a skill their own record shows")),
    openTo: list(str("a job title")),
    fixes: list(obj({ what: str("the part, and what's wrong with it"), fix: str("what to do, starting with a verb") })),
  });
}

/** eventPrepPrompt: Networking → Get ready, for one event. */
export function eventPrepShape(): JsonSchema {
  return obj({
    intro: str("2 or 3 short sentences in the first person, at most 55 words, from their résumé only"),
    questions: list(str("one question to ask someone at this event")),
    beforeYouGo: str("one thing to look up or get ready first"),
    missing: nullable(str("what to add to their résumé to make the intro stronger, starting with a verb")),
  });
}

/** followUpPrompt: a note to each person met at an event, in the order given. */
export function followUpShape(): JsonSchema {
  return obj({ notes: list(obj({ name: str("the person's name, as given"), note: str("at most 180 characters") })) });
}

/** finalEvaluationPrompt. Each round type adds its own section (see debriefFraming). */
export function debriefShape(roundType: string): JsonSchema {
  const extra: Record<string, JsonSchema> =
    roundType === "behavioral"
      ? {
          storyBank: list(obj({ competency: str(), story: str(), verdict: str("strong|usable|weak") })),
          missingStories: list(str()),
        }
      : roundType === "technical"
        ? { depthMap: list(obj({ topic: str(), verdict: str("solid|shaky|gap"), evidence: str() })) }
        : roundType === "screen"
          ? { screenVerdict: str(), recruiterNote: str() }
          : {};
  return obj({
    overallScore: num(),
    grade: str(),
    readiness: str(),
    recommendation: str(),
    executiveSummary: str(),
    stageBreakdown: list(obj({ stage: str(), score: num(), verdict: str() })),
    strengths: obj({ top: list(str()), notable: list(str()) }),
    developmentAreas: obj({ critical: list(str()), important: list(str()) }),
    competencyMatrix: list(obj({ competency: str(), score: num(), level: str(), developmentNeeded: bool() })),
    improvementPlan: obj({ immediate: list(obj({ area: str(), action: str(), timeline: str() })) }),
    nextSessionFocus: obj({ skills: list(str()), questionTypes: list(str()), why: str() }),
    untested: list(str()),
    ...extra,
  });
}
