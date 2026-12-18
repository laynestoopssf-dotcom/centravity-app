"use client";

// Off-screen /dashboard tabs and modals, split out of the initial bundle. The boot view (Team
// Scoreboard, DashboardTab) stays a static import in app/dashboard/page.tsx. Each `import()` path
// below must stay a literal inside `dynamic()`, and its options an inline object literal.
import dynamic from "next/dynamic";

function TabSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-6 animate-pulse">
      <span className="sr-only">Loading…</span>
      <div className="h-8 w-64 rounded-lg bg-gray-200 dark:bg-slate-800" />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-28 rounded-2xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900" />
        ))}
      </div>
      <div className="h-72 rounded-2xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900" />
    </div>
  );
}

// Modals render nothing until their chunk lands (opening is already a user gesture; a flash of an
// empty overlay would be worse than the ~1 frame it takes once the chunk is warm).
const NoFallback = () => null;

export const AgentDashboardTab = dynamic(() => import("../AgentDashboardTab"), { loading: TabSkeleton });
export const MyPerformanceTab = dynamic(() => import("../MyPerformanceTab"), { loading: TabSkeleton });
export const CommissionTab = dynamic(() => import("../CommissionTab"), { loading: TabSkeleton });
export const IpsProductionTab = dynamic(() => import("../IpsProductionTab"), { loading: TabSkeleton });
export const WeeklyRankTab = dynamic(() => import("../WeeklyRankTab"), { loading: TabSkeleton });
export const AgencyOverviewTab = dynamic(() => import("../AgencyOverviewTab"), { loading: TabSkeleton });
export const LifeTab = dynamic(() => import("../LifeTab"), { loading: TabSkeleton });
export const LedgerTab = dynamic(() => import("../LedgerTab"), { loading: TabSkeleton });
export const ReportsTab = dynamic(() => import("../ReportsTab"), { loading: TabSkeleton });
export const CoachingTab = dynamic(() => import("../CoachingTab"), { loading: TabSkeleton });
export const SettingsTab = dynamic(() => import("../SettingsTab"), { loading: TabSkeleton });
export const FeedbackTab = dynamic(() => import("../FeedbackTab"), { loading: TabSkeleton });
export const TrainingTab = dynamic(() => import("../TrainingTab"), { loading: TabSkeleton });
export const WhatsNewTab = dynamic(() => import("../whatsnew/WhatsNewTab"), { loading: TabSkeleton });
export const MyProfileTab = dynamic(() => import("../MyProfileTab"), { loading: TabSkeleton });

export const LogActivityModal = dynamic(() => import("./LogActivityModal"), { loading: NoFallback });
export const BindCommissionPopup = dynamic(() => import("./BindCommissionPopup"), { loading: NoFallback });
export const PivotModal = dynamic(() => import("./PivotReviewModals").then((m) => m.PivotModal), { loading: NoFallback });
export const AskForReviewModal = dynamic(() => import("./PivotReviewModals").then((m) => m.AskForReviewModal), { loading: NoFallback });
export const ScheduledIpsApptModal = dynamic(() => import("./ScheduledIpsApptModal"), { loading: NoFallback });

// Warm the chunks after boot so the first click on a tab or "Log" is instant. Most-used first;
// each import() is cached by the bundler, so repeated calls are free.
const WARM_ORDER: (() => Promise<unknown>)[] = [
  () => import("./LogActivityModal"),
  () => import("./BindCommissionPopup"),
  () => import("./PivotReviewModals"),
  () => import("../MyPerformanceTab"),
  () => import("../CommissionTab"),
  () => import("../WeeklyRankTab"),
  () => import("../AgencyOverviewTab"),
  () => import("../LedgerTab"),
  () => import("../ReportsTab"),
  () => import("../LifeTab"),
  () => import("../IpsProductionTab"),
  () => import("../CoachingTab"),
  () => import("../SettingsTab"),
  () => import("../TrainingTab"),
  () => import("../FeedbackTab"),
  () => import("../whatsnew/WhatsNewTab"),
  () => import("../MyProfileTab"),
  () => import("../AgentDashboardTab"),
];

/** Prefetch the lazy chunks one at a time during idle time. Returns a cancel function. */
export function warmDashboardChunks(): () => void {
  if (typeof window === "undefined") return () => {};
  let cancelled = false;
  let handle: number | undefined;
  const hasIdle = typeof window.requestIdleCallback === "function";
  const idle = (cb: () => void) => (hasIdle ? window.requestIdleCallback(cb, { timeout: 4000 }) : globalThis.setTimeout(cb, 600) as unknown as number);
  const clear = (h: number) => (hasIdle ? window.cancelIdleCallback(h) : globalThis.clearTimeout(h));
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (conn?.saveData) return () => {};
  let i = 0;
  const step = () => {
    if (cancelled || i >= WARM_ORDER.length) return;
    WARM_ORDER[i++]().catch(() => {}).finally(() => { if (!cancelled) handle = idle(step); });
  };
  handle = idle(step);
  return () => { cancelled = true; if (handle !== undefined) clear(handle); };
}
