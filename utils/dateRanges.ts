// Shared date-range filter used by both the Data Ledger (components/LedgerTab.tsx) and the
// Active Pipeline (components/DashboardTab.tsx) so the two pickers always mean exactly the
// same thing for the same option, instead of drifting into two subtly different "This week"s.

export type DateRangeKey = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'thisMonth' | 'lastMonth' | 'custom';

export const DATE_RANGE_OPTIONS: { value: DateRangeKey; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'thisWeek', label: 'This week' },
  { value: 'lastWeek', label: 'Last week' },
  { value: 'thisMonth', label: 'This month' },
  { value: 'lastMonth', label: 'Last month' },
  { value: 'custom', label: 'Custom range' },
];

const startOfDay = (d: Date): Date => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const endOfDay = (d: Date): Date => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };

// Weeks are Monday-start, matching the existing Weekly Rank convention (see the
// `distanceToMonday` derivation of `selectedWeekStart` in app/dashboard/page.tsx) so "This
// week"/"Last week" here always line up with what the rest of the dashboard already means by
// "this week" instead of introducing a second, Sunday-start definition of the same word.
export const mondayOf = (d: Date): Date => {
  const date = new Date(d);
  const dayOfWeek = date.getDay();
  const distanceToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  date.setDate(date.getDate() - distanceToMonday);
  date.setHours(0, 0, 0, 0);
  return date;
};

/**
 * An imported calendar date as local noon. `new Date("2027-01-01")` is UTC midnight - Dec 31, 2026 in
 * PST - so a date-only value (ISO or M/D/YYYY) is pinned to the agency's own day; anything with a time
 * keeps its own meaning. null when unparseable.
 */
export function parseImportedDate(raw: string | null | undefined): Date | null {
  const value = (raw || '').trim();
  if (!value) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value);
  const parts = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : us ? [Number(us[3].length === 2 ? `20${us[3]}` : us[3]), Number(us[1]), Number(us[2])] : null;
  if (parts) {
    const [y, m, d] = parts;
    const date = new Date(y, m - 1, d, 12);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? date : null;
  }
  const date = new Date(value);
  return isNaN(date.getTime()) ? null : date;
}

/**
 * Weekly Rank's week picker: every Monday from the week containing Jan 1 through the current week,
 * newest first. Starting at Jan 1's own week (not the first Monday after it) keeps Jan 1-3, 2027
 * (Fri-Sun) and every other mid-week New Year from showing an empty list.
 */
export function weekStartsThisYear(now: Date = new Date()): Date[] {
  const weeks: Date[] = [];
  const thisMonday = mondayOf(now);
  for (let monday = mondayOf(new Date(now.getFullYear(), 0, 1)); monday <= thisMonday; monday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7)) {
    weeks.push(monday);
  }
  return weeks.reverse();
}

/**
 * Resolves a DateRangeKey (+ optional "YYYY-MM-DD" custom bounds) into a concrete window.
 * `end === null` means "open-ended, through right now" (Today/This week/This month - i.e. the
 * range is still accumulating); every other range is a fully closed [start, end] window.
 */
export function resolveDateRange(key: DateRangeKey, customStart?: string, customEnd?: string): { start: Date; end: Date | null } {
  const now = new Date();
  switch (key) {
    case 'today':
      return { start: startOfDay(now), end: null };
    case 'yesterday': {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      return { start: startOfDay(y), end: endOfDay(y) };
    }
    case 'thisWeek':
      return { start: mondayOf(now), end: null };
    case 'lastWeek': {
      const thisMonday = mondayOf(now);
      const lastMonday = new Date(thisMonday);
      lastMonday.setDate(lastMonday.getDate() - 7);
      const lastSunday = new Date(thisMonday);
      lastSunday.setDate(lastSunday.getDate() - 1);
      return { start: lastMonday, end: endOfDay(lastSunday) };
    }
    case 'thisMonth':
      return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: null };
    case 'lastMonth': {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      // Day 0 of "this month" is the last calendar day of the previous month.
      const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
      return { start, end };
    }
    case 'custom':
    default: {
      const start = customStart ? new Date(`${customStart}T00:00:00`) : startOfDay(now);
      const end = customEnd ? new Date(`${customEnd}T23:59:59`) : null;
      return { start, end };
    }
  }
}
