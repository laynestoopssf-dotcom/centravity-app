// Sliding-window limiter for GET /demo sign-ins, keyed by client IP. In-memory and per server instance: it
// stops one visitor from hammering the sign-in path, while Supabase Auth's own per-IP limits back it up.

export interface RateLimitResult {
  ok: boolean;
  retryAfterSeconds: number;
}

export function createRateLimiter({ max, windowMs, maxKeys = 5000 }: { max: number; windowMs: number; maxKeys?: number }) {
  const hits = new Map<string, number[]>();
  return {
    take(key: string, now: number = Date.now()): RateLimitResult {
      const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
      }
      recent.push(now);
      hits.delete(key);
      hits.set(key, recent);
      if (hits.size > maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest !== undefined) hits.delete(oldest);
      }
      return { ok: true, retryAfterSeconds: 0 };
    },
  };
}

/** First hop of x-forwarded-for (set by Vercel), else x-real-ip. NextRequest.ip no longer exists in Next 16. */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}
