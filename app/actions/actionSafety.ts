import "server-only";
import { timingSafeEqual } from "crypto";
import { supabaseAdmin } from "./supabaseAdmin";

// Shared guards for Server Actions and Route Handlers. Plain module (not "use server") so these
// helpers never become client-callable actions themselves.

/**
 * Log the real error server-side and return a message that is safe to show the caller. Raw
 * Supabase / Stripe / Resend / model errors carry table names, constraint names and request ids.
 */
export function publicError(scope: string, err: unknown, message: string): string {
  console.error(`[${scope}]`, err);
  return message;
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape a value interpolated into an HTML email body. */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/** Constant-time string comparison (false on any length mismatch or missing value). */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Origins this deployment answers on: NEXT_PUBLIC_APP_URL plus Vercel's preview hosts. */
export function appOrigins(): string[] {
  const hosts = [process.env.NEXT_PUBLIC_APP_URL, process.env.VERCEL_URL && `https://${process.env.VERCEL_URL}`, process.env.VERCEL_BRANCH_URL && `https://${process.env.VERCEL_BRANCH_URL}`];
  return hosts.flatMap((h) => { try { return h ? [new URL(h).origin] : []; } catch { return []; } });
}

/**
 * A redirect URL the client asked for, kept only when it points back at one of `origins`. Anything
 * else (another site, javascript:, malformed) falls back to `fallback`.
 */
export function sameOriginUrl(candidate: string | null | undefined, origins: string[], fallback: string | undefined): string | undefined {
  if (!candidate) return fallback;
  try {
    const url = new URL(candidate);
    return (url.protocol === "https:" || url.protocol === "http:") && origins.includes(url.origin) ? url.toString() : fallback;
  } catch {
    return fallback;
  }
}

/** Clamp free text headed into a prompt or an email. */
export const clampText = (value: unknown, max: number): string => String(value ?? "").slice(0, max);

/**
 * The caller's profile when they're an active (non-archived) member of an agency, else null. AI
 * endpoints cost money per call, so a bare sign-up or an archived seat doesn't get to use them.
 */
export async function activeMember(userId: string): Promise<{ agencyId: string; role: string } | null> {
  const { data, error } = await supabaseAdmin.from("profiles").select("agency_id, role, is_archived").eq("id", userId).maybeSingle();
  if (error) console.error("[actionSafety] member lookup failed", error);
  if (!data?.agency_id || data.is_archived) return null;
  return { agencyId: data.agency_id as string, role: (data.role as string) || "" };
}

/** Most recent messages whose combined length fits `budget` characters (oldest dropped first). */
export function withinBudget<T extends { parts: { text: string }[] }>(messages: T[], budget: number): T[] {
  const kept: T[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    used += messages[i].parts.reduce((n, p) => n + p.text.length, 0);
    if (used > budget && kept.length) break;
    kept.unshift(messages[i]);
  }
  return kept;
}
