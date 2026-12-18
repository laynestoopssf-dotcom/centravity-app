// My Gameplan (verify:phase14): workday pace (mid-month, past month, last day, weekend month-end, future
// month - never NaN / Infinity), goal status bands, smart goal resolution (explicit targets, comp-plan
// gates, agency share, starter fallback) and Customize Targets overrides, exact reconciliation of the
// Comp & Tier Potential tiles with calculateCommission (Issued Pay, 90-Day Pending Hopper, Uncaptured Tier
// Bonus, momentum), the 60/40 P&C split, all five Product Line Pacing rows (Commercial / Health Bonus /
// Uncapped), Floor Standings & Office Share privacy (Stealth Mode, owner_visible_on_leaderboards), role
// isolation (a producer only ever resolves to their own Gameplan and commission math) and the public demo
// viewer (switcher across the demo producers, target edits blocked read-only), and comp plan scoping (the
// dashboard payload and RLS comp_plans_select_scoped: teammates' plans only with team-commission access).
import { register } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !s.endsWith(".ts")) return next(s + ".ts", c); throw e; } }`
    ),
  import.meta.url
);

const APP = path.resolve(fileURLToPath(import.meta.url), "../../..");
const gp = await import(`${APP}/utils/gameplanMath.ts`);
const math = await import(`${APP}/utils/commissionMath.ts`);
const demoMode = await import(`${APP}/utils/publicDemoMode.ts`);
const src = (f: string) => fs.readFileSync(`${APP}/${f}`, "utf8");

let passed = 0, failed = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => {
  if (cond) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail === undefined ? "" : `  (${JSON.stringify(detail)})`}`); }
};
const eq = (got: unknown, want: unknown, label: string) =>
  ok(JSON.stringify(got) === JSON.stringify(want), `${label}  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
const r2 = (n: number) => Math.round(n * 100) / 100;
const allFinite = (o: unknown): boolean => {
  if (typeof o === "number") return Number.isFinite(o);
  if (o === null || typeof o !== "object") return true;
  return Object.values(o as Record<string, unknown>).every(allFinite);
};

const iso = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();
const getParentLine = math.makeParentLineResolver(null);
const PID = "a1000000-0000-0000-0000-000000000001";
const PB = "a1000000-0000-0000-0000-000000000002";
const PC = "a1000000-0000-0000-0000-000000000003";
const OWNER = "a1000000-0000-0000-0000-00000000000a";
const MGR = "a1000000-0000-0000-0000-00000000000b";
const SVC = "a1000000-0000-0000-0000-00000000000c";
const ARCH = "a1000000-0000-0000-0000-00000000000d";
const OFFICE_1 = "o1";
const OFFICE_2 = "o2";

// ---------------------------------------------------------------------------------------------------
console.log("\n[1] Workday pace");
const DEC17 = new Date(2026, 11, 17, 9, 0, 0); // Thursday
const mid = gp.workdayPace("2026-12", DEC17);
eq([mid.totalWorkdays, mid.elapsedWorkdays, mid.remainingWorkdays, mid.catchUpWorkdays], [22, 13, 9, 10], "Dec 2026 mid-month: 22 workdays (23 weekdays minus Christmas Day, Fri Dec 25), 13 elapsed (incl. today), 9 after today, 10 to catch up");
eq(r2(mid.expectedPacePct), 59.09, "Dec 17: should be 59.09% by now (13 / 22)");
ok(mid.isCurrentMonth && !mid.isPastMonth && !mid.isFutureMonth && mid.todayIsWorkday, "Dec 17 is the current month and a workday");

const past = gp.workdayPace("2026-11", DEC17);
eq([past.totalWorkdays, past.elapsedWorkdays, past.remainingWorkdays, past.catchUpWorkdays, past.expectedPacePct], [20, 20, 0, 0, 100], "past month (Nov 2026, minus Thanksgiving Nov 26): every workday elapsed, 0 remaining, 100% expected");
ok(past.isPastMonth && !past.todayIsWorkday, "Nov 2026 viewed in December is a past month");

const last = gp.workdayPace("2026-12", new Date(2026, 11, 31, 16, 0, 0));
eq([last.elapsedWorkdays, last.remainingWorkdays, last.catchUpWorkdays, last.expectedPacePct], [22, 0, 1, 100], "last workday (Thu Dec 31): 0 remaining after today, today still counts for catch-up");

const weekendEnd = gp.workdayPace("2027-01", new Date(2027, 0, 31, 10, 0, 0));
eq([weekendEnd.totalWorkdays, weekendEnd.elapsedWorkdays, weekendEnd.remainingWorkdays, weekendEnd.catchUpWorkdays], [20, 20, 0, 0], "month ending on a Sunday (Jan 31 2027, minus New Year's Day Fri Jan 1): 0 workdays left at all");
const future = gp.workdayPace("2027-01", DEC17);
eq([future.elapsedWorkdays, future.expectedPacePct, future.isFutureMonth], [0, 0, true], "future month: nothing elapsed, 0% expected");
eq(gp.workdayPace("2026-12", DEC17, 6).totalWorkdays, 26, "6-day production week counts Saturdays (Dec 2026: 27 minus Christmas Day = 26)");
eq(gp.workdayPace("garbage", DEC17).totalWorkdays, 22, "malformed month key falls back to the current month");
eq(gp.workdayPace("2026-12", new Date(2026, 11, 19, 10)).todayIsWorkday, false, "Saturday is not a workday");

const zeroGapBar = gp.buildGoalBar({ key: "apps", label: "Bound", unit: "count", current: 4, target: 10, source: "custom" }, weekendEnd);
ok(zeroGapBar.perWorkday === null && allFinite(zeroGapBar), "0 workdays left: per-workday catch-up is null, never Infinity/NaN", zeroGapBar);
const lastDayBar = gp.buildGoalBar({ key: "apps", label: "Bound", unit: "count", current: 4, target: 10, source: "custom" }, last);
eq(lastDayBar.perWorkday, 6, "last workday: the whole gap lands on today (6 / 1)");
const noTarget = gp.buildGoalBar({ key: "x", label: "X", unit: "count", current: 0, target: 0, source: "baseline" }, mid);
ok(allFinite(noTarget) && noTarget.pct === 0, "0 target and 0 production: 0%, all finite", noTarget);
eq(gp.progressPct(3, 0), 100, "production against a 0 target reads 100%");
ok(allFinite(gp.buildGoalBar({ key: "x", label: "X", unit: "currency", current: NaN, target: Infinity, source: "baseline" }, mid)), "NaN / Infinity inputs are sanitized");
const midBar = gp.buildGoalBar({ key: "premium", label: "Premium", unit: "currency", current: 10000, target: 34000, source: "custom" }, mid);
eq([r2(midBar.paceValue), midBar.remaining, r2(midBar.perWorkday)], [20090.91, 24000, 2400], "mid-month bar: pace tick value, remaining, per-workday catch-up (24000 / 10)");

console.log("\n[2] Goal status bands");
eq(gp.goalStatus(100, 56.52), "achieved", ">= 100% is Achieved");
eq(gp.goalStatus(51.6, 56.52), "on_track", "within 5 pts of pace is On Track");
eq(gp.goalStatus(51.5, 56.52), "at_risk", "just over 5 pts behind is At Risk");
eq(gp.goalStatus(36.6, 56.52), "at_risk", "within 20 pts of pace is At Risk");
eq(gp.goalStatus(36.5, 56.52), "behind", "more than 20 pts behind is Behind");
eq(gp.goalStatus(0, 0), "on_track", "future month (0% expected) reads On Track");
eq(gp.goalStatus(NaN, NaN), "on_track", "NaN never crashes the status");
const summary = gp.focusSummary([
  gp.buildGoalBar({ key: "a", label: "A", unit: "count", current: 10, target: 10, source: "custom" }, mid),
  gp.buildGoalBar({ key: "b", label: "B", unit: "count", current: 9, target: 10, source: "custom" }, mid),
  gp.buildGoalBar({ key: "c", label: "C", unit: "count", current: 4, target: 10, source: "custom" }, mid),
  gp.buildGoalBar({ key: "d", label: "D", unit: "count", current: 1, target: 10, source: "custom" }, mid),
]);
eq(summary, { onTrack: 2, total: 4, needPush: 2, closeToAchieving: 1 }, "Playbook subhead counts: paced targets on track (plus the internal behind / near-done tallies)");
const goals = [
  gp.buildGoalBar({ key: "c", label: "Quotes", unit: "count", current: 40, target: 100, source: "custom" }, mid),
  gp.buildGoalBar({ key: "p", label: "Premium", unit: "currency", current: 5000, target: 34000, source: "custom" }, mid),
];
const cu = gp.catchUpFocus(goals, mid);
eq([cu?.goal.key, r2(cu?.perWorkday ?? 0), cu?.workdays], ["p", 2900, 10], "Daily catch-up picks the goal furthest below pace and spreads it over the workdays left");
eq(gp.closestWin(goals)?.key, "c", "closest win is the unfinished goal nearest 100%");
eq(gp.quoteToBind(20, 2), { rate: 0.1, lagging: true }, "10% quote-to-bind on 20 quotes is lagging");
eq(gp.quoteToBind(3, 0), { rate: 0, lagging: false }, "fewer than 5 quotes never flags lagging");
eq(gp.quoteToBind(0, 0), { rate: null, lagging: false }, "no quotes: no rate (no divide by zero)");

// ---------------------------------------------------------------------------------------------------
console.log("\n[3] Smart goal resolution");
const AGENCY = { annual_target_auto_apps: 500, annual_target_fire_apps: 250, annual_target_commercial_apps: 100, annual_target_life_apps: 50, annual_target_health_apps: 50, annual_target_premium: 1000000, monthly_target_apps: 0 };
const LINES = ["Auto", "Fire", "Commercial", "Life", "Health"];
const DEFAULT_MEMBER = { monthly_target_bound: 20, monthly_target_premium: 25000, daily_target_touchpoints: 50, daily_target_quotes: 10, annual_target_life_apps: 12, is_manual_goals: false };
const resolve = (member: any, extra: any = {}) =>
  gp.resolveGameplanTargets({ member, agency: AGENCY, rules: null, activeProducerCount: 4, totalWorkdays: 23, lines: LINES, ...extra });

ok(gp.explicitTarget(DEFAULT_MEMBER, "monthly_target_bound") === null, "a column default that was never set is not an explicit target");
eq(gp.explicitTarget({ ...DEFAULT_MEMBER, is_manual_goals: true }, "monthly_target_bound"), 20, "the same value marked manual is explicit");
eq(gp.explicitTarget({ monthly_target_bound: 34 }, "monthly_target_bound"), 34, "a non-default value is explicit");
eq(gp.explicitTarget({ monthly_target_bound: 0, is_manual_goals: true }, "monthly_target_bound"), null, "0 is never an explicit target (falls back instead of a blank bar)");

const share = resolve(DEFAULT_MEMBER);
eq([share.apps, share.premium], [{ value: 20, source: "agency_share" }, { value: 20833, source: "agency_share" }], "fallback: producer's share of the agency's annual line goals (950/12/4 -> 20) and premium (1M/12/4)");
eq([share.quotes!.value, share.touches!.value, share.manual], [100, 667, false], "funnel targets derive from bound apps via baseline ratios (20 / 0.20, 100 / 0.15)");
eq(Object.fromEntries(Object.entries(share.lines).map(([k, v]: any) => [k, v.value])), { Auto: 11, Fire: 5, Commercial: 2, Life: 1, Health: 1 }, "no saved targets: per-line quotas follow the agency's own annual line goals");
ok(Object.values(share.lines).every((l: any) => l.source === "agency_share") && share.apps!.source === "agency_share", "fallback quotas are labeled Agency share, never Custom target");

const plan = resolve(DEFAULT_MEMBER, { rules: { thresholds: { required_apps_to_unlock: 30, required_premium_to_unlock: 30000 } } });
eq([plan.apps, plan.premium], [{ value: 30, source: "comp_plan" }, { value: 30000, source: "comp_plan" }], "comp-plan unlock thresholds win when they exceed the agency share");
const tierPrem = resolve(DEFAULT_MEMBER, { rules: { accelerators: [{ metric: "total_premium", threshold: 40000, reward_type: "rate_bump" }] } });
eq(tierPrem.premium, { value: 40000, source: "comp_plan" }, "the plan's first premium tier sets the premium target when higher");
const fs5 = resolve(DEFAULT_MEMBER, { rules: { thresholds: { required_life_health_apps_to_unlock: 5 } } });
eq([fs5.lines.Life, fs5.lines.Health.value], [{ value: 4, source: "comp_plan" }, 1], "Financial Services unlock lifts Life + Health to the gate (1 + 1 -> 4 + 1)");

const bare = gp.resolveGameplanTargets({ member: DEFAULT_MEMBER, agency: {}, rules: null, activeProducerCount: 0, totalWorkdays: 0, lines: LINES });
eq([bare.apps, bare.premium], [{ value: 20, source: "baseline" }, { value: 25000, source: "baseline" }], "no agency goals and no plan: starter targets, never a blank state");
ok(allFinite(bare) && Object.keys(bare.lines).length === 0, "0 producers / 0 workdays resolve finite, and with no agency line goals no line quota is invented", bare);
const evergreen = gp.resolveGameplanTargets({ member: { monthly_target_bound: 0, monthly_target_premium: 0 }, agency: { monthly_target_apps: 60 }, rules: null, activeProducerCount: 3, totalWorkdays: 23, lines: ["Auto", "Fire", "Life"] });
eq([evergreen.apps!.value, evergreen.apps!.source, Object.keys(evergreen.lines)], [20, "agency_share", []], "zeroed producer targets (demo/beta seeds) fall back to the agency monthly goal share; no even line split without line goals");

const CUSTOM = { monthly_target_bound: 30, monthly_target_premium: 40000, daily_target_touchpoints: 60, daily_target_quotes: 12, annual_target_life_apps: 24, is_manual_goals: true };
const custom = resolve(CUSTOM, { rules: { thresholds: { required_apps_to_unlock: 50 } } });
eq([custom.apps, custom.premium, custom.quotes, custom.touches, custom.lines.Life], [
  { value: 30, source: "custom" }, { value: 40000, source: "custom" }, { value: 276, source: "custom" }, { value: 1380, source: "custom" }, { value: 2, source: "custom" },
], "explicit per-producer targets win over every fallback (incl. a higher comp-plan gate)");
eq(Object.fromEntries(Object.entries(custom.lines).map(([k, v]: any) => [k, [v.value, v.source]])), { Life: [2, "custom"], Auto: [17, "pc_split"], Fire: [11, "pc_split"] }, "manual targets: saved Life plus the 60/40 P&C split of Total Apps - Life (30 - 2 = 28 -> 17 / 11); no Commercial / Health quota");

console.log("\n[4] Customize Targets overrides");
const draft = gp.draftFromTargets(share, 23);
eq(draft, { monthlyApps: 20, monthlyPremium: 20833, dailyTouches: 29, dailyQuotes: 5, annualLifeApps: 12 }, "modal prefills from the resolved targets");
const saved = gp.targetOverrideFields({ monthlyApps: 34, monthlyPremium: 41000.555, dailyTouches: 55, dailyQuotes: 11, annualLifeApps: 36 }, 5);
eq(saved, { ok: true, fields: { monthly_target_bound: 34, monthly_target_premium: 41000.56, daily_target_touchpoints: 55, daily_target_quotes: 11, weekly_target_touchpoints: 275, weekly_target_quotes: 55, weekly_target_bound: 9, daily_target_bound: 2, annual_target_life_apps: 36, is_manual_goals: true } }, "override writes the existing profiles target columns, marked manual");
const roundTrip = resolve({ ...DEFAULT_MEMBER, ...(saved as any).fields });
eq([roundTrip.apps, roundTrip.premium!.value, roundTrip.quotes!.value, roundTrip.touches!.value, roundTrip.lines.Life.value], [{ value: 34, source: "custom" }, 41000.56, 253, 1265, 3], "saved overrides resolve back as custom targets");
eq(gp.targetOverrideFields({ ...draft, monthlyApps: -1 }), { ok: false, error: "Monthly bound apps must be a number of 0 or more." }, "negative targets are rejected");
eq((gp.targetOverrideFields({ ...draft, dailyQuotes: NaN }) as any).ok, false, "NaN targets are rejected (the modal sends a blank field as 0 = no target)");
const migrations = fs.readdirSync(`${APP}/supabase/migrations`);
ok(!migrations.some((f) => /gameplan/i.test(f)), "no new migration: targets persist in the existing profiles columns");

// ---------------------------------------------------------------------------------------------------
console.log("\n[5] Comp & Tier Potential reconciles with calculateCommission");
const ASOF = new Date(2026, 11, 17, 15, 0, 0);
const DEC = new Date(2026, 11, 1);
const RULES = {
  base_rates: { auto_nb: 10, fire_nb: 15, commercial_nb: 8, term_life_nb: 50, whole_life_nb: 60, health_nb: 20 },
  thresholds: {},
  accelerators: [{ metric: "pnc_premium", threshold: 5000, reward_type: "rate_bump", target_line: "pnc_base", bump_percent: 2 }],
};
const pol = (user: string, status: string, line: string, premium: number, at: string, extra: any = {}) => ({
  user_id: user, office_id: OFFICE_1, status, product_line: line, premium_amount: premium,
  bound_at: at, written_at: null, logged_at: at, issued_at: status === "issued" ? at : null, is_renewal: false, ...extra,
});
const ROWS = [
  pol(PID, "issued", "Auto", 2000, iso(2026, 11, 3)),
  pol(PID, "issued", "Fire", 1000, iso(2026, 11, 16, 10)),
  pol(PID, "issued", "Auto", 500, iso(2026, 10, 20), { issued_at: iso(2026, 11, 2) }),
  pol(PID, "bound", "Life", 1200, iso(2026, 11, 10)),
  pol(PID, "bound", "Auto", 800, iso(2026, 7, 1)),
  pol(PID, "issued", "Auto", 9000, iso(2026, 11, 5), { is_renewal: true }),
  pol(PID, "issued", "Auto", 700, iso(2026, 10, 5)),
  pol(PB, "issued", "Auto", 6000, iso(2026, 11, 4)),
  pol(PB, "bound", "Life", 3000, iso(2026, 11, 12)),
];
const engine = math.calculateCommission({ policies: math.filterCommissionFeed(ROWS, DEC, ASOF), commissionMonth: DEC, userId: PID, rules: RULES, manualBonusTotal: 150, getParentLine, asOf: ASOF });
const voucher = gp.buildGameplanCommission({ policies: ROWS, monthStart: DEC, userId: PID, rules: RULES, planName: "Standard", manualBonusTotal: 150, getParentLine, asOf: ASOF });
eq([r2(voucher.earned), r2(voucher.pending)], [r2(engine.earnedTotal), r2(engine.pipelineComm)], "Earned MTD and 90-Day Pending are calculateCommission's own earnedTotal / pipelineComm");
eq([r2(voucher.earned), r2(voucher.pending), voucher.pendingApps, voucher.pendingExcludedApps], [550, 600, 1, 1], "Earned = Auto 2,500 @10% + Fire 1,000 @15% + $150 bonus = $550; Pending = the 1 Life bind at 50%; the Aug bind is past 90 days");
const pageFeed = math.calculateCommission({ policies: math.filterCommissionFeed(ROWS, DEC, ASOF), commissionMonth: DEC, userId: PID, rules: RULES, manualBonusTotal: 150, getParentLine, asOf: ASOF });
eq(r2(voucher.result.total), r2(pageFeed.total), "same total as the Commissions tab's agency-wide feed (other producers' rows never leak in)");
const otherOnly = gp.buildGameplanCommission({ policies: ROWS.filter((p) => p.user_id === PB), monthStart: DEC, userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: ASOF });
eq([otherOnly.earned, otherOnly.pending, otherOnly.changes.length], [0, 0, 0], "a teammate's rows contribute nothing to this producer's voucher");

eq(voucher.gate && { kind: voucher.gate.kind, needs: voucher.gate.needs, upside: r2(voucher.gate.upside), label: voucher.gate.label }, { kind: "tier", needs: [{ metric: "pnc_premium", needed: 1500 }], upside: 70, label: "Tier 2 of 2" }, "next tier: $1,500 more Auto/Fire premium bumps P&C +2% retroactively on 3,500 issued (+$70)");
eq(gp.formatGateCopy(voucher.gate!, "Ava's"), "$1,500 more Auto/Fire premium unlocks Ava's next tier", "Uncaptured Tier Bonus copy");
const tierEngine = math.calculateCommission({ policies: [...math.filterCommissionFeed(ROWS, DEC, ASOF), pol(PID, "issued", "Auto", 1500, iso(2026, 11, 17, 9))], commissionMonth: DEC, userId: PID, rules: RULES, manualBonusTotal: 150, getParentLine, asOf: ASOF });
eq(r2(tierEngine.issuedComm - engine.issuedComm - 1500 * 0.12), 70, "upside matches calculateCommission once the tier is actually crossed (minus the new policy's own payout)");

const LOCKED = { ...RULES, thresholds: { required_life_health_apps_to_unlock: 2 }, accelerators: [] };
const lockedV = gp.buildGameplanCommission({ policies: ROWS, monthStart: DEC, userId: PID, rules: LOCKED, manualBonusTotal: 0, getParentLine, asOf: ASOF });
const unlockedEngine = math.calculateCommission({ policies: math.filterCommissionFeed(ROWS, DEC, ASOF), commissionMonth: DEC, userId: PID, rules: { ...LOCKED, thresholds: {} }, manualBonusTotal: 0, getParentLine, asOf: ASOF });
eq([lockedV.result.isLocked, lockedV.earned, lockedV.gate?.kind, lockedV.gate?.needs], [true, 0, "unlock", [{ metric: "life_health_apps", needed: 2 }]], "locked month: $0 earned, unlock gate needs 2 Life/Health policies");
eq(r2(lockedV.gate!.upside), r2(unlockedEngine.earnedTotal), "unlock upside equals what calculateCommission pays once unlocked");
eq(gp.formatGateCopy(lockedV.gate!, "your"), "2 more Life/Health policies unlock your commission", "unlock copy for the producer's own view");
const topTier = gp.buildGameplanCommission({ policies: [...ROWS, pol(PID, "issued", "Auto", 5000, iso(2026, 11, 8))], monthStart: DEC, userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: ASOF });
eq(topTier.gate, null, "every tier reached: nothing left on the table");
const noPlan = gp.buildGameplanCommission({ policies: ROWS, monthStart: DEC, userId: PID, rules: null, manualBonusTotal: 75, getParentLine, asOf: ASOF });
eq([noPlan.earned, noPlan.pending, noPlan.gate, noPlan.planName], [75, 0, null, null], "no comp plan: bonuses only, no gate");

eq([voucher.momentum.window, voucher.momentum.label, r2(voucher.momentum.amount), voucher.momentum.policies], ["yesterday", "since yesterday", 150, 1], "momentum: the Fire policy issued yesterday (+$150)");
const quiet = gp.buildGameplanCommission({ policies: ROWS, monthStart: DEC, userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: new Date(2026, 11, 20, 12) });
eq([quiet.momentum.window, quiet.momentum.label, r2(quiet.momentum.amount)], ["week", "last 7 days", 150], "yesterday was $0: falls back to the last 7 days, labeled as such");
const earlyMonth = gp.buildGameplanCommission({ policies: ROWS, monthStart: DEC, userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: new Date(2026, 11, 5, 12) });
eq([earlyMonth.momentum.window, earlyMonth.momentum.label], ["week", "since Dec 1"], "a 7-day window that crosses the month start is clipped and labeled honestly");
eq(voucher.changes.map((c: any) => [c.kind, c.productLine, r2(c.commission)]), [["issued", "Fire", 150]], "Recent Policy Activity: an issued policy is listed once (as issued), not again as bound");
const dec12 = gp.buildGameplanCommission({ policies: ROWS, monthStart: DEC, userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: new Date(2026, 11, 12, 12) });
eq(dec12.changes.map((c: any) => [c.kind, c.productLine, r2(c.commission)]), [["bound", "Life", 600]], "Recent Policy Activity: a recent bind shows its pending estimate at this month's rates");
const pastV = gp.buildGameplanCommission({ policies: ROWS, monthStart: new Date(2026, 10, 1), userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: ASOF });
const pastEngine = math.calculateCommission({ policies: math.filterCommissionFeed(ROWS, new Date(2026, 10, 1), ASOF), commissionMonth: new Date(2026, 10, 1), userId: PID, rules: RULES, manualBonusTotal: 0, getParentLine, asOf: ASOF });
eq([r2(pastV.earned), r2(pastV.pending)], [r2(pastEngine.earnedTotal), r2(pastEngine.pipelineComm)], "past month (Nov) reconciles too");

// ---------------------------------------------------------------------------------------------------
console.log("\n[6] Production, leaderboard and contribution privacy");
const TEAM = [
  { id: PID, first_name: "Ava", last_name: "Reed", role: "producer", office_id: OFFICE_1 },
  { id: PB, first_name: "Ben", last_name: "Cole", role: "producer", office_id: OFFICE_1 },
  { id: PC, first_name: "Cara", last_name: "Diaz", role: "producer", office_id: OFFICE_2 },
  { id: OWNER, first_name: "Olive", last_name: "Park", role: "owner", office_id: OFFICE_1 },
  { id: MGR, first_name: "Max", last_name: "Hall", role: "manager", office_id: OFFICE_1 },
  { id: SVC, first_name: "Sam", last_name: "Ivy", role: "service", office_id: OFFICE_1 },
  { id: ARCH, first_name: "Old", last_name: "Hand", role: "producer", office_id: OFFICE_1, is_archived: true },
];
const PROD_ROWS = [
  ...[1, 2, 3, 4, 5].map((d) => pol(PB, "bound", "Auto", 470, iso(2026, 11, d))),
  pol(PID, "issued", "Auto", 2000, iso(2026, 11, 3)),
  pol(PID, "bound", "Life", 500, iso(2026, 11, 10)),
  pol(PID, "bound", "Fire", 500, iso(2026, 11, 11), { office_id: OFFICE_2 }),
  pol(PID, "issued", "Auto", 9000, iso(2026, 11, 5), { is_renewal: true }),
  pol(PID, "bound", "Complex Resolution", 100, iso(2026, 11, 6)),
  pol(PID, "quoted", "Auto", 4000, iso(2026, 11, 6)),
  pol(PC, "bound", "Auto", 900, iso(2026, 11, 7), { office_id: OFFICE_2 }),
  pol(OWNER, "bound", "Auto", 5000, iso(2026, 11, 8)),
  pol(OWNER, "bound", "Auto", 5000, iso(2026, 11, 9)),
  pol(PB, "bound", "Auto", 999, iso(2026, 10, 30)),
];
const prodAll = gp.productionByMember(PROD_ROWS, DEC, "all", getParentLine);
eq([prodAll.get(PID)?.apps, prodAll.get(PID)?.premium, prodAll.get(PID)?.byLine.Life], [3, 3000, { apps: 1, premium: 500 }], "production counts bound/issued new business in the month (renewals, Complex Resolution, quotes and prior months excluded)");
const prodO1 = gp.productionByMember(PROD_ROWS, DEC, OFFICE_1, getParentLine);
eq([prodO1.get(PID)?.apps, prodO1.has(PC)], [2, false], "Location filter applies to the policy's office");

const producerViewer = { id: PID, role: "producer" };
const SETTINGS_OFF = { stealth_mode_active: false, owner_visible_on_leaderboards: false };
const lb = gp.buildPackLeaderboard({ team: TEAM, production: prodO1, viewer: producerViewer, focusId: PID, settings: SETTINGS_OFF, officeId: OFFICE_1 });
eq(lb.rows.map((r: any) => [r.name, r.rank, r.apps]), [["Ben Cole", 1, 5], ["Ava Reed", 2, 2], ["Max Hall", 3, 0]], "leaderboard ranks the Location's producers; service, archived and the hidden owner are excluded");
eq(lb.chase, "You are 4 items from passing Ben for #1", "chase callout for the producer's own view");
const lbOwnerOn = gp.buildPackLeaderboard({ team: TEAM, production: prodO1, viewer: producerViewer, focusId: PID, settings: { ...SETTINGS_OFF, owner_visible_on_leaderboards: true }, officeId: OFFICE_1 });
eq(lbOwnerOn.rows.map((r: any) => [r.name, r.rank]), [["Ben Cole", 1], ["Ava Reed", 2], ["Max Hall", 3], ["Olive Park", null]], "owner_visible_on_leaderboards ON: the owner shows in their own unranked row");
const lbOwnerViewer = gp.buildPackLeaderboard({ team: TEAM, production: prodO1, viewer: { id: OWNER, role: "owner" }, focusId: PB, settings: SETTINGS_OFF, officeId: OFFICE_1 });
ok(lbOwnerViewer.rows.some((r: any) => r.id === OWNER), "the owner always sees their own row");
eq(lbOwnerViewer.chase, "Ben leads the pack by 3 items", "manager/owner view: chase copy names the selected producer");

const STEALTH = { stealth_mode_active: true, owner_visible_on_leaderboards: false };
const lbStealth = gp.buildPackLeaderboard({ team: TEAM, production: prodO1, viewer: producerViewer, focusId: PID, settings: STEALTH, officeId: OFFICE_1 });
eq([lbStealth.stealth, lbStealth.rows.map((r: any) => r.name)], [true, ["Producer A", "Ava Reed", "Producer C"]], "Stealth Mode: a producer sees teammates as Producer A/B/C, themselves by name");
eq(lbStealth.chase, "You are 4 items from passing Producer A for #1", "Stealth chase names the anonymized teammate");
const lbStealthMgr = gp.buildPackLeaderboard({ team: TEAM, production: prodO1, viewer: { id: MGR, role: "manager" }, focusId: PID, settings: STEALTH, officeId: OFFICE_1 });
eq([lbStealthMgr.stealth, lbStealthMgr.rows[0].name], [false, "Ben Cole"], "managers bypass Stealth Mode (same rule as Weekly Rank / Summit Pack)");
const lbStealthAdmin = gp.buildPackLeaderboard({ team: TEAM, production: prodO1, viewer: { id: "adm", role: "admin" }, focusId: PID, settings: STEALTH, officeId: OFFICE_1 });
eq(lbStealthAdmin.stealth, true, "admins do not bypass Stealth Mode (existing rule kept)");
const tie = gp.buildPackLeaderboard({ team: TEAM.slice(0, 2), production: new Map([[PID, { apps: 2, premium: 100, byLine: {} }], [PB, { apps: 2, premium: 100, byLine: {} }]]), viewer: producerViewer, focusId: PID, settings: SETTINGS_OFF, officeId: "all" });
eq([tie.rows.map((r: any) => r.rank), tie.chase], [[1, 1], "You are tied for #1 — one more item takes the lead"], "ties share a rank");
const empty = gp.buildPackLeaderboard({ team: TEAM, production: new Map(), viewer: producerViewer, focusId: PID, settings: SETTINGS_OFF, officeId: "all" });
const chaseRows = new Map([[PID, { apps: 1, premium: 500, byLine: {} }], [PB, { apps: 3, premium: 2350, byLine: {} }], [MGR, { apps: 6, premium: 9000, byLine: {} }]]);
eq(gp.buildPackLeaderboard({ team: TEAM, production: chaseRows, viewer: { id: MGR, role: "manager" }, focusId: PID, settings: SETTINGS_OFF, officeId: OFFICE_1 }).chase, "Ava is 3 items ($1,850) from passing Ben for #2", "chase callout: items and premium to pass the next rung");
eq(gp.buildPackLeaderboard({ team: TEAM, production: chaseRows, viewer: { id: MGR, role: "manager" }, focusId: MGR, settings: SETTINGS_OFF, officeId: OFFICE_1 }).chase, "You lead the pack by 3 items ($6,650)", "leader copy with premium lead");
eq(empty.chase, "No bound production yet this month — the first sale takes #1", "empty month chase copy");

const contribArgs = { team: TEAM, production: prodO1, viewer: producerViewer, focusId: PID, lines: LINES };
const cOff = gp.buildContribution({ ...contribArgs, mode: "producer", settings: SETTINGS_OFF });
eq([cOff.total, cOff.slices.map((s: any) => [s.label, s.value])], [14850, [["You", 2500], ["Ben Cole", 2350], ["Others", 10000]]], "By Producer: totals include the owner's production, but a hidden owner rolls into Others");
const cStealth = gp.buildContribution({ ...contribArgs, mode: "producer", settings: STEALTH });
eq(cStealth.slices.map((s: any) => [s.label, s.value]), [["You", 2500], ["Teammates", 12350]], "Stealth Mode: By Producer collapses to You vs Teammates");
const cLine = gp.buildContribution({ ...contribArgs, mode: "line", settings: STEALTH });
eq(cLine.slices.map((s: any) => [s.label, s.value]), [["Auto", 14350], ["Life", 500]], "By Line: office premium per line");
eq(gp.lineLabel("Fire"), "Fire", "Fire renders as Fire (same as Floor Scoreboard, Policy Logger, Commissions)");

// ---------------------------------------------------------------------------------------------------
console.log("\n[7] Role isolation");
eq([gp.gameplanAccess("producer"), gp.gameplanAccess("owner"), gp.gameplanAccess("admin"), gp.gameplanAccess("manager"), gp.gameplanAccess("service"), gp.gameplanAccess("bookkeeper"), gp.gameplanAccess(null)], ["self", "switcher", "switcher", "switcher", null, null, null], "producer: own Gameplan; owner/admin/manager: switcher; service/bookkeeper: none");
eq(gp.resolveGameplanSubject({ access: "self", viewerId: PID, requestedId: PB, allowedIds: [PID, PB] }), PID, "a producer requesting a teammate's Gameplan still resolves to their own");
eq(gp.resolveGameplanSubject({ access: "switcher", viewerId: MGR, requestedId: PB, allowedIds: [PID, PB] }), PB, "a manager can switch to any producer in the Location");
eq(gp.resolveGameplanSubject({ access: "switcher", viewerId: MGR, requestedId: PC, allowedIds: [PID, PB] }), PID, "a producer outside the Location falls back to the first allowed one");
eq(gp.resolveGameplanSubject({ access: null, viewerId: SVC, requestedId: PB, allowedIds: [PB] }), null, "no access: nothing resolves");
eq([
  gp.canViewGameplanCommission({ access: "self", viewerId: PID, subjectId: PID, canViewTeamComm: false }),
  gp.canViewGameplanCommission({ access: "self", viewerId: PID, subjectId: PB, canViewTeamComm: true }),
  gp.canViewGameplanCommission({ access: "switcher", viewerId: MGR, subjectId: PB, canViewTeamComm: false }),
  gp.canViewGameplanCommission({ access: "switcher", viewerId: MGR, subjectId: PB, canViewTeamComm: true }),
], [true, false, false, true], "commission math: own always; a teammate's only for owner/manager with team-commission access, never for a producer");
eq([gp.canCustomizeTargets({ access: "self", canManageSettings: true }), gp.canCustomizeTargets({ access: "switcher", canManageSettings: false }), gp.canCustomizeTargets({ access: "switcher", canManageSettings: true })], [false, false, true], "Customize Targets: owner/manager with settings access only");

const sw = gp.switcherMembers({ team: TEAM, officeId: OFFICE_1, production: prodO1 });
eq(sw.map((m: any) => m.first_name), ["Ava", "Ben", "Olive"], "switcher: active producers in the Location plus the owner who writes production (no service, archived or non-producing manager)");
eq(gp.switcherMembers({ team: TEAM, officeId: "all", production: prodAll }).map((m: any) => m.first_name), ["Ava", "Ben", "Cara", "Olive"], "All Locations switcher spans every office");
eq(gp.switcherMembers({ team: [...TEAM, { id: "m2", first_name: "Mia", role: "manager", office_id: OFFICE_1, comp_plan_id: "plan" }], officeId: OFFICE_1, production: prodO1 }).map((m: any) => m.first_name), ["Ava", "Ben", "Mia", "Olive"], "a manager carrying a comp plan counts as producing");

eq([gp.resolveDefaultDashboardTab("producer"), gp.resolveDefaultDashboardTab("producer", "commission"), gp.resolveDefaultDashboardTab("producer", "bogus"), gp.resolveDefaultDashboardTab("owner"), gp.resolveDefaultDashboardTab("bookkeeper"), gp.resolveDefaultDashboardTab("manager"), gp.resolveDefaultDashboardTab("service")], ["gameplan", "commission", "gameplan", "agent", "commission", "dashboard", "dashboard"], "landing tab: producers default to My Gameplan unless ?tab= names another tab; other roles unchanged");

const tab = src("components/gameplan/GameplanTab.tsx");
ok(/access === "switcher" && <GameplanSwitcher/.test(tab), "the switcher only renders for switcher access (never for producers)");
ok(/resolveGameplanSubject\(\{ access, viewerId, requestedId/.test(tab), "GameplanTab resolves the subject through resolveGameplanSubject");
ok(/\.eq\("user_id", subjectId\)\s*\n?\s*\.or\(`status\.eq\.bound/.test(tab.replace(/\r/g, "")), "commission feed is queried for the resolved subject only");
ok(/showCommission \? commissionFeed\(\)/.test(tab) && /showCommission && subject\?\.comp_plan_id \? planLoad\(\)/.test(tab) && /showCommission \? bonusLoad\(\)/.test(tab), "commission feed, comp plan and bonuses are never fetched without commission access");
ok(/canViewGameplanCommission\(\{ access, viewerId, subjectId, canViewTeamComm \}\)/.test(tab), "commission access goes through canViewGameplanCommission");
ok(/settings: agencySettings \?\? \{\}, officeId/.test(tab), "leaderboard reads the agency's Stealth / owner-visibility settings");
const page = src("app/dashboard/page.tsx");
ok(/activeTab === 'gameplan' && !isBookkeeper && profile && <GameplanTab[\s\S]{0,400}canViewTeamComm=\{canViewTeamComm\}/.test(page), "page renders GameplanTab with the viewer's own canViewTeamComm");
const sidebar = src("components/dashboard/DashboardSidebar.tsx");
const primary = sidebar.slice(sidebar.indexOf("const primaryItems"), sidebar.indexOf("const moreItems"));
ok(primary.indexOf('label: "My Gameplan"') > 0 && primary.indexOf('label: "My Gameplan"') < primary.indexOf('tab: "dashboard"'), "producers get My Gameplan pinned first in the nav");
ok(/tab: "gameplan", label: "Gameplan", icon: Target, show: gameplan === "switcher"/.test(sidebar), "owners/managers get a Gameplan nav item");
const layout = src("app/dashboard/layout.tsx");
ok(/resolveDefaultDashboardTab\(isBookkeeper \? "bookkeeper" : profileRow\.role, allowedUrlTab\)/.test(layout) && /isTabAllowed\(urlTab, permissions\)/.test(layout), "layout applies the landing tab once, honoring only ?tab= deep links the user may open");

// ---------------------------------------------------------------------------------------------------
console.log("\n[8] Public demo viewer");
eq(gp.gameplanAccess("manager"), "switcher", "the demo viewer (manager on the demo agency) gets the switcher");
const DEMO_TEAM = [
  { id: "d1", first_name: "Evan", last_name: "Lake", role: "producer", office_id: "eo" },
  { id: "d2", first_name: "Faye", last_name: "Moss", role: "producer", office_id: "eo" },
  { id: "d3", first_name: "Gus", last_name: "Nolan", role: "producer", office_id: "eo" },
  { id: "dm", first_name: "Hana", last_name: "Ortiz", role: "manager", office_id: "eo", comp_plan_id: "p" },
];
const demoSw = gp.switcherMembers({ team: DEMO_TEAM, officeId: "all", production: new Map() });
eq(demoSw.map((m: any) => m.id), ["d1", "d2", "d3", "dm"], "demo viewer can switch across the demo producers");
eq(demoSw.map((m: any) => gp.resolveGameplanSubject({ access: "switcher", viewerId: "viewer", requestedId: m.id, allowedIds: demoSw.map((x: any) => x.id) })), ["d1", "d2", "d3", "dm"], "each demo producer resolves read-only");
ok(demoMode.isBlockedDemoRequest("PATCH", "https://x.supabase.co/rest/v1/profiles?id=eq.d1"), "a target save (PATCH profiles) is blocked client-side in demo mode");
ok(!demoMode.isBlockedDemoRequest("HEAD", "https://x.supabase.co/rest/v1/activities?select=id") && !demoMode.isBlockedDemoRequest("GET", "https://x.supabase.co/rest/v1/policies?select=*"), "Gameplan reads (GET + HEAD counts) keep working in demo mode");
const modal = src("components/gameplan/CustomizeTargetsModal.tsx");
ok(/if \(isPublicDemoMode\(\)\) \{\s*notifyDemoBlocked\(\);\s*return;/.test(modal), "Save Targets shows the read-only demo toast instead of writing");
ok(/if \(demo\) \{\s*notifyDemoBlocked\(\);\s*return;/.test(tab) && /demo && access === "switcher"/.test(tab), "Customize Targets is visible to the demo viewer and opens the demo toast");
const demoMig = src("supabase/migrations/20261217010000_public_signup_waitlist_and_demo.sql");
ok(/public_demo_viewer_no_update/.test(demoMig), "the database also rejects demo-viewer profile updates (restrictive RLS from Phase 13)");

// ---------------------------------------------------------------------------------------------------
console.log("\n[9] Formatting & OBA-clean labels");
eq([gp.formatMoney(1850), gp.formatMoney(-12.4), gp.formatCompactMoney(2400), gp.formatCompactMoney(1250000), gp.formatCompactMoney(850)], ["$1,850", "-$12", "$2.4K", "$1.3M", "$850"], "money formats");
eq(gp.formatGoalValue("count", 2.25), "2.3", "fractional counts render with one decimal");
const GAMEPLAN_UI = ["GameplanTab", "CompPotentialCard", "PaceCard", "TodaysPlaybook", "ProductLinePacing", "OfficeContribution", "FloorStandings", "GameplanSwitcher", "CustomizeTargetsModal", "gameplanUi"];
const ui = GAMEPLAN_UI.map((f) => src(`components/gameplan/${f}.tsx`)).join("\n");
ok(!/clock[- ]?in|time ?clock/i.test(ui), "no time-clock / clock-in widgets");
ok(/lineLabel\(/.test(tab) && /\[\.\.\.GAMEPLAN_LINES\]/.test(tab), "Product Line Pacing always paces the five parent lines (GAMEPLAN_LINES), labeled through lineLabel");

// ---------------------------------------------------------------------------------------------------
console.log("\n[10] Comp plan scope (dashboard payload + RLS)");
eq(gp.compPlanFetchScope({ canViewTeamComm: false, compPlanId: "p1" }), { kind: "own", planId: "p1" }, "a producer loads only their own plan");
eq(gp.compPlanFetchScope({ canViewTeamComm: false, compPlanId: null }), { kind: "none" }, "a producer with no plan loads no plans at all");
eq(gp.compPlanFetchScope({ canViewTeamComm: true, compPlanId: null }), { kind: "agency" }, "team-commission access (owner/admin/manager/bookkeeper, demo viewer) loads the agency's plans");
const planReads = page.match(/from\('comp_plans'\)\.select\([^)]*\)/g) || [];
eq(planReads.length, 1, "the dashboard has exactly one comp_plans read");
ok(!/fetchCompPlans\(/.test(page), "the unscoped fetchCompPlans(agencyId) loader is gone");
ok(/const scope = compPlanFetchScope\(\{ canViewTeamComm, compPlanId: profile\?\.comp_plan_id \}\);/.test(page)
  && /if \(scope\.kind === 'own'\) query = query\.eq\('id', scope\.planId\);/.test(page)
  && /if \(scope\.kind !== 'none'\) \{/.test(page), "the read is scoped by canViewTeamComm (own row / none / agency)");
ok(/if \(!agencyId \|\| \(!agencySettingsLoaded && !agencySettingsFailed\)\) return;/.test(page), "the read waits for custom_roles (agencySettings), so a revoked role never loads the agency set first");
const gpTab = src("components/gameplan/GameplanTab.tsx");
ok(/from\("comp_plans"\)\.select\("id, name, rules"\)\.eq\("id", subject\?\.comp_plan_id/.test(gpTab), "Gameplan loads only its subject's plan");

const scopeMig = src("supabase/migrations/20261217020000_scope_comp_plans_select.sql");
const teamCommFn = src("supabase/migrations/20261203010000_ips_revenue_commissions_roam.sql").match(/create or replace function public\.user_can_view_team_commissions[\s\S]*?\n\$\$;/)?.[0];
ok(!!teamCommFn, "production user_can_view_team_commissions definition extracted");
const pg = new PGlite();
await pg.exec(`
  create role anon; create role authenticated;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
  create table public.agencies(id uuid primary key, custom_roles jsonb);
  create table public.profiles(id uuid primary key, agency_id uuid references public.agencies(id), role text, comp_plan_id uuid, is_archived boolean default false);
  create table public.comp_plans(id uuid primary key, agency_id uuid references public.agencies(id), name text, rules jsonb default '{}', created_at timestamptz default now());
  alter table public.profiles enable row level security;
  create policy profiles_self on public.profiles for select using (id = auth.uid());
  alter table public.comp_plans enable row level security;
  create policy "Owners can manage comp plans" on public.comp_plans for all using ((agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid())) and ((select profiles.role from profiles where profiles.id = auth.uid()) = 'owner'::text));
  create policy "Agency can view comp plans" on public.comp_plans for select using (agency_id = (select profiles.agency_id from profiles where profiles.id = auth.uid()));
  grant select on public.agencies, public.profiles, public.comp_plans to anon, authenticated;
  ${teamCommFn}
`);
const U = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const AG = { A: U(9001), B: U(9002), C: U(9003), DEMO: "a523642c-4a0a-479a-b2eb-e37864b9626f" };
const PL = { A1: U(8001), A2: U(8002), A3: U(8003), B1: U(8004), C1: U(8005), C2: U(8006), D1: U(8007), D2: U(8008) };
await pg.exec(`
  insert into public.agencies values
    ('${AG.A}', null), ('${AG.B}', '[]'),
    ('${AG.C}', '[{"id":"producer","permissions":{"view_team_comm":true}},{"id":"manager","permissions":{"view_team_comm":false}},{"id":"csr","permissions":{"view_team_comm":true}}]'),
    ('${AG.DEMO}', '[{"id":"manager","permissions":{"view_team_comm":true}}]');
  insert into public.comp_plans(id, agency_id, name) values
    ('${PL.A1}', '${AG.A}', 'A1'), ('${PL.A2}', '${AG.A}', 'A2'), ('${PL.A3}', '${AG.A}', 'A3'), ('${PL.B1}', '${AG.B}', 'B1'),
    ('${PL.C1}', '${AG.C}', 'C1'), ('${PL.C2}', '${AG.C}', 'C2'), ('${PL.D1}', '${AG.DEMO}', 'D1'), ('${PL.D2}', '${AG.DEMO}', 'D2');
  insert into public.profiles(id, agency_id, role, comp_plan_id, is_archived) values
    ('${U(1)}', '${AG.A}', 'owner', null, false), ('${U(2)}', '${AG.A}', 'admin', null, false), ('${U(3)}', '${AG.A}', 'manager', '${PL.A3}', false),
    ('${U(4)}', '${AG.A}', 'bookkeeper', null, false), ('${U(5)}', '${AG.A}', 'producer', '${PL.A1}', false), ('${U(6)}', '${AG.A}', 'producer', '${PL.A2}', false),
    ('${U(7)}', '${AG.A}', 'producer', null, false), ('${U(8)}', '${AG.A}', 'producer', '${PL.A1}', true), ('${U(9)}', '${AG.A}', 'producer', '${PL.B1}', false),
    ('${U(10)}', '${AG.A}', 'service', '${PL.A2}', false), ('${U(11)}', '${AG.B}', 'producer', '${PL.B1}', false),
    ('${U(12)}', '${AG.C}', 'producer', '${PL.C1}', false), ('${U(13)}', '${AG.C}', 'manager', '${PL.C2}', false), ('${U(14)}', '${AG.C}', 'csr', null, false),
    ('${U(15)}', '${AG.DEMO}', 'manager', null, false);
`);
const plansAs = async (role: "anon" | "authenticated", uid: string | null) => {
  await pg.exec("begin");
  try {
    await pg.exec(`set local role ${role}; select set_config('request.jwt.claim.sub', '${uid ?? ""}', true);`);
    const r = await pg.query<{ name: string }>("select name from public.comp_plans order by name");
    return r.rows.map((x) => x.name);
  } finally { await pg.exec("rollback"); }
};
eq(await plansAs("authenticated", U(5)), ["A1", "A2", "A3"], "before the migration a producer can read every plan in the agency (the leak)");
let replayed = true;
try { await pg.exec(scopeMig); await pg.exec(scopeMig); } catch (e) { replayed = false; console.log(e); }
ok(replayed, "migration 20261217020000 applies and replays idempotently");
const pols = (await pg.query<{ policyname: string; cmd: string }>("select policyname, cmd from pg_policies where tablename = 'comp_plans' order by policyname")).rows.map((r) => `${r.policyname}:${r.cmd}`);
eq(pols, ["Owners can manage comp plans:ALL", "comp_plans_select_scoped:SELECT"], "the agency-wide SELECT policy is replaced; owner management is unchanged");
const expectPlans: [string, string | null, string[], "anon" | "authenticated"][] = [
  ["owner", U(1), ["A1", "A2", "A3"], "authenticated"],
  ["admin", U(2), ["A1", "A2", "A3"], "authenticated"],
  ["manager", U(3), ["A1", "A2", "A3"], "authenticated"],
  ["bookkeeper", U(4), ["A1", "A2", "A3"], "authenticated"],
  ["producer (own plan A1)", U(5), ["A1"], "authenticated"],
  ["producer (own plan A2)", U(6), ["A2"], "authenticated"],
  ["producer with no plan", U(7), [], "authenticated"],
  ["archived producer", U(8), [], "authenticated"],
  ["producer pointed at another agency's plan", U(9), [], "authenticated"],
  ["service rep (own plan A2)", U(10), ["A2"], "authenticated"],
  ["producer in agency B", U(11), ["B1"], "authenticated"],
  ["custom_roles: producer granted view_team_comm", U(12), ["C1", "C2"], "authenticated"],
  ["custom_roles: manager with view_team_comm revoked", U(13), ["C2"], "authenticated"],
  ["custom_roles: csr granted view_team_comm", U(14), ["C1", "C2"], "authenticated"],
  ["Public Demo Viewer (manager on the Evergreen demo agency)", U(15), ["D1", "D2"], "authenticated"],
  ["anon", null, [], "anon"],
];
for (const [label, uid, want, role] of expectPlans) eq(await plansAs(role, uid), want, `RLS: ${label}`);

// ---------------------------------------------------------------------------------------------------
console.log("\n[11] Fire label, 60/40 P&C split (no other invented line quotas), trimmed possessives, US office holidays");
const gpUi = ui;
ok(!/Property/.test(src("utils/gameplanMath.ts")) && !/Property/.test(gpUi), "no \"Property\" alias left in gameplanMath.ts or components/gameplan/*");
eq([gp.lineLabel("Fire"), gp.GATE_METRIC_NOUN.pnc_premium.one], ["Fire", "Auto/Fire premium"], "Fire everywhere, incl. the P&C gate noun");
eq(gp.GOAL_SOURCE_LABEL, { custom: "Custom target", comp_plan: "Comp plan target", agency_share: "Agency share", baseline: "Starter target", pc_split: "60/40 P&C target" }, "source labels");

const MANUAL_TWO = { monthly_target_bound: 30, monthly_target_premium: 0, daily_target_touchpoints: 0, daily_target_quotes: 0, annual_target_life_apps: 24, is_manual_goals: true };
const two = resolve(MANUAL_TWO);
eq([two.manual, two.apps, two.premium, two.quotes, two.touches], [true, { value: 30, source: "custom" }, null, null, null], "manual Total Apps + Life: no premium / quote / activity target is invented");
eq(two.lines, { Life: { value: 2, source: "custom" }, Auto: { value: 17, source: "pc_split" }, Fire: { value: 11, source: "pc_split" } }, "manual Total Apps 30 + Life 2: P&C pool 28 splits 60/40 -> Auto 17 / Fire 11; zero Commercial / Health quotas");
const prodMix = { apps: 6, premium: 9100, byLine: { Auto: { apps: 3, premium: 4200 }, Fire: { apps: 2, premium: 2400 }, Life: { apps: 1, premium: 2500 } } };
const twoGoals = gp.buildGameplanGoals({ targets: two, production: prodMix, activity: { touches: 40, quotes: 9 }, lines: LINES, pace: mid });
eq(twoGoals.lineBars.map((b: any) => [b.label, b.current, b.target, b.source]), [["Auto", 3, 17, "pc_split"], ["Fire", 2, 11, "pc_split"], ["Life", 1, 2, "custom"]], "Product Line Pacing: Auto / Fire (60/40 split) and Life get paced bars");
eq(twoGoals.lineRows.map((r: any) => [r.line, r.apps, r.premium, !!r.bar, Math.round(r.fillPct)]), [["Auto", 3, 4200, true, 0], ["Fire", 2, 2400, true, 0], ["Commercial", 0, 0, false, 0], ["Life", 1, 2500, true, 0], ["Health", 0, 0, false, 0]], "all five line rows are present; empty untargeted Commercial / Health keep an empty track (never hidden)");
eq(twoGoals.focusGoals.map((g: any) => g.key), ["apps", "line:Auto", "line:Fire", "line:Life"], "Today's Playbook only sees paced targets (bound items + Auto / Fire / Life), never an uncapped line");
const twoSummary = gp.focusSummary(twoGoals.focusGoals);
const twoCatch = gp.catchUpFocus(twoGoals.focusGoals, mid);
const twoWin = gp.closestWin(twoGoals.focusGoals);
eq(twoSummary.total, 4, "\"X of Y paced targets on track\" counts the 4 paced targets, not 9");
const PACED = ["apps", "line:Auto", "line:Fire", "line:Life"];
ok(!!twoCatch && PACED.includes(twoCatch.goal.key) && (!twoWin || PACED.includes(twoWin.key)), "Daily Pace Recovery / Closest Target never pick an uncapped line", { catch: twoCatch?.goal.key, win: twoWin?.key });
eq(gp.overallProgress([twoGoals.funnel.apps, twoGoals.funnel.premium], mid).basis, "items", "Workday Pace Index averages only the production goals that have a target");
const noProd = gp.overallProgress([null, null], mid);
ok(noProd.basis === null && noProd.pct === 0 && allFinite(noProd), "no production target: basis null (the Pace Index renders its empty state), all finite", noProd);

const ALEX = { monthly_target_bound: 32, monthly_target_premium: 31500, daily_target_touchpoints: 13, daily_target_quotes: 4, annual_target_life_apps: 25, is_manual_goals: false };
const alex = resolve(ALEX);
ok(alex.manual && [alex.apps, alex.premium, alex.quotes, alex.touches].every((t: any) => t?.source === "custom"), "saved non-default targets (Evergreen's Alex) count as manual: Custom target on each saved metric", alex);
eq(Object.fromEntries(Object.entries(alex.lines).map(([k, v]: any) => [k, [v.value, v.source]])), { Life: [2, "custom"], Auto: [18, "pc_split"], Fire: [12, "pc_split"] }, "Alex: Total Apps 32 - Life 2 = 30 P&C apps -> Auto 18 / Fire 12; no Commercial / Health quota");
const gated = resolve(MANUAL_TWO, { rules: { thresholds: { required_premium_to_unlock: 30000, required_life_health_apps_to_unlock: 5 } } });
eq([gated.premium, gated.lines.Life, gated.lines.Auto?.value, gated.lines.Fire?.value, Object.keys(gated.lines).sort()], [{ value: 30000, source: "comp_plan" }, { value: 5, source: "comp_plan" }, 15, 10, ["Auto", "Fire", "Life"]], "manual mode honors real comp-plan gates (labeled Comp plan target); the P&C pool subtracts the gated Life target (30 - 5 = 25 -> 15 / 10)");
eq(gp.draftFromTargets(two, 22, MANUAL_TWO), { monthlyApps: 30, monthlyPremium: 0, dailyTouches: 0, dailyQuotes: 0, annualLifeApps: 24 }, "Customize Targets prefills saved targets only (blank = no target), never a synthesized value");
const STORMY = { monthly_target_bound: 0, monthly_target_premium: 0, daily_target_touchpoints: 0, daily_target_quotes: 0, annual_target_life_apps: 0, is_manual_goals: false };
const stormy = gp.resolveGameplanTargets({ member: STORMY, agency: { monthly_target_apps: 20, annual_target_premium: 1000000, annual_target_auto_apps: 500, annual_target_fire_apps: 250, annual_target_commercial_apps: 50, annual_target_life_apps: 100, annual_target_health_apps: 50 }, rules: null, activeProducerCount: 3, totalWorkdays: 22, lines: LINES });
ok(!stormy.manual && Object.keys(stormy.lines).length === 5 && stormy.apps?.source === "agency_share" && !!stormy.touches && !!stormy.quotes, "Evergreen producer with no saved targets stays fully populated from Agency share (all 5 lines, funnel targets)", stormy);
ok(/goals\.focusGoals/.test(tab) && !/allGoals/.test(tab), "GameplanTab feeds Today's Playbook from focusGoals only");

eq([gp.possessiveOf("Alex "), gp.possessiveOf("  Ava"), gp.possessiveOf(""), gp.memberFirstName({ id: "x", first_name: "Alex ", last_name: "Lee" }), gp.memberName({ id: "x", first_name: "Alex ", last_name: " Lee" })], ["Alex's", "Ava's", "Teammate's", "Alex", "Alex Lee"], "\"Alex \" formats as \"Alex's\" (never \"Alex 's\")");
const lbTrim = gp.buildPackLeaderboard({ team: [{ id: "t1", first_name: "Alex ", last_name: "Lee", role: "producer", office_id: "o" }], production: new Map(), viewer: { id: "v", role: "manager" }, focusId: "t1", settings: {}, officeId: "all" });
eq(lbTrim.rows[0].shortName, "Alex", "Pack Leaderboard chase copy uses the trimmed first name");
ok(/possessiveOf\(memberFirstName\(subject\)\)/.test(tab) && !/\$\{firstName\}'s/.test(tab), "subtitle, Uncaptured Tier Bonus and Tier Unlock all use the trimmed possessive");

const d = (m: number, day: number, y = 2026) => new Date(y, m, day, 12);
eq([d(0, 1), d(4, 25), d(6, 4), d(8, 7), d(10, 26), d(11, 25)].map((x) => gp.isUsOfficeHoliday(x)), [true, true, true, true, true, true], "2026 holidays: New Year's, Memorial Day (May 25), July 4, Labor Day (Sep 7), Thanksgiving (Nov 26), Christmas (Dec 25)");
eq([d(4, 18), d(8, 14), d(10, 19), d(11, 24)].map((x) => gp.isUsOfficeHoliday(x)), [false, false, false, false], "neighboring days are not holidays");
eq([gp.isWorkday(d(11, 25)), gp.isWorkday(d(11, 25), 7), gp.isWorkday(d(11, 24))], [false, false, true], "Fri Dec 25, 2026 is never a workday (even on a 7-day week); Dec 24 is");
const xmasEve = gp.workdayPace("2026-12", new Date(2026, 11, 24, 10));
eq([xmasEve.remainingWorkdays, xmasEve.catchUpWorkdays], [4, 5], "Dec 24: remaining workdays skip Dec 25 (Dec 28-31 = 4; +today = 5)");
const xmas = gp.workdayPace("2026-12", new Date(2026, 11, 25, 10));
eq([xmas.todayIsWorkday, xmas.remainingWorkdays, xmas.catchUpWorkdays, xmas.elapsedWorkdays], [false, 4, 4, 18], "on Christmas Day itself the office is closed: no catch-up today");
let paceFinite = true;
for (let day = new Date(2026, 0, 1); day < new Date(2028, 0, 1); day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
  const p = gp.workdayPace(gp.localMonthKeyOf(day), day);
  const b = gp.buildGoalBar({ key: "apps", label: "A", unit: "count", current: 3, target: 20, source: "custom" }, p);
  if (!allFinite(p) || !allFinite(b) || p.totalWorkdays <= 0) { paceFinite = false; break; }
}
ok(paceFinite, "every day of 2026-2027: pace and bars finite (no NaN / Infinity), every month has workdays");
ok(
  !fs.readdirSync(`${APP}/supabase/migrations`)
    .filter((f) => f.slice(0, 14) > "20261217020000")
    .some((f) => /alter table (if exists )?(public\.)?profiles\b|update\s+(public\.)?profiles\s+set[^;]*_target_/i.test(fs.readFileSync(`${APP}/supabase/migrations/${f}`, "utf8"))),
  "no later migration touches the profiles target columns (targets stay where they are)"
);

// ---------------------------------------------------------------------------------------------------
console.log("\n[12] Executive Cockpit: 60/40 edges, Bonus / Uncapped lines, benchmark copy, Floor Standings");
eq(gp.GAMEPLAN_LINES, ["Auto", "Fire", "Life", "Commercial", "Health"], "Product Line Pacing order: Auto, Fire, Life, Commercial, Health");
eq(gp.benchmarkLabel(mid), "Day 13 Benchmark (59%)", "benchmark copy: Day N Benchmark (X%)");
const lifeHeavy = resolve({ ...MANUAL_TWO, monthly_target_bound: 2, annual_target_life_apps: 36 });
eq(Object.keys(lifeHeavy.lines), ["Life"], "Life target >= Total Apps: the P&C pool is 0, so no Auto / Fire quota is invented");
const autoOnly = gp.resolveGameplanTargets({ member: MANUAL_TWO, agency: AGENCY, rules: null, activeProducerCount: 4, totalWorkdays: 22, lines: ["Auto", "Life"] });
eq(autoOnly.lines.Auto, { value: 28, source: "pc_split" }, "an agency without Fire puts the whole P&C pool on Auto");
const noLife = resolve({ ...MANUAL_TWO, annual_target_life_apps: 0 });
eq([noLife.lines.Auto?.value, noLife.lines.Fire?.value, noLife.lines.Life], [18, 12, undefined], "no Life target: the whole Total Apps splits 60/40 (30 -> 18 / 12)");
eq([stormy.lines.Auto?.source, stormy.lines.Fire?.source], ["agency_share", "agency_share"], "the 60/40 split only applies to a saved Total Apps; fallback producers keep the agency's own line mix");
const splitSum = [7, 10, 23, 31, 99].every((n) => { const t = resolve({ ...MANUAL_TWO, monthly_target_bound: n, annual_target_life_apps: 12 }); return (t.lines.Auto?.value ?? 0) + (t.lines.Fire?.value ?? 0) === n - 1; });
ok(splitSum, "Auto + Fire always add back to Total Apps - Life (no rounding drift)");

const commMix = { apps: 10, premium: 20000, byLine: { Auto: { apps: 3, premium: 4200 }, Fire: { apps: 2, premium: 2400 }, Commercial: { apps: 4, premium: 12000 }, Life: { apps: 1, premium: 1400 } } };
const commGoals = gp.buildGameplanGoals({ targets: two, production: commMix, activity: { touches: 0, quotes: 0 }, lines: [...gp.GAMEPLAN_LINES], pace: mid });
const comm = commGoals.lineRows.find((r: any) => r.line === "Commercial");
const health = commGoals.lineRows.find((r: any) => r.line === "Health");
eq([comm.bar, comm.apps, comm.premium, Math.round(comm.fillPct), health.bar, health.fillPct], [null, 4, 12000, 100, null, 0], "untargeted Commercial: no quota, X bound • $Y premium, filled against the producer's best line; Health at 0 renders an empty track");
ok(commGoals.lineRows.every((r: any) => r.bar || !commGoals.focusGoals.some((g: any) => g.key === r.key)), "uncapped lines never reach pace penalties or catch-up (focusGoals)");
ok(!commGoals.lineBars.some((b: any) => /Commercial|Health/.test(b.label)), "untargeted Commercial / Health never get a status (so never Behind)");
eq(gp.UNCAPPED_LINE_LABEL, "Bonus / Uncapped", "uncapped pill label");
const pacingSrc = src("components/gameplan/ProductLinePacing.tsx");
const uiSrc = src("components/gameplan/gameplanUi.tsx");
const openTrack = uiSrc.slice(uiSrc.indexOf("export function OpenTrackRow"));
ok(/pill=\{UNCAPPED_LINE_LABEL\}/.test(pacingSrc) && /row\.bar \?/.test(pacingSrc), "Product Line Pacing renders untargeted rows with the Bonus / Uncapped pill");
ok(!/StatusPill|BenchmarkTick|STATUS_FILL/.test(openTrack), "the uncapped track has no status pill and no benchmark tick");

const FS_TEAM = [
  { id: "s1", first_name: "Ana", last_name: "Diaz", role: "producer", office_id: "o" },
  { id: "s2", first_name: "Ben", last_name: "Ruiz", role: "producer", office_id: "o" },
  { id: "s3", first_name: "Cal", last_name: "Park", role: "producer", office_id: "o" },
  { id: "ow", first_name: "Olga", last_name: "Stone", role: "owner", office_id: "o" },
];
const fsProd = new Map([["s1", { apps: 5, premium: 5000, byLine: {} }], ["s2", { apps: 3, premium: 3000, byLine: {} }], ["s3", { apps: 3, premium: 2000, byLine: {} }], ["ow", { apps: 2, premium: 10000, byLine: {} }]]);
const fsArgs = { team: FS_TEAM, production: fsProd, focusId: "s1", officeId: "o" };
const fsOff = gp.buildFloorStandings({ leaderboard: gp.buildPackLeaderboard({ ...fsArgs, viewer: { id: "s1", role: "producer" }, settings: SETTINGS_OFF }), production: fsProd });
eq(fsOff.rows.map((r: any) => [r.name, r.rank, r2(r.itemShare), r2(r.premiumShare), r.gap]), [
  ["Ana Diaz", 1, 38.46, 25, "+2 items ahead of #2"],
  ["Ben Ruiz", 2, 23.08, 15, "3 items to pass #1"],
  ["Cal Park", 3, 23.08, 10, "1 item to pass #2"],
], "Floor Standings: rank, office share (items / premium) and rank-gap callouts");
eq([fsOff.totalApps, fsOff.totalPremium, r2(fsOff.otherShare.items), r2(fsOff.otherShare.premium)], [13, 20000, 15.38, 50], "a hidden owner stays in the office totals and shows only as the Others share");
const fsOwner = gp.buildFloorStandings({ leaderboard: gp.buildPackLeaderboard({ ...fsArgs, viewer: { id: "s1", role: "producer" }, settings: { ...SETTINGS_OFF, owner_visible_on_leaderboards: true } }), production: fsProd });
eq([fsOwner.rows.map((r: any) => [r.name, r.rank, r.gap]).pop(), fsOwner.otherShare], [["Olga Stone", null, null], { items: 0, premium: 0 }], "owner_visible_on_leaderboards: the owner is listed unranked with no gap, nothing left in Others");
const fsStealth = gp.buildFloorStandings({ leaderboard: gp.buildPackLeaderboard({ ...fsArgs, viewer: { id: "s1", role: "producer" }, settings: STEALTH }), production: fsProd });
ok(fsStealth.stealth && fsStealth.rows[0].name === "Ana Diaz" && fsStealth.rows.slice(1).every((r: any) => !/Ben|Ruiz|Cal|Park/.test(r.name)), "Stealth Mode: teammates stay anonymized in Floor Standings", fsStealth.rows.map((r: any) => r.name));
const fsTie = gp.buildFloorStandings({ leaderboard: gp.buildPackLeaderboard({ ...fsArgs, production: new Map([["s1", { apps: 4, premium: 900, byLine: {} }], ["s2", { apps: 4, premium: 900, byLine: {} }]]), viewer: { id: "s1", role: "producer" }, settings: SETTINGS_OFF }), production: new Map() });
eq([fsTie.rows[0].gap, fsTie.rows[1].gap, fsTie.rows[2].gap, fsTie.totalApps, fsTie.rows[0].itemShare], ["Tied for #1", "Tied for #1", null, 0, 0], "ties read Tied for #1; zero production has no gap and no divide-by-zero share");
ok(/buildFloorStandings\(\{ leaderboard, production: officeProduction \}\)/.test(tab), "Floor Standings is built from the privacy-filtered Pack Leaderboard");

const NEW_COPY = ["Producer Desk Preview", "Issued Pay MTD", "90-Day Pending Hopper", "Uncaptured Tier Bonus", "Comp & Tier Potential", "Recent Policy Activity", "Activity-to-Bind Funnel", "Product Line Pacing", "Today's Playbook", "paced targets on track", "Next Tier", "Daily Pace Recovery", "Closest Target", "Office Contribution", "By Producer", "By Line", "Floor Standings", "Run 2-Min AI Spar →", "Of Goal"];
eq(NEW_COPY.filter((c) => !ui.includes(c)), [], "Gameplan v3 copy present");
const OLD_COPY = [/See what each producer sees/, /Should be [^"]*by now/, /Today(&apos;|')s Pace/, /Commission Voucher/i, /Left on the Table/, /What Changed/, /Your Focus Today/, /need a push/, /close to achieving/, /Workday Pace Index/, /Office Share/, /Launch 2-Min/];
eq(OLD_COPY.filter((r) => r.test(ui)).map(String), [], "retired copy is gone from components/gameplan/*");
ok(modal.includes("P&C app target splits 60% Auto / 40% Fire automatically after subtracting Monthly Life target."), "Customize Targets explains the 60/40 split under Monthly Total Apps");
ok(
  /xl:grid-cols-\[minmax\(0,42fr\)_minmax\(0,58fr\)\][\s\S]*<CompPotentialCard[\s\S]*<PaceCard[\s\S]*<TodaysPlaybook[\s\S]*xl:grid-cols-\[minmax\(0,55fr\)_minmax\(0,45fr\)\][\s\S]*<ProductLinePacing[\s\S]*<OfficeContribution[\s\S]*<FloorStandings/.test(tab),
  "layout: hero row (Comp & Tier Potential 42 | Pace 58), full-width Today's Playbook, then Line Pacing 55 | Office Contribution + Floor Standings 45"
);
const paceSrc = src("components/gameplan/PaceCard.tsx");
ok(/2 \* Math\.PI \* R/.test(paceSrc) && /rotate\(-90/.test(paceSrc) && !/ A \$\{R\}/.test(paceSrc), "the pace dial is a full 360° ring (no half-circle speedometer arc)");
ok(/pointAt\(benchmarkPct\)/.test(paceSrc) && /benchmarkLabel\(pace\)/.test(paceSrc), "the Day N Benchmark sits on the ring as a dot and is captioned below it");
ok(/rows\.map\(\(row\)/.test(paceSrc) && /<GoalRow/.test(paceSrc), "the three funnel bars (benchmark tick, status, per-workday need) share the Pace card");
const officeSrc = src("components/gameplan/OfficeContribution.tsx");
ok(!/<circle|Donut/.test(officeSrc) && /data\.slices\.map[\s\S]*width: `\$\{Math\.max\(0, s\.pct\)\}%`/.test(officeSrc), "Office Contribution uses a stacked share bar, not a donut");
ok(/buildContribution\(\{ \.\.\.args, mode: "producer" \}\)/.test(tab) && /team: roster/.test(tab), "Office Contribution is built from the viewer-filtered roster");
const standingsSrc = src("components/gameplan/FloorStandings.tsx");
ok(/r\.isFocus \? "bg-emerald-500"/.test(standingsSrc) && /r\.apps \/ maxApps/.test(standingsSrc) && /standings\.chase/.test(standingsSrc), "Floor Standings: comparison bars (emerald for the viewed producer) with the rank-gap callout");
const playbookSrc = src("components/gameplan/TodaysPlaybook.tsx");
ok(/md:grid-cols-3/.test(playbookSrc) && (playbookSrc.match(/<Tile/g) || []).length === 3, "Today's Playbook is a 3-across band");
ok(/onSpar=\{startSpar\}/.test(tab) && /onStartSpar\(\{ productLine, premiumAmount: avg, notes \}\)/.test(tab), "the AI Spar bridge is preserved");

// ---------------------------------------------------------------------------------------------------
console.log("\n[13] Public Demo Viewer never appears on rosters, standings, switchers or leaderboards");
const VIEWER = { id: "affbeaf3-64d0-41df-84fd-ab672a800465", first_name: "Demo", last_name: "Visitor", role: "manager", office_id: "o" };
const realTeam = [...FS_TEAM];
const viewerRoster = demoMode.rosterWithViewer(realTeam, VIEWER, true);
eq(viewerRoster.map((m: any) => m.id), ["s1", "s2", "s3", "ow"], "signed in via /demo: the viewer is not added to its own roster");
eq(demoMode.rosterWithViewer([...realTeam, VIEWER], VIEWER, true).map((m: any) => m.id), ["s1", "s2", "s3", "ow"], "...and is dropped even if a stale read included it");
const zeroMgr = { id: "m0", first_name: "Day", last_name: "One", role: "manager", office_id: "o" };
eq(demoMode.rosterWithViewer(realTeam, zeroMgr, false).map((m: any) => m.id), ["s1", "s2", "s3", "ow", "m0"], "a real manager at 0 on Day 1 is still listed (only the synthetic viewer is excluded)");
eq(demoMode.rosterWithViewer(realTeam, realTeam[0], false).length, 4, "a signed-in member already on the roster is not duplicated");
const demoStandings = gp.buildFloorStandings({ leaderboard: gp.buildPackLeaderboard({ team: viewerRoster, production: fsProd, viewer: { id: VIEWER.id, role: "manager" }, focusId: "s1", settings: SETTINGS_OFF, officeId: "o" }), production: fsProd });
ok(!demoStandings.rows.some((r: any) => r.id === VIEWER.id || /Demo Visitor/.test(r.name)) && demoStandings.rows.length === 3, "Floor Standings has no Demo Visitor row", demoStandings.rows.map((r: any) => r.name));
eq(demoStandings.totalApps, 13, "% Office Share denominator is the real office's production only");
ok(!gp.switcherMembers({ team: viewerRoster, officeId: "all", production: fsProd }).some((m: any) => m.id === VIEWER.id), "the Showing: [Producer] switcher never offers the viewer");
const day1 = gp.buildPackLeaderboard({ team: [...realTeam, zeroMgr], production: new Map(), viewer: { id: "ow", role: "owner" }, focusId: "s1", settings: SETTINGS_OFF, officeId: "o" });
ok(day1.rows.some((r: any) => r.id === "s1" && r.apps === 0), "Day 1 (all producers at 0): real producers stay on the leaderboard");
ok(/rosterWithViewer\(team, profile, demo\)/.test(tab) && !/\[\.\.\.rows, profile\]/.test(tab), "GameplanTab builds its roster through rosterWithViewer");
for (const f of ["components/IpsProductionTab.tsx", "components/commission/IpsCommissionsPanel.tsx"]) {
  const s = src(f);
  ok(/rosterWithViewer<any>\(team, profile, demo\)/.test(s) && !/list\.push\(profile\)/.test(s), `${f.split("/").pop()} builds its roster through rosterWithViewer`);
}
ok(/isPublicDemoUser\(sessionData\.session\?\.user\)[\s\S]{0,200}data\.filter\(\(m: any\) => m\.id !== viewerId\)/.test(page), "dashboard fetchTeam (Team Scoreboard, Weekly Rank, Team Commissions, Agency MTD) drops the viewer from its own team read");
const hideMig = src("supabase/migrations/20261217010000_public_signup_waitlist_and_demo.sql");
ok(/create policy profiles_hide_public_demo_viewers\s+on public\.profiles as restrictive for select to authenticated/.test(hideMig), "RLS hides the viewer's profile from every other member (Jordan Price never sees it)");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
