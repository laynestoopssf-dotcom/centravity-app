// The one policy-status transition used by the Pipeline, Life tab and the Commissions audit controls
// (app/dashboard/page.tsx updatePolicyStatus). Keeps the three dates honest:
//   bound_at  (production) - stamped once, the first time the policy reaches bound/issued; never moved.
//   issued_at (commission) - stamped when the status becomes 'issued' (an explicit issue date wins;
//             re-saving an issued row keeps its date), cleared on any move away from 'issued'.
//   closed_reason - Withdrawn vs. Declined on a 'not_taken' close (the DB clears it otherwise).

export type ClosedReason = "withdrawn" | "declined";

export interface PolicyStatusOptions {
  /** YYYY-MM-DD picked in the Commissions "Issued" control; defaults to now. */
  issuedOn?: string | null;
  closedReason?: ClosedReason | null;
}

export interface ExistingPolicyDates {
  status?: string | null;
  bound_at?: string | null;
  issued_at?: string | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A picked issue day as a timestamp: now when it's today, else local noon of that day (never shifts month in any US zone). */
export function issueDateToIso(day: string | null | undefined, now: Date = new Date()): string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day === localDay(now)) return now.toISOString();
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0).toISOString();
}

export function buildPolicyStatusUpdate(
  existing: ExistingPolicyDates | null | undefined,
  newStatus: string,
  opts: PolicyStatusOptions = {},
  now: Date = new Date()
): Record<string, string | null> {
  const nowIso = now.toISOString();
  const update: Record<string, string | null> = { status: newStatus, logged_at: nowIso };

  if (newStatus === "issued") {
    update.issued_at = opts.issuedOn
      ? issueDateToIso(opts.issuedOn, now)
      : existing?.status === "issued" && existing?.issued_at ? existing.issued_at : nowIso;
  } else {
    update.issued_at = null;
  }

  // A quote can jump straight to 'issued'; backfill bound_at only while it's still missing.
  if ((newStatus === "bound" || newStatus === "issued") && !existing?.bound_at) update.bound_at = nowIso;

  if (newStatus === "not_taken") update.closed_reason = opts.closedReason || null;

  return update;
}

export function policyStatusToastLabel(newStatus: string, closedReason?: ClosedReason | null): string {
  if (newStatus === "not_taken") return closedReason === "withdrawn" ? "WITHDRAWN" : closedReason === "declined" ? "DECLINED" : "NOT TAKEN / DECLINED";
  if (newStatus === "not_sold") return "NOT SOLD";
  return newStatus.toUpperCase();
}

/**
 * Who may change a policy's status from the Commissions statement (mirrors policies_guard_status_change):
 * the credited producer on their own policy, or an owner/manager (canManageAgencyRows) on any agency policy.
 */
export function canEditPolicyStatus(
  pol: { user_id?: string | null; logged_by?: string | null },
  viewer: { id?: string | null; role?: string | null; is_archived?: boolean | null } | null | undefined,
  canManageRows: boolean
): boolean {
  if (!viewer?.id || viewer.is_archived || viewer.role === "bookkeeper") return false;
  return canManageRows || pol.user_id === viewer.id || (!!pol.logged_by && pol.logged_by === viewer.id);
}
