// Google Review Asks are `activities` rows with activity_type = 'review' (Scoreboard "Ask for Review"
// hot button). Shared by the Data Ledger, Weekly Rank's Activity Funnel and the reporting checks.
import { mondayOf } from "./dateRanges";

export const REVIEW_ASK_TYPE = "review";

export const isReviewAsk = (act: { activity_type?: string | null } | null | undefined) => act?.activity_type === REVIEW_ASK_TYPE;

export interface ReviewCountFilter {
  userId?: string | null;
  officeId?: string | null;
  start?: Date;
  end?: Date;
}

export function countReviewAsks(
  activities: readonly { activity_type?: string | null; user_id?: string | null; office_id?: string | null; logged_at?: string | null }[] | null | undefined,
  filter: ReviewCountFilter = {}
): number {
  const office = filter.officeId && filter.officeId !== "all" ? filter.officeId : null;
  let n = 0;
  for (const act of activities || []) {
    if (!isReviewAsk(act)) continue;
    if (filter.userId && act.user_id !== filter.userId) continue;
    if (office && act.office_id !== office) continue;
    if (filter.start || filter.end) {
      const at = new Date(act.logged_at || "");
      if (Number.isNaN(at.getTime())) continue;
      if (filter.start && at < filter.start) continue;
      if (filter.end && at > filter.end) continue;
    }
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------
// "Totals by" groupings for the Ledger's hot-button tables (Pivots, Review Asks, IPS Appointments).
// ---------------------------------------------------------------------------------------------------
export type LedgerGrouping = "producer" | "week" | "month" | "location";

export const LEDGER_GROUPINGS: { value: LedgerGrouping; label: string }[] = [
  { value: "producer", label: "Producer" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "location", label: "Location" },
];

export interface GroupCount {
  key: string;
  label: string;
  count: number;
}

export interface GroupAccessors<T> {
  dateOf: (row: T) => string | Date | null | undefined;
  producerOf: (row: T) => string | null | undefined;
  officeOf: (row: T) => string | null | undefined;
  producerName: (id: string) => string;
  officeName: (id: string) => string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const toDate = (v: string | Date | null | undefined): Date | null => {
  if (!v) return null;
  // A bare YYYY-MM-DD is a calendar day; parse it as local midnight, not UTC.
  const d = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * Row counts per producer / week (Monday start) / month / location. Producer and location groups rank
 * largest first; week and month groups run newest first.
 */
export function groupCounts<T>(rows: readonly T[] | null | undefined, by: LedgerGrouping, acc: GroupAccessors<T>): GroupCount[] {
  const groups = new Map<string, GroupCount>();
  for (const row of rows || []) {
    let key: string;
    let label: string;
    if (by === "producer") {
      key = acc.producerOf(row) || "unknown";
      label = key === "unknown" ? "Unknown" : acc.producerName(key);
    } else if (by === "location") {
      key = acc.officeOf(row) || "none";
      label = key === "none" ? "No location" : acc.officeName(key);
    } else {
      const d = toDate(acc.dateOf(row));
      if (!d) continue;
      if (by === "week") {
        const mon = mondayOf(d);
        key = `${mon.getFullYear()}-${pad(mon.getMonth() + 1)}-${pad(mon.getDate())}`;
        label = `Wk of ${mon.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
      } else {
        key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
        label = d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      }
    }
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { key, label, count: 1 });
  }
  const list = [...groups.values()];
  if (by === "week" || by === "month") return list.sort((a, b) => b.key.localeCompare(a.key));
  return list.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
