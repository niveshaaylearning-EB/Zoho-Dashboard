import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The real Anthropic SDK request/parse path, with the Messages API stubbed at the HTTP layer.
// No request leaves this machine; the key below is a placeholder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-ai-"));
process.env.PGLITE_DIR = dir;
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_AUTH_TOKEN;
delete process.env.ANTHROPIC_MODEL;
delete process.env.ANTHROPIC_BASE_URL;
process.env.ANTHROPIC_API_KEY = "sk-ant-test-placeholder";
process.env.AI_CONCURRENCY = "1";
(globalThis as { __jobsDb?: unknown }).__jobsDb = undefined;

const aiResult = {
  fit: { experience: 80, skills: 70, industry: 90, responsibilities: 75, salary: 50, location: 100 },
  summary: "Wealth operations lead role at a broking firm.",
  why_match: ["Led wealth operations teams", "KYC/AML background"],
  missing_skills: ["PMS operations exposure"],
  qualification_fit: "good_fit",
  experience_gap: null,
  salary_assessment: "Salary not disclosed.",
  interview_probability: 35,
  recommendation: "apply",
  recommendation_reason: "Strong overlap with team leadership in wealth operations.",
  recommended_resume_track: "wealth",
};

type Call = { url: string; headers: Headers; body: Record<string, unknown> };
let calls: Call[] = [];
let replies: (() => Response)[] = [];
const message = (content: unknown[], stop_reason = "end_turn") =>
  new Response(
    JSON.stringify({ id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5", content, stop_reason, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }),
    { status: 200, headers: { "content-type": "application/json", "request-id": "req_test" } },
  );
const sse = (events: Record<string, unknown>[]) =>
  new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

beforeAll(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });
      const next = replies.shift();
      if (!next) throw new Error("No stubbed reply left");
      return next();
    }),
  );
});
beforeEach(() => {
  calls = [];
  replies = [];
});

describe("AI matching through the SDK", () => {
  let db: Awaited<ReturnType<typeof import("@/db").getDb>>;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let ids: number[] = [];

  beforeAll(async () => {
    ({ schema } = await import("@/db"));
    db = await (await import("@/db")).getDb();
    ({ eq } = await import("drizzle-orm"));
    const { ingestJobs } = await import("@/lib/ingest");
    const desc =
      "Stock broking firm. Lead the wealth operations team. KYC/AML compliance, client onboarding, MIS reporting, mutual fund and PMS operations. 5-8 years experience.";
    // Ingest only stores jobs; analysis is driven explicitly below.
    const stats = await ingestJobs(
      [
        { title: "Wealth Operations Manager", companyName: "Test Broking A", locationRaw: "Mumbai", description: desc, sourceUrl: "https://example.test/a" },
        { title: "Wealth Operations Team Lead", companyName: "Test Broking B", locationRaw: "Surat", description: desc, sourceUrl: "https://example.test/b" },
      ],
      "manual",
      "Test",
    );
    ids = stats.newIds;
    expect(ids).toHaveLength(2);
  });

  it("sends a structured-output request and stores the AI assessment", async () => {
    const { analyzeJobs } = await import("@/lib/matching");
    replies = [() => message([{ type: "text", text: JSON.stringify(aiResult) }])];
    const out = await analyzeJobs([ids[0]], { force: true });
    expect(out).toMatchObject({ analyzedAi: 1, aiFailures: 0 });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    expect(calls[0].headers.get("authorization")).toBe("Bearer sk-ant-test-placeholder"); // SDK 1.x sends the key as a bearer token
    expect(calls[0].headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    const body = calls[0].body as { model: string; fallbacks: string; thinking?: unknown; output_config: { effort: string; format: { type: string } }; messages: { content: string }[] };
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.fallbacks).toBe("default");
    expect(body.thinking).toBeUndefined(); // always on for this model; depth is set through effort
    expect(body.output_config.effort).toBe("medium");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.messages[0].content).toContain("Salary: Not disclosed");

    const [m] = await db.select().from(schema.jobMatches).where(eq(schema.jobMatches.jobId, ids[0]));
    expect(m).toMatchObject({ method: "ai", model: "claude-opus-5-5", interviewProbability: 35, recommendation: "apply", recommendedResumeTrack: "wealth", qualificationFit: "good_fit", experienceGap: null });
    expect(m.missingSkills).toEqual(["PMS operations exposure"]);
    // Default weights 25/25/15/15/10/10 over the AI's fit scores.
    expect(m.score).toBe(Math.round(0.25 * 80 + 0.25 * 70 + 0.15 * 90 + 0.15 * 75 + 0.1 * 50 + 0.1 * 100));
  });

  it("keeps going after a refusal on one job, scoring that job by rules", async () => {
    const { analyzeJobs } = await import("@/lib/matching");
    replies = [() => message([], "refusal"), () => message([{ type: "text", text: JSON.stringify(aiResult) }])];
    const out = await analyzeJobs(ids, { force: true });
    expect(out).toMatchObject({ analyzedAi: 1, analyzedRules: 1, aiFailures: 1 });
    expect(out.aiErrors[0]).toMatch(/declined/);
    expect(calls).toHaveLength(2);
  });

  it("stops calling the API for the rest of the run when the key is rejected", async () => {
    const { analyzeJobs } = await import("@/lib/matching");
    replies = [() => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), { status: 401, headers: { "content-type": "application/json" } })];
    const out = await analyzeJobs(ids, { force: true });
    expect(out).toMatchObject({ analyzedAi: 0, analyzedRules: 2, aiFailures: 1 });
    expect(out.aiErrors[0]).toMatch(/401/);
    expect(calls).toHaveLength(1);
    const rows = await db.select().from(schema.jobMatches);
    expect(rows.every((r) => r.method === "rules")).toBe(true);
  });
});

describe("streamed text generation", () => {
  const stream = (text: string, stop_reason = "end_turn") =>
    sse([
      { type: "message_start", message: { id: "msg_s", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ]);

  it("returns the streamed text", async () => {
    const { textCall } = await import("@/lib/ai/client");
    replies = [() => stream("Dear Hiring Manager,")];
    const res = await textCall({ system: "Write a cover letter.", user: "Job: …" });
    expect(res).toEqual({ text: "Dear Hiring Manager,", model: "claude-opus-5-5" });
    expect(calls[0].body).toMatchObject({ stream: true, output_config: { effort: "high" } });
  });

  it("refuses to return a cut-off document", async () => {
    const { textCall } = await import("@/lib/ai/client");
    replies = [() => stream("Dear Hiring", "max_tokens")];
    await expect(textCall({ system: "s", user: "u" })).rejects.toThrow(/cut off/);
  });
});
