import { chromium } from "playwright";
import { z } from "zod/v4";
import { env } from "../config/env.js";
import type { StockCard } from "@crm/shared";
import { callClaudeStructured } from "../ai/claudeClient.js";
import { claudeAllowed, recordGeminiUsage } from "./aiBudget.js";

// Tried in order. The free tier regularly answers 503 "model is currently experiencing high
// demand" (confirmed live — that's what left a Make in India job with no cards at all), so a
// busy model is retried briefly and then we fall through to the next one instead of giving up.
const MODELS = ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-2.5-flash"];
const apiUrl = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const RETRYABLE_STATUSES = new Set([429, 500, 503, 504]);
const ATTEMPTS_PER_MODEL = 2;

const MAX_PAGES = 10;

/**
 * Screenshots every page of a view-only Google Drive PDF. Direct download is blocked on these
 * links (the account shares "view only, no download/print/copy"), but the /view page itself still
 * renders on screen under that permission — confirmed live this session — so a headless browser
 * reading the rendered pages works where a plain fetch() of the file bytes would 403.
 */
export async function screenshotPdfPages(driveUrl: string): Promise<Buffer[]> {
  const viewUrl = driveUrl.replace(/\/(edit|preview)?(\?.*)?$/, "/view");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    await page.goto(viewUrl, { waitUntil: "networkidle", timeout: 30_000 });
    await page.waitForTimeout(2500);

    // Drive's PDF viewer has shown both a bare "N / M" indicator and a "Page N of M" one
    // depending on viewer version/locale — match either and pull the total (second number) out.
    const totalPagesText = await page
      .locator("text=/^\\s*(Page\\s*)?\\d+\\s*(\\/|of)\\s*\\d+\\s*$/i")
      .first()
      .textContent()
      .catch(() => null);
    const totalPagesMatch = totalPagesText?.match(/(\d+)\s*$/);
    const totalPages = totalPagesMatch ? parseInt(totalPagesMatch[1], 10) : 1;
    const pageCount = Math.min(Number.isFinite(totalPages) && totalPages > 0 ? totalPages : 1, MAX_PAGES);

    await page.mouse.click(700, 500);
    const shots: Buffer[] = [];
    for (let i = 0; i < pageCount; i++) {
      shots.push(await page.screenshot());
      if (i < pageCount - 1) {
        await page.keyboard.press("PageDown");
        await page.waitForTimeout(700);
      }
    }
    return shots;
  } finally {
    await browser.close();
  }
}

const CARDS_FUNCTION = {
  name: "extracted_stock_cards",
  description: "Structured 'Additions' and 'Removals' cards extracted from a rebalance rationale PDF",
  parameters: {
    type: "object",
    properties: {
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: {
            badge: { type: "string", description: "Short sector/category label, e.g. 'Pharma & Formulations'" },
            title: { type: "string", description: "Descriptive positioning headline — never the company's real name" },
            description: {
              type: "string",
              description: "2-3 short sentences, under 350 characters, written for the client",
            },
          },
          required: ["badge", "title", "description"],
        },
      },
      removals: {
        type: "array",
        description: "One card per stock in the Removals section — empty if there is none",
        items: {
          type: "object",
          properties: {
            badge: { type: "string", description: "Short sector/category label, e.g. 'Cables & Wires'" },
            title: { type: "string", description: "Descriptive positioning headline — never the company's real name" },
            description: {
              type: "string",
              description: "One sentence giving the exit reason the document states — nothing invented",
            },
          },
          required: ["badge", "title", "description"],
        },
      },
    },
    required: ["cards", "removals"],
  },
} as const;

export const SYSTEM_PROMPT = `You extract content from a client-facing portfolio rebalance rationale PDF (screenshotted page by page) to build email cards: one card per newly-added stock ("cards") and one card per removed stock ("removals").

Use the section titled "Additions" (or similar) for cards and the section titled "Removals" (or "Exits", or similar) for removals. Ignore all boilerplate/disclosure/disclaimer pages (SEBI registration numbers, terms and conditions, etc.).

CRITICAL COMPLIANCE RULE (SEBI): the actual company name must NEVER appear anywhere in your output — not in badge, title, or description, for additions and removals alike. Describe the sector, business model and competitive positioning instead. For example, if the document names "Sanghvi Movers Ltd", write something like "Asia's Largest Crane Rental Operator" as the title, never the real name. Never reuse distinctive words from the company's name either, even as a description: for "Krishna Defence & Allied Industries" don't write "Defence & Allied Industries Manufacturer" — write "Defence Equipment Manufacturer". Avoid niche product descriptions that point to a single listed company (e.g. "glass-lined equipment" when only one or two companies make it); use the broader category instead ("Process Equipment Manufacturer"). When unsure, prefer the more generic sector description.

These cards go straight into an email to clients, so write as the portfolio manager speaking to the client. Never refer to the source — no "the document states", "according to the report", "the PDF says", "no further reason is given".

For each addition, write:
- badge: a short sector/category label (2-4 words)
- title: a descriptive positioning headline (not the company name), under 70 characters
- description: 2-3 short sentences, UNDER 350 CHARACTERS in total. Pick only the 2-3 strongest points (market position, the key growth driver, one or two headline figures) — do not try to cover everything in the document. Paraphrase rather than copy, keeping the real numbers/facts. Only use figures the document actually states — never add up or derive new totals.

For each removal, use the same badge/title format and the same anonymization. The description is ONE sentence giving the exit reason the document states, in client-facing words, e.g. "We have exited this position to reallocate capital towards better opportunities." or "We have exited this position to book profits." Do not invent reasons, figures or rationale the document does not give, and do not embellish the stated reason.

If the document has no "Additions" section return an empty cards array; if it has no "Removals" section return an empty removals array.`;

/**
 * Reads a rebalance-rationale PDF from a view-only Drive link and produces SEBI-compliant,
 * anonymized "New Additions" and "Removals" cards — the step that used to require a human to read the PDF and
 * hand-type each card. Called automatically when a Day 2 Rebalance job's portfolio_report_url is
 * saved with no cards yet (see routes/communications.ts); the result lands in the same structured
 * form (StockCardsEditor) so it's still visible and editable, never silently trusted unreviewed.
 * Claude (CLAUDE_MODEL) reads the pages while this month's budget allows (services/aiBudget.ts);
 * Gemini does it otherwise, and also whenever Claude fails or declines — so the cards always get
 * filled. Tested side by side on 4 real PDFs (2026-11-19): Claude kept to the PDF's figures and
 * exit reasons where Gemini embellished them.
 */
export async function extractStockCardsFromPdfUrl(
  driveUrl: string,
): Promise<{ additions: StockCard[]; removals: StockCard[] }> {
  const screenshots = await screenshotPdfPages(driveUrl);
  if (screenshots.length === 0) return { additions: [], removals: [] };

  if (await claudeAllowed()) {
    try {
      return await extractWithClaude(screenshots);
    } catch (err) {
      console.error("[stock-cards] Claude failed, using Gemini instead:", err);
    }
  }
  return extractWithGemini(screenshots);
}

const ClaudeCard = z.object({ badge: z.string(), title: z.string(), description: z.string() });
const ClaudeCards = z.object({ cards: z.array(ClaudeCard), removals: z.array(ClaudeCard) });

async function extractWithClaude(screenshots: Buffer[]): Promise<{ additions: StockCard[]; removals: StockCard[] }> {
  const result = await callClaudeStructured({
    feature: "stock-cards",
    system: SYSTEM_PROMPT,
    content: [
      ...screenshots.map((buf) => ({
        type: "image" as const,
        source: { type: "base64" as const, media_type: "image/png" as const, data: buf.toString("base64") },
      })),
      { type: "text" as const, text: "Extract the Additions and Removals cards from these PDF pages, following the rules above." },
    ],
    schema: ClaudeCards,
  });
  return { additions: result.cards, removals: result.removals };
}

async function extractWithGemini(screenshots: Buffer[]): Promise<{ additions: StockCard[]; removals: StockCard[] }> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured — cannot auto-extract stock cards.");

  const requestBody = JSON.stringify({
    systemInstruction: { role: "system", parts: [{ text: SYSTEM_PROMPT }] },
    contents: [
      {
        role: "user",
        parts: [
          ...screenshots.map((buf) => ({ inlineData: { mimeType: "image/png", data: buf.toString("base64") } })),
          { text: "Extract the Additions and Removals cards from these PDF pages, following the rules above." },
        ],
      },
    ],
    tools: [{ functionDeclarations: [CARDS_FUNCTION] }],
    toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [CARDS_FUNCTION.name] } },
  });

  let response: Response | null = null;
  let usedModel = "";
  let lastError = "";
  outer: for (const model of MODELS) {
    for (let attempt = 0; attempt < ATTEMPTS_PER_MODEL; attempt++) {
      const res = await fetch(`${apiUrl(model)}?key=${env.GEMINI_API_KEY}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });
      if (res.ok) {
        response = res;
        usedModel = model;
        break outer;
      }
      lastError = `${model}: ${res.status} ${await res.text()}`;
      if (!RETRYABLE_STATUSES.has(res.status)) break outer;
      if (attempt < ATTEMPTS_PER_MODEL - 1) await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }

  if (!response) {
    throw new Error(`Gemini stock card extraction failed — the AI service is busy right now, try "Read PDF now" again in a minute. (${lastError.slice(0, 300)})`);
  }

  await recordGeminiUsage("stock-cards", usedModel);
  const data = await response.json();
  const call = data.candidates?.[0]?.content?.parts?.find((p: { functionCall?: unknown }) => p.functionCall)
    ?.functionCall as { args?: { cards?: StockCard[]; removals?: StockCard[] } } | undefined;

  return { additions: call?.args?.cards ?? [], removals: call?.args?.removals ?? [] };
}
