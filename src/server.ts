import { randomUUID } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Request, type Response } from "express";

import { getGrounding } from "./adapters/grounding/index.js";
import { getModelProvider } from "./adapters/horus/index.js";
import { mintVoiceSession } from "./adapters/horus/voice.js";
import { getResearch } from "./adapters/research/index.js";
import { config } from "./config.js";
import { AppError, toolErrorStatus } from "./errors.js";
import { authenticate, extractBearer, type AuthContext } from "./server/auth.js";
import { buildServer } from "./server/build-server.js";
import { rateLimit } from "./server/rate-limit.js";
import type { ToolDeps } from "./tools/interview.js";

// AUTH_MODE=dev serves a canned identity with no verification — an open
// server. Refuse to boot rather than let a misconfigured deploy go live.
const isProd = process.env.NODE_ENV === "production";
if (isProd && process.env.AUTH_MODE === "dev") {
  console.error("FATAL: AUTH_MODE=dev bypasses all auth and must never run with NODE_ENV=production.");
  process.exit(1);
}
if (isProd && (process.env.CORS_ORIGIN === undefined || process.env.CORS_ORIGIN === "*")) {
  console.warn("WARNING: CORS_ORIGIN is '*' in production — set it to your web app's origin.");
}

const app = express();
app.use(express.json({ limit: "2mb" }));

// CORS — permissive for local dev; set CORS_ORIGIN to your app origin in prod.
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", config.corsOrigin);
  res.header("Access-Control-Allow-Headers", "authorization, content-type");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS, DELETE");
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

// One line per request so prod has a trail: route, status, duration.
app.use((req, res, next) => {
  if (req.path === "/health") return next();
  const startedAt = Date.now();
  res.on("finish", () => {
    console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - startedAt}ms`);
  });
  next();
});

app.use(["/mcp", "/api"], rateLimit({ windowMs: config.limits.rateWindowMs, max: config.limits.rateMax }));

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    name: "interview-coach-mcp",
    horus: config.horus.mode,
    grounding: config.grounding.mode,
    research: config.research.mode,
  });
});

// ── MCP surface (for agents / the turnkey sale) ───────────────────────────
app.post("/mcp", async (req, res) => {
  try {
    const auth = await resolveAuth(req.headers["authorization"]);
    const server = buildServer({ auth, horus: getModelProvider(), grounding: getGrounding(), research: getResearch() });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    sendErr(res, e);
  }
});
app.get("/mcp", (_req, res) => res.status(405).json({ error: "Method not allowed (stateless)" }));
app.delete("/mcp", (_req, res) => res.status(405).json({ error: "Method not allowed (stateless)" }));

// ── REST surface (for CareerCraft's own UI) — SAME brain, simpler shape ────
// Each route runs the corresponding MCP tool in-process (no logic duplication).
// A tool gets the MCP SDK's 60 s unless its route gives it longer.
const rest = (tool: string, opts: { timeoutMs?: number } = {}) => async (req: Request, res: Response) => {
  try {
    const auth = await resolveAuth(req.headers["authorization"]);
    const deps: ToolDeps = { auth, horus: getModelProvider(), grounding: getGrounding(), research: getResearch() };
    res.json(await callTool(deps, tool, (req.body as Record<string, unknown>) ?? {}, opts.timeoutMs));
  } catch (e) {
    sendErr(res, e);
  }
};
app.post("/api/interview/plan", rest("build_interview_plan"));
app.post("/api/interview/questions", rest("generate_contextual_questions"));
app.post("/api/interview/start", rest("start_interview_session"));
app.post("/api/interview/answer", rest("submit_answer"));
app.post("/api/interview/next", rest("next_question"));
app.post("/api/interview/hint", rest("get_interview_hint"));
app.post("/api/interview/finish", rest("finish_interview"));
app.post("/api/interview/selection-criterion", rest("draft_selection_criterion"));
app.post("/api/proven-tips", rest("get_proven_tips"));
app.post("/api/resources", rest("find_proven_resources"));
app.post("/api/resources/rank", rest("rank_learning_resources"));
// When things go wrong a kit can be three model calls in a row (the job's
// profile, the kit, the coach's own suggestions), and Networking two plus its
// searches. Cut off at 60 s, the page would get an error while the build
// carried on and saved a result it never showed. The Lambda itself stops at 300 s.
const SLOW_BUILD_MS = 240_000;
app.post("/api/resources/kit", rest("build_resource_kit", { timeoutMs: SLOW_BUILD_MS }));
app.post("/api/networking", rest("build_networking", { timeoutMs: SLOW_BUILD_MS }));
app.post("/api/networking/groups", rest("find_communities", { timeoutMs: SLOW_BUILD_MS }));
app.post("/api/networking/prep", rest("prep_event"));
app.post("/api/networking/follow-up", rest("follow_up_event"));
app.post("/api/linkedin", rest("write_linkedin"));
app.post("/api/learning/pathway", rest("get_learning_pathway"));
app.post("/api/recommendations/explain", rest("explain_recommendation"));
app.post("/api/analytics/patterns", rest("analyze_patterns"));
app.post("/api/analytics/weekly", rest("weekly_insight"));

// Spoken answers: a short-lived key for the speech service, minted through
// Horus for a signed-in learner (see adapters/horus/voice.ts). Its own limit,
// on top of the general one: every session is paid audio.
app.post(
  "/api/voice/session",
  rateLimit({ windowMs: 60 * 60_000, max: config.limits.voicePerHour }),
  async (req: Request, res: Response) => {
    try {
      const auth = await resolveAuth(req.headers["authorization"]);
      res.json(await mintVoiceSession({ userRef: auth.userId, userToken: auth.jwt }));
    } catch (e) {
      sendErr(res, e);
    }
  },
);

// Career guidance + certification intelligence
app.post("/api/career/guidance", rest("career_guidance"));
app.post("/api/career/roadmap", rest("build_career_roadmap"));
app.post("/api/career/goal", rest("set_career_goal"));
app.post("/api/career/field-preview", rest("describe_field"));
app.post("/api/career/profile", rest("get_career_profile"));
app.post("/api/career/persona/refresh", rest("refresh_persona"));
app.post("/api/career/certifications/analyze", rest("analyze_certifications"));
app.post("/api/career/certifications/recommend", rest("recommend_certifications"));
app.post("/api/career/certifications/log", rest("log_certification"));

// Study engine (plans, spaced-repetition drills, explanations, progress)
app.post("/api/study/plan", rest("build_study_plan"));
app.post("/api/study/drill", rest("next_drill"));
app.post("/api/study/drill/result", rest("record_drill_result"));
app.post("/api/study/explain", rest("explain_concept"));
app.post("/api/study/resource/progress", rest("track_resource_progress"));
app.post("/api/study/videos", rest("find_skill_videos"));
app.post("/api/study/web", rest("find_skill_web_resources"));
app.post("/api/brand/sites", rest("find_brand_sites"));

app.listen(config.port, () => {
  console.log(
    `interview-coach-mcp listening on :${config.port} (horus=${config.horus.mode}, grounding=${config.grounding.mode}, research=${config.research.mode})`,
  );
});

/** Invoke a registered MCP tool in-process and return its parsed JSON payload. */
async function callTool(
  deps: ToolDeps,
  name: string,
  args: Record<string, unknown>,
  timeoutMs?: number,
): Promise<unknown> {
  const server = buildServer(deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "rest-bridge", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const result = await client.callTool({ name, arguments: args }, undefined, timeoutMs ? { timeout: timeoutMs } : undefined);
    const content = (result.content ?? []) as Array<{ type: string; text?: string }>;
    const text = content.find((c) => c.type === "text")?.text;
    if (result.isError) {
      const message = text ?? "Tool error";
      throw new AppError(message, toolErrorStatus(message));
    }
    return text ? JSON.parse(text) : null;
  } finally {
    await client.close();
    await server.close();
  }
}

function sendErr(res: Response, e: unknown) {
  const status = e instanceof AppError ? e.status : 500;
  if (!res.headersSent) {
    res.status(status).json({ error: e instanceof Error ? e.message : "Internal error" });
  }
}

/**
 * AUTH_MODE=dev bypasses Supabase verification AND makes context demo-canned
 * (see context/assemble.ts), so the whole server runs end-to-end with no
 * credentials. Never enable in production.
 */
async function resolveAuth(header: string | undefined): Promise<AuthContext> {
  if (process.env.AUTH_MODE === "dev") {
    const throwingDb = new Proxy({}, { get() { throw new Error("DB unavailable in AUTH_MODE=dev"); } });
    // No real learner token: an empty one isn't forwarded to the model, so a
    // dev server can still use a real model (CareerCraft's infer function
    // rejects a made-up token with 401 "Invalid session").
    return { userId: `dev-${randomUUID()}`, email: null, jwt: "", db: throwingDb as never };
  }
  return authenticate(extractBearer(header));
}
