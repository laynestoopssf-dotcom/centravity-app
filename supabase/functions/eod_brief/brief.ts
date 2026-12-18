// End-of-Day Brief payload + templates. Pure (no Deno / network imports) so index.ts and the Node
// verification suite (scripts/verify/verify-phase15.mts) run the exact same math and markup.

export interface EodActivity {
  user_id?: string | null;
  activity_type: string;
  logged_at?: string | null;
}

export interface EodPolicy {
  status: string;
  premium_amount?: number | string | null;
}

export interface EodMember {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
}

export interface EodProducerCount {
  userId: string;
  name: string;
  count: number;
}

export interface EodSummary {
  totalTouches: number;
  totalQuotes: number;
  totalBoundApps: number;
  totalPremium: number;
  /** Google Review Asks (activities.activity_type = 'review') logged today, agency-wide. */
  totalReviewAsks: number;
  reviewAsksByProducer: EodProducerCount[];
}

/** `activities` / `policies` are already this agency's rows for its local "today". */
export function summarizeEodDay({
  activities,
  policies,
  members,
  excludeUserIds = [],
}: {
  activities: readonly EodActivity[];
  policies: readonly EodPolicy[];
  members: readonly EodMember[];
  excludeUserIds?: readonly string[];
}): EodSummary {
  const excluded = new Set(excludeUserIds);
  const names = new Map(members.map((m) => [m.id, `${m.first_name || ""} ${m.last_name || ""}`.trim() || "Teammate"]));
  let totalTouches = 0, totalQuotes = 0, totalBoundApps = 0, totalPremium = 0, totalReviewAsks = 0;
  const reviewCounts = new Map<string, number>();

  for (const act of activities) {
    if (act.user_id && excluded.has(act.user_id)) continue;
    if (act.activity_type === "touchpoint") totalTouches++;
    if (act.activity_type === "quote" || act.activity_type === "complex_res") totalQuotes++;
    if (act.activity_type === "review") {
      totalReviewAsks++;
      const uid = act.user_id || "unknown";
      reviewCounts.set(uid, (reviewCounts.get(uid) || 0) + 1);
    }
  }
  for (const pol of policies) {
    if (pol.status === "bound" || pol.status === "issued") {
      totalBoundApps++;
      totalPremium += Number(pol.premium_amount || 0);
    }
  }

  const reviewAsksByProducer = [...reviewCounts.entries()]
    .map(([userId, count]) => ({ userId, name: names.get(userId) || "Teammate", count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  return { totalTouches, totalQuotes, totalBoundApps, totalPremium, totalReviewAsks, reviewAsksByProducer };
}

// RFC 2606 / 6761 reserved TLDs never resolve, so a send there always bounces.
const UNDELIVERABLE_TLDS = new Set(["invalid", "test", "example", "localhost"]);

export type EodSkipReason = "demo_agency" | "undeliverable_recipient";

/**
 * Demo agencies (demo_agency_registry) and owners on a reserved domain such as `*.invalid` get no email:
 * every such send bounces and costs Resend sender reputation. Pass `email` once it is known.
 */
export function eodSkipReason({
  agencyId,
  email,
  demoAgencyIds,
}: {
  agencyId: string;
  email?: string | null;
  demoAgencyIds: readonly string[];
}): EodSkipReason | null {
  if (demoAgencyIds.includes(agencyId)) return "demo_agency";
  if (email === undefined) return null;
  const domain = (email || "").trim().toLowerCase().replace(/\.$/, "").split("@")[1] || "";
  const tld = domain.split(".").pop() || "";
  if (!domain || UNDELIVERABLE_TLDS.has(tld)) return "undeliverable_recipient";
  return null;
}

/** An agency that did nothing today gets no email. */
export function hasEodActivity(s: EodSummary): boolean {
  return s.totalTouches > 0 || s.totalQuotes > 0 || s.totalBoundApps > 0 || s.totalReviewAsks > 0;
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;

function reviewRowsHtml(s: EodSummary): string {
  if (s.reviewAsksByProducer.length === 0) {
    return `<p style="margin: 8px 0 0 0; font-size: 13px; color: #6b7280;">No review asks logged today.</p>`;
  }
  return `<table role="presentation" style="width: 100%; border-collapse: collapse; margin-top: 8px;">${s.reviewAsksByProducer
    .map(
      (p) =>
        `<tr><td style="padding: 6px 0; font-size: 14px; color: #111827; border-top: 1px solid #ccfbf1;">${escapeHtml(p.name)}</td>` +
        `<td style="padding: 6px 0; font-size: 14px; font-weight: bold; color: #0f766e; text-align: right; border-top: 1px solid #ccfbf1;">${p.count}</td></tr>`
    )
    .join("")}</table>`;
}

export function renderEodHtml(s: EodSummary, ownerFirstName: string): string {
  return `
          <div style="font-family: Arial, sans-serif; color: #111827; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 16px;">
            <h2 style="color: #2563eb; margin-bottom: 4px; font-size: 24px;">Centravity HQ</h2>
            <h3 style="margin-top: 0; color: #4b5563; font-weight: normal;">End of Day Brief | ${escapeHtml(ownerFirstName)}'s Agency</h3>
            <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
            <div style="display: flex; gap: 16px; margin-bottom: 16px;">
              <div style="background: #f3f4f6; padding: 20px; border-radius: 12px; width: 100%;">
                <p style="margin: 0; font-size: 11px; font-weight: bold; color: #6b7280; text-transform: uppercase;">Total Touches</p>
                <p style="margin: 8px 0 0 0; font-size: 32px; font-weight: 900;">${s.totalTouches}</p>
              </div>
              <div style="background: #f3f4f6; padding: 20px; border-radius: 12px; width: 100%;">
                <p style="margin: 0; font-size: 11px; font-weight: bold; color: #6b7280; text-transform: uppercase;">Total Quotes</p>
                <p style="margin: 8px 0 0 0; font-size: 32px; font-weight: 900;">${s.totalQuotes}</p>
              </div>
            </div>
            <div style="display: flex; gap: 16px; margin-bottom: 16px;">
              <div style="background: #ecfdf5; border: 1px solid #a7f3d0; padding: 20px; border-radius: 12px; width: 100%;">
                <p style="margin: 0; font-size: 11px; font-weight: bold; color: #047857; text-transform: uppercase;">Bound Apps</p>
                <p style="margin: 8px 0 0 0; font-size: 32px; font-weight: 900; color: #064e3b;">${s.totalBoundApps}</p>
              </div>
              <div style="background: #eff6ff; border: 1px solid #bfdbfe; padding: 20px; border-radius: 12px; width: 100%;">
                <p style="margin: 0; font-size: 11px; font-weight: bold; color: #1d4ed8; text-transform: uppercase;">Issued Premium</p>
                <p style="margin: 8px 0 0 0; font-size: 32px; font-weight: 900; color: #1e3a8a;">${money(s.totalPremium)}</p>
              </div>
            </div>
            <div style="background: #f0fdfa; border: 1px solid #99f6e4; padding: 20px; border-radius: 12px; margin-bottom: 24px;">
              <p style="margin: 0; font-size: 11px; font-weight: bold; color: #0f766e; text-transform: uppercase;">Google Review Asks</p>
              <p style="margin: 8px 0 0 0; font-size: 32px; font-weight: 900; color: #134e4a;">${s.totalReviewAsks}</p>
              ${reviewRowsHtml(s)}
            </div>
            <p style="font-size: 12px; color: #6b7280; text-align: center; border-top: 1px solid #f3f4f6; padding-top: 16px;">Generated autonomously by the Centravity Intelligence Engine.</p>
          </div>
        `;
}

export function renderEodText(s: EodSummary, ownerFirstName: string): string {
  const lines = [
    `Centravity HQ - End of Day Brief | ${ownerFirstName}'s Agency`,
    "",
    `Total Touches: ${s.totalTouches}`,
    `Total Quotes: ${s.totalQuotes}`,
    `Bound Apps: ${s.totalBoundApps}`,
    `Issued Premium: ${money(s.totalPremium)}`,
    `Google Review Asks: ${s.totalReviewAsks}`,
    ...(s.reviewAsksByProducer.length > 0
      ? s.reviewAsksByProducer.map((p) => `  - ${p.name}: ${p.count}`)
      : ["  - No review asks logged today."]),
    "",
    "Generated autonomously by the Centravity Intelligence Engine.",
  ];
  return lines.join("\n");
}
