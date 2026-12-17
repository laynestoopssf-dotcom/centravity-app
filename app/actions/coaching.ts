"use server";

import { GoogleGenAI } from "@google/genai";
import { supabaseAdmin } from "./supabaseAdmin";
import { activeMember, clampText } from "./actionSafety";
import type { CoachingInsightPayload, CoachingInsightResult } from "./coaching.types";
import { DEMO_READ_ONLY_MESSAGE, isPublicDemoViewer } from "./publicDemo";

// =============================================================================
// Server Action: Generate Coaching Insight ("Smart Manager AI")
// -----------------------------------------------------------------------------
// This was originally built against OpenAI, then swapped to the Gemini API's
// free tier on request. A full codebase + git-history audit (all commits,
// both branches, .env.local) turned up zero prior trace of a Gemini
// integration in this repo — no @google/generative-ai or @google/genai import
// anywhere, no GEMINI_API_KEY reference anywhere — so there was nothing to
// restore; this is a fresh implementation using @google/genai, the current
// Google-recommended SDK (the older @google/generative-ai package is
// deprecated/EOL). Everything else about this action — the auth boundary, the
// prompt construction from the producer's live What-If numbers, and the
// crash-proofing — is unchanged from the OpenAI version.
//
// SECURITY: same rule as every other Server Action in this app (see
// onboarding.ts / joinAgency.ts) — the caller's identity is re-derived from
// `accessToken` via supabaseAdmin.auth.getUser(), never trusted from the
// client. This is the only thing standing between this button and letting
// anyone with network access exhaust this agency's Gemini free-tier quota,
// since the prompt itself carries no other authorization check.
//
// LAZY GEMINI CLIENT — same load-bearing reason as supabaseAdmin.ts's lazy
// Supabase client: constructing `new GoogleGenAI(...)` at module load time
// with a missing key would throw before this action's own try/catch starts,
// which crosses the Server Action boundary uncaught and produces Next's
// generic, unhelpful "An error occurred in the Server Components render"
// message in production instead of a real, catchable error.
// =============================================================================

// See app/api/ai/geminiClient.ts's header comment - after two guessed model ids in a
// row turned out wrong (gemini-3.6-flash: 503 overloaded; gemini-1.5-flash: 404, never
// existed for this key), this one was verified directly against the live API with this
// project's real GEMINI_API_KEY rather than guessed again. gemini-flash-lite-latest is
// a Google-maintained alias (always the current Flash-Lite build, can't go stale/404
// the way a dated snapshot eventually will) and confirmed working. Pinned to the same
// id as geminiClient.ts so this and the Coaching Suite don't drift onto two different
// models again.
const GEMINI_MODEL = "gemini-flash-lite-latest";

let cachedGemini: GoogleGenAI | null = null;

function getGemini(): GoogleGenAI {
  if (cachedGemini) return cachedGemini;

  const apiKey = process.env.GEMINI_API_KEY || "";
  if (!apiKey) {
    console.error("[coaching] missing GEMINI_API_KEY");
    throw new Error(
      "Server is misconfigured: missing Gemini credentials. Please contact support."
    );
  }

  cachedGemini = new GoogleGenAI({ apiKey });
  return cachedGemini;
}

// Every field arrives from the browser: numbers are coerced and free text is single-line and capped
// before it reaches the prompt.
const promptNum = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const promptText = (v: unknown, max: number) => clampText(String(v ?? "").replace(/[\r\n]+/g, " ").trim(), max);

function buildPrompt(raw: CoachingInsightPayload): string {
  const payload = {
    ...raw,
    producerName: promptText(raw.producerName, 80),
    role: promptText(raw.role, 40),
    goalCommission: promptNum(raw.goalCommission),
    currentTouches: promptNum(raw.currentTouches),
    currentQuotes: promptNum(raw.currentQuotes),
    currentApps: promptNum(raw.currentApps),
    currentPremium: promptNum(raw.currentPremium),
    closeRate: promptNum(raw.closeRate),
    quoteRate: raw.quoteRate == null ? null : promptNum(raw.quoteRate),
    commissionPerApp: raw.commissionPerApp == null ? null : promptNum(raw.commissionPerApp),
    requiredTouches: promptNum(raw.requiredTouches),
    requiredQuotes: promptNum(raw.requiredQuotes),
    requiredApps: promptNum(raw.requiredApps),
  };
  const timeframeLabel = payload.mode === "ytd" ? "year-to-date trajectory" : "the last 30 days";
  const lines = payload.linesBreakdown && typeof payload.linesBreakdown === "object"
    ? Object.entries(payload.linesBreakdown)
        .slice(0, 20)
        .filter(([, count]) => promptNum(count) > 0)
        .map(([line, count]) => `${promptText(line, 40)}: ${promptNum(count)}`)
        .join(", ") || "no bound policies yet in this window"
    : "not provided";

  return `You are a sharp, encouraging insurance agency sales manager coaching one of your producers.

PRODUCER: ${payload.producerName} (${payload.role})
BASIS: ${timeframeLabel}
GOAL: an extra $${Math.round(payload.goalCommission).toLocaleString()} in commission

CURRENT ACTIVITY (this basis window):
- Touches: ${payload.currentTouches}
- Quotes: ${payload.currentQuotes}
- Bound apps: ${payload.currentApps}
- Premium written: $${Math.round(payload.currentPremium).toLocaleString()}
- Close rate: ${payload.closeRate}%
${payload.quoteRate != null ? `- Quote rate: ${payload.quoteRate}%\n` : ""}${payload.commissionPerApp != null ? `- Commission per app: $${Math.round(payload.commissionPerApp).toLocaleString()}\n` : ""}- Lines bound: ${lines}

WHAT IT TAKES TO HIT THE GOAL (already calculated, do not recompute):
- Touches needed: ${payload.requiredTouches}
- Quotes needed: ${payload.requiredQuotes}
- Apps needed: ${payload.requiredApps}

Write a short, specific, motivating coaching insight (3-5 sentences, no headers or bullet lists) that:
1. Names the single biggest lever between their current activity and the numbers needed to hit the goal (e.g. quote volume vs. close rate vs. touches).
2. Gives one concrete, actionable suggestion for this week.
3. Ends on an encouraging note grounded in their actual numbers above — no generic platitudes.`;
}

export async function generateCoachingInsight(
  payload: CoachingInsightPayload
): Promise<CoachingInsightResult> {
  try {
    if (!payload?.accessToken) {
      return { success: false, error: "Unauthorized: missing session." };
    }

    const { data: authUser, error: authError } = await supabaseAdmin.auth.getUser(
      payload.accessToken
    );

    if (authError || !authUser?.user) {
      console.error("[coaching] failed to authenticate caller", authError);
      return { success: false, error: "Unauthorized: invalid session." };
    }
    if (await isPublicDemoViewer(authUser.user)) {
      return { success: false, error: DEMO_READ_ONLY_MESSAGE };
    }

    if (!(await activeMember(authUser.user.id))) {
      return { success: false, error: "Your account isn't an active member of an agency." };
    }

    if (!payload.producerName) {
      return { success: false, error: "Missing producer context — please try again." };
    }

    const gemini = getGemini();
    const prompt = buildPrompt(payload);

    const response = await gemini.models.generateContent({
      model: GEMINI_MODEL,
      contents: prompt,
    });

    const insight = response.text?.trim();

    if (!insight) {
      console.error("[coaching] Gemini returned no text", response);
      return { success: false, error: "The AI coach didn't return a usable response. Please try again." };
    }

    return { success: true, insight };
  } catch (err: unknown) {
    console.error("[coaching] generateCoachingInsight failed", err);
    return { success: false, error: "Couldn't generate the coaching insight right now. Please try again." };
  }
}
