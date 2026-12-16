// Vector Executive Sheets: 1-page Weekly Rank, Agency MTD and Team Payroll, plus the per-producer
// Commission Statement (1 page up to ONE_PAGE_ROW_LIMIT rows, then continued onto page 2+).
//
// jspdf + jspdf-autotable are loaded with import() inside renderExecutivePdf, and the report tabs
// import() this module from their Download PDF click handler, so neither library nor this file is
// part of the initial dashboard bundle. Everything above renderExecutivePdf is pure (no DOM, no
// jspdf) so scripts/verify/pdf-audit.mts can build and render the same sheets in Node.
//
// The sheet is always drawn in the light print palette below: it is vector output, not a capture
// of the page, so Dark Mode never reaches it.
import type { jsPDF as JsPdfDoc } from "jspdf";
import type { CellHookData, HookData, Table, UserOptions } from "jspdf-autotable";

export const PDF_PALETTE = {
  ink: "#0f172a",
  ink2: "#475569",
  muted: "#64748b",
  surface: "#f8fafc",
  zebra: "#f1f5f9",
  headFill: "#e2e8f0",
  rule: "#cbd5e1",
  paper: "#ffffff",
  teal: "#0d9488",
  blue: "#2563eb",
  badgeFill: "#f0fdfa",
} as const;

// US Letter landscape, in points.
export const PDF_LAYOUT = {
  pageWidth: 792,
  pageHeight: 612,
  margin: 28,
  headerHeight: 42,
  kpiGap: 10,
  kpiHeight: 50,
  tableGap: 10,
  footerHeight: 14,
} as const;

const CONTENT_WIDTH = PDF_LAYOUT.pageWidth - PDF_LAYOUT.margin * 2;
const HEADER_BOTTOM = PDF_LAYOUT.margin + PDF_LAYOUT.headerHeight;
const KPI_TOP = HEADER_BOTTOM + PDF_LAYOUT.kpiGap;
export const TABLE_TOP = KPI_TOP + PDF_LAYOUT.kpiHeight + PDF_LAYOUT.tableGap;
export const TABLE_BOTTOM = PDF_LAYOUT.pageHeight - PDF_LAYOUT.margin - PDF_LAYOUT.footerHeight;
const NOTE_FONT = 7;
const NOTE_LINE = 10;
const MIN_FONT = 6.5;
const MIN_PADDING = 1.5;

export type LineCounts = { Auto: number; Fire: number; Life: number; Commercial: number; Health: number };
export const LINE_KEYS = ["Auto", "Fire", "Life", "Commercial", "Health"] as const;
const LINE_LABELS: Record<(typeof LINE_KEYS)[number], string> = { Auto: "Auto", Fire: "Fire", Life: "Life", Commercial: "Comm", Health: "Health" };

type Align = "left" | "center" | "right";
type Accent = "teal" | "blue";
export type KpiCard = { label: string; value: string; sub: string; accent: Accent };
export type SheetColumn = { key: string; label: string; align: Align; width: number; strong?: boolean; secondary?: boolean };
export type SheetGroup = { label: string; span: number; accent?: Accent };
export type ExecutiveSheet = {
  kind: "weekly-rank" | "agency-mtd" | "team-payroll" | "commission-statement";
  /**
   * Above ONE_PAGE_ROW_LIMIT rows, render at a fixed readable size and continue onto page 2+
   * (header and column heads repeat) instead of shrinking to one page.
   */
  paginate?: boolean;
  title: string;
  subtitle: string;
  period: string;
  generatedLabel: string;
  agencyName: string;
  kpis: KpiCard[];
  groups: SheetGroup[];
  columns: SheetColumn[];
  rows: Record<string, string>[];
  total: Record<string, string>;
  emptyMessage: string;
  notes: string[];
  fileName: string;
};

// ---------------------------------------------------------------------------------------------
// Formatting. The built-in Helvetica only encodes Latin-1; one character outside it (Intl's
// U+202F before "PM", an en dash) makes jsPDF re-encode the whole string as unreadable UTF-16.
// ---------------------------------------------------------------------------------------------
export function pdfSafe(input: string): string {
  return String(input ?? "")
    .replace(/[\u2000-\u200B\u202F\u205F\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u2018\u2019\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201F]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/\u2022/g, "\u00B7")
    .replace(/[^\x00-\xFF]/g, "");
}

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
export const fmtInt = (v: number) => Math.round(num(v)).toLocaleString("en-US");
export const fmtUsd = (v: number) => `${num(v) < 0 ? "-" : ""}$${Math.abs(Math.round(num(v))).toLocaleString("en-US")}`;
export const fmtUsd2 = (v: number) =>
  `${num(v) < 0 ? "-" : ""}$${Math.abs(num(v)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Whole cents, so a footer sums exactly what its rows display. */
const cents = (v: number) => Math.round(num(v) * 100);
export const fmtUsdCompact = (v: number) => {
  const n = Math.abs(num(v));
  const sign = num(v) < 0 ? "-" : "";
  if (n >= 1_000_000) return `${sign}$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2).replace(/\.?0+$/, "")}M`;
  if (n >= 10_000) return `${sign}$${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return fmtUsd(num(v));
};
const ratio = (a: number, b: number) => (num(b) > 0 ? num(a) / num(b) : null);
export const fmtPct = (r: number | null, digits = 0) => (r === null ? "-" : `${(r * 100).toFixed(digits)}%`);
const fmtSigned = (pct: number) => `${pct >= 0 ? "+" : "-"}${Math.abs(pct).toFixed(0)}%`;
// Same convention as Weekly Rank's WoW pills: 0 -> n>0 reads +100%, 0 -> 0 has no comparison.
const wowLabel = (cur: number, prev: number) => (prev > 0 ? fmtSigned(((cur - prev) / prev) * 100) : cur > 0 ? "+100%" : null);
const joinParts = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" \u00B7 ");

const pad2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fileSlug = (s: string) =>
  String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "All-Locations";
const asDate = (d: Date | string) => (d instanceof Date ? d : new Date(d));
export const formatGeneratedAt = (d: Date) =>
  pdfSafe(`Generated ${d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}`);

export function formatWeekRange(start: Date, end: Date): string {
  const md = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return start.getFullYear() === end.getFullYear()
    ? `${md(start)} - ${md(end)}, ${end.getFullYear()}`
    : `${md(start)}, ${start.getFullYear()} - ${md(end)}, ${end.getFullYear()}`;
}

const zeroLines = (): LineCounts => ({ Auto: 0, Fire: 0, Life: 0, Commercial: 0, Health: 0 });
const addLines = (into: LineCounts, from?: Partial<LineCounts> | null) => {
  for (const k of LINE_KEYS) into[k] += num(from?.[k]);
  return into;
};
const lineCells = (lines: Partial<LineCounts> | null | undefined) =>
  Object.fromEntries(LINE_KEYS.map((k) => [`line${k}`, fmtInt(num(lines?.[k]))]));
const lineColumns = (width: number): SheetColumn[] =>
  LINE_KEYS.map((k) => ({ key: `line${k}`, label: LINE_LABELS[k], align: "right" as const, width, secondary: true }));

// ---------------------------------------------------------------------------------------------
// Auto-fit: font size / cell padding by ranked row count. renderExecutivePdf starts here and only
// steps further down if the measured table (long names, notes) still would not fit.
// ---------------------------------------------------------------------------------------------
export type FitTier = { fontSize: number; cellPadding: number };
const round2 = (n: number) => Math.round(n * 100) / 100;
export function fitTierFor(rowCount: number): FitTier {
  const n = Math.max(0, Math.floor(rowCount));
  if (n <= 10) return { fontSize: 9.5, cellPadding: 5.5 };
  if (n <= 16) {
    const t = (n - 10) / 6;
    return { fontSize: round2(9.5 - t * 1.0), cellPadding: round2(5.5 - t * 1.5) };
  }
  const t = Math.min(1, (n - 16) / 9);
  return { fontSize: round2(8.5 - t * 1.3), cellPadding: round2(4 - t * 1.5) };
}

// ---------------------------------------------------------------------------------------------
// Weekly Rank
// ---------------------------------------------------------------------------------------------
export type WeeklyProducerRow = {
  name: string;
  apps: number;
  pncPremium: number;
  lhPremium: number;
  lines?: Partial<LineCounts> | null;
  quotes: number;
  pivots: number;
  convos: number;
  touches: number;
};
export type WeeklyRankExportInput = {
  agencyName: string;
  location: string;
  weekStart: Date | string;
  weekEnd: Date | string;
  /** Human label for the order `producers` is already in, e.g. "Total Apps". */
  rankedBy: string;
  producers: WeeklyProducerRow[];
  /** Owner/admin rows - pass only when owner_visible_on_leaderboards (or an owner-level viewer) allows it. */
  owners?: WeeklyProducerRow[];
  prevTotals?: { apps: number; quotes: number; touches: number };
  teamTargets?: { apps: number; quotes: number; touches: number };
  pacingDay?: number;
  prodDays?: number;
  generatedAt?: Date;
};

export function buildWeeklyRankSheet(input: WeeklyRankExportInput): ExecutiveSheet {
  const start = asDate(input.weekStart);
  const end = asDate(input.weekEnd);
  const generatedAt = input.generatedAt ?? new Date();
  const agencyName = pdfSafe(input.agencyName || "Agency");
  const location = pdfSafe(input.location || "All Locations");

  const t = { apps: 0, pnc: 0, lh: 0, quotes: 0, pivots: 0, convos: 0, touches: 0, lines: zeroLines() };
  const rows = input.producers.map((p, i) => {
    const premium = num(p.pncPremium) + num(p.lhPremium);
    t.apps += num(p.apps); t.pnc += num(p.pncPremium); t.lh += num(p.lhPremium);
    t.quotes += num(p.quotes); t.pivots += num(p.pivots); t.convos += num(p.convos); t.touches += num(p.touches);
    addLines(t.lines, p.lines);
    return {
      rank: `#${i + 1}`,
      name: pdfSafe(p.name),
      apps: fmtInt(p.apps),
      premium: fmtUsd(premium),
      ...lineCells(p.lines),
      quotes: fmtInt(p.quotes),
      pivots: fmtInt(p.pivots),
      convos: fmtInt(p.convos),
      touches: fmtInt(p.touches),
    };
  });
  const premium = t.pnc + t.lh;
  const prev = input.prevTotals;
  const targets = input.teamTargets;

  const kpis: KpiCard[] = [
    {
      label: "Bound Apps", value: fmtInt(t.apps), accent: "teal",
      sub: joinParts(targets && targets.apps > 0 && `${fmtPct(ratio(t.apps, targets.apps))} of ${fmtInt(targets.apps)} goal`, prev && wowLabel(t.apps, prev.apps) && `WoW ${wowLabel(t.apps, prev.apps)}`) || "Bound + issued this week",
    },
    { label: "Bound Premium", value: fmtUsd(premium), accent: "teal", sub: `P&C ${fmtUsdCompact(t.pnc)} \u00B7 L&H ${fmtUsdCompact(t.lh)}` },
    {
      label: "Quotes", value: fmtInt(t.quotes), accent: "blue",
      sub: joinParts(t.quotes > 0 ? `Close rate ${fmtPct(ratio(t.apps, t.quotes))}` : "No quotes logged", prev && wowLabel(t.quotes, prev.quotes) && `WoW ${wowLabel(t.quotes, prev.quotes)}`),
    },
    { label: "Pivots", value: fmtInt(t.pivots), accent: "blue", sub: t.convos > 0 ? `${fmtPct(ratio(t.pivots, t.convos))} of conversations` : "No conversations logged" },
    { label: "Conversations", value: fmtInt(t.convos), accent: "blue", sub: t.convos > 0 ? `${fmtPct(ratio(t.quotes, t.convos))} convo-to-quote` : "Quoting conversations" },
    {
      label: "Total Touches", value: fmtInt(t.touches), accent: "blue",
      sub: joinParts(input.pacingDay && input.prodDays ? `Day ${input.pacingDay} of ${input.prodDays}` : null, targets && targets.touches > 0 && `${fmtPct(ratio(t.touches, targets.touches))} of goal`) || "Outbound + inbound",
    },
  ];

  const notes = [`Ranked by ${pdfSafe(input.rankedBy)}. Line columns count bound/issued apps; Total Premium is P&C + L&H.`];
  const owners = input.owners ?? [];
  if (owners.length) {
    notes.push(`Agency Owner (tracked separately, not ranked): ${owners.map((o) =>
      `${pdfSafe(o.name)} - ${fmtInt(o.apps)} apps, ${fmtUsd(num(o.pncPremium) + num(o.lhPremium))}, ${fmtInt(o.quotes)} quotes, ${fmtInt(o.pivots)} pivots, ${fmtInt(o.convos)} convos, ${fmtInt(o.touches)} touches`).join("; ")}`);
  }

  return {
    kind: "weekly-rank",
    title: "Weekly Rank & Activity Summary",
    subtitle: `${agencyName} \u00B7 ${location}`,
    period: pdfSafe(`Week of ${formatWeekRange(start, end)}`),
    generatedLabel: formatGeneratedAt(generatedAt),
    agencyName,
    kpis,
    groups: [
      { label: "", span: 2 },
      { label: "Sales", span: 2, accent: "teal" },
      { label: "Apps by Line", span: LINE_KEYS.length, accent: "teal" },
      { label: "Activity Funnel", span: 4, accent: "blue" },
    ],
    columns: [
      { key: "rank", label: "Rank", align: "center", width: 4.6 },
      { key: "name", label: "Producer", align: "left", width: 19 },
      { key: "apps", label: "Apps", align: "right", width: 6, strong: true },
      { key: "premium", label: "Total Premium", align: "right", width: 11, strong: true },
      ...lineColumns(5.4),
      { key: "quotes", label: "Quotes", align: "right", width: 6.4 },
      { key: "pivots", label: "Pivots", align: "right", width: 6.4 },
      { key: "convos", label: "Convos", align: "right", width: 6.4 },
      { key: "touches", label: "Touches", align: "right", width: 6.8 },
    ],
    rows,
    total: {
      rank: "", name: "TEAM TOTAL", apps: fmtInt(t.apps), premium: fmtUsd(premium), ...lineCells(t.lines),
      quotes: fmtInt(t.quotes), pivots: fmtInt(t.pivots), convos: fmtInt(t.convos), touches: fmtInt(t.touches),
    },
    emptyMessage: "No producers to rank for this week and location.",
    notes,
    fileName: `Weekly-Rank_${fileSlug(location)}_${ymd(start)}_to_${ymd(end)}.pdf`,
  };
}

// ---------------------------------------------------------------------------------------------
// Agency MTD
// ---------------------------------------------------------------------------------------------
export type MtdProducerRow = {
  name: string;
  apps: number;
  premium: number;
  lines?: Partial<LineCounts> | null;
  quotes: number;
  touches: number;
  /** monthly_target_bound; 0 = no goal set. */
  appsTarget: number;
};
export type AgencyMtdExportInput = {
  agencyName: string;
  location: string;
  /** YYYY-MM */
  month: string;
  isCurrentMonth: boolean;
  dateMode: "written" | "issued";
  /** Agency-wide headline numbers exactly as the Agency MTD cards show them. */
  totals: {
    premium: number;
    apps: number;
    quotes: number;
    touches: number;
    appsTarget: number;
    projectedPremium: number;
    projectedApps: number;
    projectedQuotes: number;
    projectedTouches: number;
    /** % change vs the prior month at the same point (null when there is no prior month to compare). */
    premiumPacePct: number | null;
    appsPacePct: number | null;
    quotesPacePct: number | null;
    touchesPacePct: number | null;
  };
  lines: Partial<LineCounts>;
  producers: MtdProducerRow[];
  owners?: MtdProducerRow[];
  generatedAt?: Date;
};

export function buildAgencyMtdSheet(input: AgencyMtdExportInput): ExecutiveSheet {
  const generatedAt = input.generatedAt ?? new Date();
  const agencyName = pdfSafe(input.agencyName || "Agency");
  const location = pdfSafe(input.location || "All Locations");
  const [y, m] = input.month.split("-").map(Number);
  const monthDate = new Date(y, (m || 1) - 1, 1);
  const monthLabel = monthDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const through = generatedAt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const basis = input.dateMode === "issued" ? "Issued Date" : "Written Date";
  const T = input.totals;

  const team = { apps: 0, premium: 0, quotes: 0, touches: 0, target: 0, lines: zeroLines() };
  for (const p of input.producers) {
    team.apps += num(p.apps); team.premium += num(p.premium); team.quotes += num(p.quotes);
    team.touches += num(p.touches); team.target += num(p.appsTarget); addLines(team.lines, p.lines);
  }
  const goalCell = (apps: number, target: number) => (target > 0 ? `${fmtInt(apps)}/${fmtInt(target)} (${fmtPct(ratio(apps, target))})` : "-");

  const rows = input.producers.map((p, i) => ({
    rank: `#${i + 1}`,
    name: pdfSafe(p.name),
    apps: fmtInt(p.apps),
    premium: fmtUsd(p.premium),
    ...lineCells(p.lines),
    share: fmtPct(ratio(p.premium, team.premium), 1),
    quotes: fmtInt(p.quotes),
    touches: fmtInt(p.touches),
    close: fmtPct(ratio(p.apps, p.quotes), 1),
    goal: goalCell(num(p.apps), num(p.appsTarget)),
  }));

  const pace = (pct: number | null) => (pct === null ? null : `${fmtSigned(pct)} vs prior mo`);
  const lineRank = LINE_KEYS.map((k) => ({ k, n: num(input.lines?.[k]) })).sort((a, b) => b.n - a.n);
  const top = lineRank[0];
  const kpis: KpiCard[] = [
    {
      label: `MTD Premium (${input.dateMode === "issued" ? "Issued" : "Written"})`, value: fmtUsd(T.premium), accent: "teal",
      sub: joinParts(input.isCurrentMonth ? `Run-rate ${fmtUsdCompact(T.projectedPremium)}` : "Month closed", pace(T.premiumPacePct)),
    },
    {
      label: "MTD Apps", value: fmtInt(T.apps), accent: "teal",
      sub: joinParts(T.appsTarget > 0 && `${fmtPct(ratio(T.apps, T.appsTarget))} of ${fmtInt(T.appsTarget)} goal`, input.isCurrentMonth && `proj. ${fmtInt(T.projectedApps)}`, !(T.appsTarget > 0) && pace(T.appsPacePct)) || "Bound + issued",
    },
    { label: "Quotes", value: fmtInt(T.quotes), accent: "blue", sub: joinParts(input.isCurrentMonth && `proj. ${fmtInt(T.projectedQuotes)}`, pace(T.quotesPacePct)) || "Logged quotes" },
    { label: "Touches", value: fmtInt(T.touches), accent: "blue", sub: joinParts(input.isCurrentMonth && `proj. ${fmtInt(T.projectedTouches)}`, pace(T.touchesPacePct)) || "Outbound touches" },
    { label: "Close Rate", value: fmtPct(ratio(T.apps, T.quotes), 1), accent: "blue", sub: "Bound apps / quotes, MTD" },
    {
      label: "Bound Lines", value: top && top.n > 0 ? `${LINE_LABELS[top.k]} ${fmtInt(top.n)}` : "0", accent: "teal",
      sub: lineRank.slice(top && top.n > 0 ? 1 : 0, top && top.n > 0 ? 4 : 3).map(({ k, n }) => `${LINE_LABELS[k]} ${fmtInt(n)}`).join(" \u00B7 "),
    },
  ];

  const notes = [`KPI cards are agency-wide MTD totals (${basis}); the table ranks producers by MTD premium. Quotes and touches come from logged activity.`];
  const owners = input.owners ?? [];
  if (owners.length) {
    notes.push(`Agency Owner (tracked separately, not ranked): ${owners.map((o) =>
      `${pdfSafe(o.name)} - ${fmtInt(o.apps)} apps, ${fmtUsd(o.premium)}, ${fmtInt(o.quotes)} quotes, ${fmtInt(o.touches)} touches, ${fmtPct(ratio(o.apps, o.quotes), 1)} close`).join("; ")}`);
  }

  return {
    kind: "agency-mtd",
    title: "Agency Month-to-Date (MTD) Summary",
    subtitle: `${agencyName} \u00B7 ${location} \u00B7 ${basis} basis`,
    period: pdfSafe(input.isCurrentMonth ? `${monthLabel} (MTD through ${through})` : monthLabel),
    generatedLabel: formatGeneratedAt(generatedAt),
    agencyName,
    kpis,
    groups: [
      { label: "", span: 2 },
      { label: "MTD Sales", span: 3, accent: "teal" },
      { label: "Apps by Line", span: LINE_KEYS.length, accent: "teal" },
      { label: "Activity & Goal", span: 4, accent: "blue" },
    ],
    columns: [
      { key: "rank", label: "Rank", align: "center", width: 4.6 },
      { key: "name", label: "Producer", align: "left", width: 17 },
      { key: "apps", label: "MTD Apps", align: "right", width: 6.6, strong: true },
      { key: "premium", label: "MTD Premium", align: "right", width: 10, strong: true },
      { key: "share", label: "% of Team", align: "right", width: 6.6 },
      ...lineColumns(5),
      { key: "quotes", label: "Quotes", align: "right", width: 6 },
      { key: "touches", label: "Touches", align: "right", width: 6.4 },
      { key: "close", label: "Close %", align: "right", width: 6.2 },
      { key: "goal", label: "Apps Goal", align: "right", width: 10.6 },
    ],
    rows,
    total: {
      rank: "", name: "TEAM TOTAL", apps: fmtInt(team.apps), premium: fmtUsd(team.premium),
      share: team.premium > 0 ? "100.0%" : "-", ...lineCells(team.lines), quotes: fmtInt(team.quotes), touches: fmtInt(team.touches),
      close: fmtPct(ratio(team.apps, team.quotes), 1), goal: goalCell(team.apps, team.target),
    },
    emptyMessage: "No producers on the Agency MTD leaderboard for this month and location.",
    notes,
    fileName: `Agency-MTD_${fileSlug(location)}_${input.month}.pdf`,
  };
}

// ---------------------------------------------------------------------------------------------
// Team Commissions: payroll + per-producer statement
// ---------------------------------------------------------------------------------------------
const monthLabelFor = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
};

export type PayrollRow = {
  name: string;
  issuedApps: number;
  issuedPremium: number;
  /** Auto + Fire + Commercial issued commission. */
  pncComm: number;
  /** Life + Health issued commission. */
  lifeComm: number;
  /** IPS & Securities payout (0 when the agency has no IPS licensing). */
  ipsComm: number;
  /** Spiffs, manual bonuses and earned flat plan bonuses. */
  adjustments: number;
  isLocked: boolean;
};
export type TeamPayrollExportInput = {
  agencyName: string;
  location: string;
  /** YYYY-MM */
  month: string;
  ipsEnabled: boolean;
  producers: PayrollRow[];
  /** Owner/admin production: listed under the table, never in TOTAL TEAM PAYROLL. */
  owners?: PayrollRow[];
  generatedAt?: Date;
};

/** Total Estimated Payout for one payroll row, in cents (issued commission + IPS + adjustments). */
export const payrollPayoutCents = (r: PayrollRow) => cents(r.pncComm) + cents(r.lifeComm) + cents(r.ipsComm) + cents(r.adjustments);

export function buildTeamPayrollSheet(input: TeamPayrollExportInput): ExecutiveSheet {
  const generatedAt = input.generatedAt ?? new Date();
  const agencyName = pdfSafe(input.agencyName || "Agency");
  const location = pdfSafe(input.location || "All Locations");
  const ips = input.ipsEnabled;

  const producers = [...input.producers].sort((a, b) => payrollPayoutCents(b) - payrollPayoutCents(a) || a.name.localeCompare(b.name));
  const sum = { apps: 0, premium: 0, pnc: 0, life: 0, ips: 0, adj: 0, payout: 0, unlocked: 0 };
  const rows = producers.map((p) => {
    const payout = payrollPayoutCents(p);
    sum.apps += num(p.issuedApps); sum.premium += cents(p.issuedPremium); sum.pnc += cents(p.pncComm); sum.life += cents(p.lifeComm);
    sum.ips += cents(p.ipsComm); sum.adj += cents(p.adjustments); sum.payout += payout;
    if (!p.isLocked) sum.unlocked++;
    return {
      name: pdfSafe(p.name),
      status: p.isLocked ? "Locked" : "Unlocked",
      apps: fmtInt(p.issuedApps),
      premium: fmtUsd2(cents(p.issuedPremium) / 100),
      pnc: fmtUsd2(cents(p.pncComm) / 100),
      life: fmtUsd2(cents(p.lifeComm) / 100),
      ...(ips ? { ips: fmtUsd2(cents(p.ipsComm) / 100) } : {}),
      adj: fmtUsd2(cents(p.adjustments) / 100),
      payout: fmtUsd2(payout / 100),
    };
  });

  const kpis: KpiCard[] = [
    { label: "Total Team Payroll (Est.)", value: fmtUsd2(sum.payout / 100), accent: "teal", sub: "Issued commission + adjustments" },
    { label: "Issued Premium", value: fmtUsd(sum.premium / 100), accent: "teal", sub: `${fmtInt(sum.apps)} issued apps` },
    { label: "P&C Commission", value: fmtUsd2(sum.pnc / 100), accent: "blue", sub: "Auto, Fire, Commercial" },
    { label: "Life & Health Commission", value: fmtUsd2(sum.life / 100), accent: "blue", sub: "Term, Whole, Health, Medicare" },
    ips
      ? { label: "IPS & Securities", value: fmtUsd2(sum.ips / 100), accent: "blue", sub: "Registered Reps' payouts" }
      : { label: "Adjustments / Bonuses", value: fmtUsd2(sum.adj / 100), accent: "blue", sub: "Spiffs and plan bonuses" },
    { label: "Producers Unlocked", value: `${fmtInt(sum.unlocked)} / ${fmtInt(producers.length)}`, accent: "teal", sub: "Met plan minimums this month" },
  ];

  const notes = ["Estimated payroll for policies ISSUED this month at each producer's current comp plan and tier; base salary and unissued pipeline are excluded."];
  const owners = input.owners ?? [];
  if (owners.length) {
    notes.push(`Owner production (tracked separately, not in TOTAL TEAM PAYROLL): ${owners.map((o) =>
      `${pdfSafe(o.name)} - ${fmtInt(o.issuedApps)} issued apps, ${fmtUsd(o.issuedPremium)} premium, ${fmtUsd2(payrollPayoutCents(o) / 100)} est.`).join("; ")}`);
  }

  const commSpan = ips ? 4 : 3;
  return {
    kind: "team-payroll",
    title: "Team Commissions - Payroll Summary",
    subtitle: `${agencyName} \u00B7 ${location}`,
    period: pdfSafe(monthLabelFor(input.month)),
    generatedLabel: formatGeneratedAt(generatedAt),
    agencyName,
    kpis,
    groups: [
      { label: "", span: 2 },
      { label: "Issued This Month", span: 2, accent: "teal" },
      { label: "Commission & Adjustments", span: commSpan, accent: "blue" },
      { label: "Payout", span: 1, accent: "teal" },
    ],
    columns: [
      { key: "name", label: "Producer", align: "left", width: 16 },
      { key: "status", label: "Status", align: "center", width: 6, secondary: true },
      { key: "apps", label: "Issued Apps", align: "right", width: 6 },
      { key: "premium", label: "Issued Premium", align: "right", width: 9 },
      { key: "pnc", label: "P&C Comm", align: "right", width: 8 },
      { key: "life", label: "Life/Health Comm", align: "right", width: 8 },
      ...(ips ? [{ key: "ips", label: "IPS/Securities Comm", align: "right" as const, width: 8 }] : []),
      { key: "adj", label: "Adjustments/Bonuses", align: "right", width: 8 },
      { key: "payout", label: "Total Est. Payout", align: "right", width: 10, strong: true },
    ],
    rows,
    total: {
      name: "TOTAL TEAM PAYROLL", status: "", apps: fmtInt(sum.apps), premium: fmtUsd2(sum.premium / 100),
      pnc: fmtUsd2(sum.pnc / 100), life: fmtUsd2(sum.life / 100), ...(ips ? { ips: fmtUsd2(sum.ips / 100) } : {}),
      adj: fmtUsd2(sum.adj / 100), payout: fmtUsd2(sum.payout / 100),
    },
    emptyMessage: "No producers in this location for this month.",
    notes,
    fileName: `Team-Commissions_${fileSlug(location)}_${input.month}.pdf`,
  };
}

export type StatementRow = {
  issuedAt: Date | string;
  policyId: string;
  productLine: string;
  status: string;
  premium: number;
  /** As shown on the Itemized Statement, e.g. "12.5%" or "$25/app". */
  rateLabel: string;
  payout: number;
};
export type CommissionStatementExportInput = {
  agencyName: string;
  producerName: string;
  location: string;
  /** YYYY-MM */
  month: string;
  planName: string | null;
  tierLabel: string;
  isLocked: boolean;
  rows: StatementRow[];
  bonusTotal: number;
  pipelineComm: number;
  generatedAt?: Date;
};

/** Rows that still fit one page; past this the statement continues onto page 2+. */
export const ONE_PAGE_ROW_LIMIT = 22;

/** Non-identifying policy reference: client identifiers stay click-to-reveal in the app. */
export const policyRef = (id: string) => `#${String(id || "").replace(/-/g, "").slice(-6).toUpperCase()}`;

export function buildCommissionStatementSheet(input: CommissionStatementExportInput): ExecutiveSheet {
  const generatedAt = input.generatedAt ?? new Date();
  const agencyName = pdfSafe(input.agencyName || "Agency");
  const location = pdfSafe(input.location || "All Locations");
  const producer = pdfSafe(input.producerName || "Producer");
  const tier = pdfSafe(input.planName ? `${input.planName} \u00B7 ${input.tierLabel}` : input.tierLabel);

  let premium = 0, payout = 0;
  const rows = input.rows.map((r) => {
    const c = input.isLocked ? 0 : cents(r.payout);
    premium += cents(r.premium);
    payout += c;
    return {
      date: asDate(r.issuedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      ref: policyRef(r.policyId),
      name: pdfSafe(r.productLine),
      status: pdfSafe(r.status).toUpperCase(),
      premium: fmtUsd2(cents(r.premium) / 100),
      rate: pdfSafe(r.rateLabel),
      payout: input.isLocked ? "Locked" : fmtUsd2(c / 100),
    };
  });

  const bonus = cents(input.bonusTotal);
  const kpis: KpiCard[] = [
    { label: "Total Estimated Payout", value: fmtUsd2(payout / 100), accent: "teal", sub: "Issued commission this month" },
    { label: "Issued Policies", value: fmtInt(rows.length), accent: "teal", sub: `${fmtUsd(premium / 100)} issued premium` },
    { label: "Spiffs / Bonuses", value: fmtUsd2(bonus / 100), accent: "blue", sub: "Claimed spiffs and plan bonuses" },
    { label: "Pipeline (Unissued)", value: fmtUsd2(input.pipelineComm), accent: "blue", sub: "Pays in the month it issues" },
    { label: "Commission Status", value: input.isLocked ? "Locked" : "Unlocked", accent: input.isLocked ? "blue" : "teal", sub: input.isLocked ? "Plan minimums not yet met" : "All plan minimums met" },
  ];

  return {
    kind: "commission-statement",
    paginate: true,
    title: `Commission Statement - ${producer}`,
    subtitle: `${agencyName} \u00B7 ${location} \u00B7 Active Tier: ${tier}`,
    period: pdfSafe(monthLabelFor(input.month)),
    generatedLabel: formatGeneratedAt(generatedAt),
    agencyName,
    kpis,
    groups: [
      { label: "Policy", span: 4, accent: "blue" },
      { label: "Commission", span: 3, accent: "teal" },
    ],
    columns: [
      { key: "date", label: "Issued", align: "left", width: 7 },
      { key: "ref", label: "Policy Ref", align: "left", width: 6, secondary: true },
      { key: "name", label: "Product Line", align: "left", width: 16 },
      { key: "status", label: "Status", align: "center", width: 5 },
      { key: "premium", label: "Premium", align: "right", width: 8 },
      { key: "rate", label: "Rate", align: "right", width: 5 },
      { key: "payout", label: "Est. Payout", align: "right", width: 8, strong: true },
    ],
    rows,
    total: {
      date: "", ref: "", name: "TOTAL ESTIMATED PAYOUT", status: `${fmtInt(rows.length)} ${rows.length === 1 ? "policy" : "policies"}`,
      premium: fmtUsd2(premium / 100), rate: "", payout: fmtUsd2(payout / 100),
    },
    emptyMessage: "No policies issued this month yet. Commission is paid in the month a policy is issued.",
    notes: [
      "Estimated based on the current schedule & tier upon policy issue. Spiffs/bonuses and unissued pipeline are shown above, not in the table total.",
      "Policy Ref is the last 6 characters of the policy id; client identifiers are never printed.",
    ],
    fileName: `Commission-Statement_${fileSlug(producer)}_${input.month}.pdf`,
  };
}

// ---------------------------------------------------------------------------------------------
// Rendering (lazy-loads jspdf + jspdf-autotable)
// ---------------------------------------------------------------------------------------------
export type RenderedPdf = {
  doc: JsPdfDoc;
  bytes: Uint8Array;
  pageCount: number;
  fit: FitTier & { tableHeight: number; available: number; tableBottom: number };
  fileName: string;
};

async function loadPdfLibraries() {
  const [jspdfModule, autoTableModule] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const jsPDF = jspdfModule.jsPDF ?? (jspdfModule as unknown as { default: { jsPDF: typeof jspdfModule.jsPDF } }).default.jsPDF;
  return { jsPDF, createTable: autoTableModule.__createTable, drawTable: autoTableModule.__drawTable };
}

const textWidth = (doc: JsPdfDoc, text: string, size: number) => (doc.getStringUnitWidth(text) * size) / doc.internal.scaleFactor;
function fitText(doc: JsPdfDoc, text: string, maxWidth: number, size: number, minSize: number): { text: string; size: number } {
  let s = size;
  while (s > minSize && textWidth(doc, text, s) > maxWidth) s = round2(s - 0.25);
  if (textWidth(doc, text, s) <= maxWidth) return { text, size: s };
  let t = text;
  while (t.length > 1 && textWidth(doc, `${t}...`, s) > maxWidth) t = t.slice(0, -1);
  return { text: `${t.trimEnd()}...`, size: s };
}

function drawHeader(doc: JsPdfDoc, sheet: ExecutiveSheet, continued = false) {
  const { margin, pageWidth } = PDF_LAYOUT;
  const right = pageWidth - margin;
  doc.setTextColor(PDF_PALETTE.ink);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  const periodWidth = textWidth(doc, sheet.period, 10);
  doc.text(sheet.period, right, margin + 13, { align: "right" });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(PDF_PALETTE.muted);
  doc.text(sheet.generatedLabel, right, margin + 27, { align: "right" });

  const leftWidth = CONTENT_WIDTH - Math.max(periodWidth, textWidth(doc, sheet.generatedLabel, 8)) - 24;
  doc.setFont("helvetica", "bold");
  const title = fitText(doc, continued ? `${sheet.title} (continued)` : sheet.title, leftWidth, 15, 11);
  doc.setFontSize(title.size);
  doc.setTextColor(PDF_PALETTE.ink);
  doc.text(title.text, margin, margin + 13);
  doc.setFont("helvetica", "normal");
  const sub = fitText(doc, sheet.subtitle, leftWidth, 9.5, 8);
  doc.setFontSize(sub.size);
  doc.setTextColor(PDF_PALETTE.ink2);
  doc.text(sub.text, margin, margin + 28);

  doc.setDrawColor(PDF_PALETTE.rule);
  doc.setLineWidth(0.75);
  doc.line(margin, HEADER_BOTTOM, right, HEADER_BOTTOM);
}

function drawKpis(doc: JsPdfDoc, kpis: KpiCard[]) {
  const gap = 8;
  const n = Math.max(1, kpis.length);
  const w = (CONTENT_WIDTH - gap * (n - 1)) / n;
  const h = PDF_LAYOUT.kpiHeight;
  kpis.forEach((k, i) => {
    const x = PDF_LAYOUT.margin + i * (w + gap);
    doc.setFillColor(PDF_PALETTE.surface);
    doc.setDrawColor(PDF_PALETTE.rule);
    doc.setLineWidth(0.6);
    doc.roundedRect(x, KPI_TOP, w, h, 5, 5, "FD");
    doc.setFillColor(k.accent === "teal" ? PDF_PALETTE.teal : PDF_PALETTE.blue);
    doc.roundedRect(x + 4, KPI_TOP + 9, 2.2, h - 18, 1.1, 1.1, "F");

    const inner = w - 18;
    doc.setFont("helvetica", "bold");
    const label = fitText(doc, pdfSafe(k.label).toUpperCase(), inner, 6.8, 5.8);
    doc.setFontSize(label.size);
    doc.setTextColor(PDF_PALETTE.ink2);
    doc.text(label.text, x + 11, KPI_TOP + 13);
    const value = fitText(doc, pdfSafe(k.value), inner, 15, 9);
    doc.setFontSize(value.size);
    doc.setTextColor(PDF_PALETTE.ink);
    doc.text(value.text, x + 11, KPI_TOP + 30.5);
    doc.setFont("helvetica", "normal");
    const sub = fitText(doc, pdfSafe(k.sub), inner, 7, 5.8);
    doc.setFontSize(sub.size);
    doc.setTextColor(PDF_PALETTE.ink2);
    doc.text(sub.text, x + 11, KPI_TOP + 42.5);
  });
}

function drawFooter(doc: JsPdfDoc, sheet: ExecutiveSheet, page: number, pages: number) {
  const { margin, pageWidth, pageHeight } = PDF_LAYOUT;
  const y = pageHeight - margin - PDF_LAYOUT.footerHeight + 3;
  doc.setDrawColor(PDF_PALETTE.rule);
  doc.setLineWidth(0.5);
  doc.line(margin, y, pageWidth - margin, y);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(PDF_PALETTE.muted);
  doc.text(`Centravity \u00B7 ${sheet.agencyName} \u00B7 Page ${page} of ${pages}`, pageWidth / 2, y + 9.5, { align: "center" });
}

const MIN_NAME_WIDTH = 84;
const horizontalPadding = (tier: FitTier) => Math.max(3, Math.min(6, tier.cellPadding + 0.5));
const headFontSize = (tier: FitTier) => round2(tier.fontSize - 1);

// Every non-name column is at least as wide as its widest header / value / TEAM TOTAL so figures are
// never ellipsized; spare width is shared by the configured weights, and only the Producer column
// may give up width (names ellipsize), never below its footer label (e.g. TOTAL TEAM PAYROLL).
// `overflow` > 0 means even that was not enough at this size.
function columnWidths(doc: JsPdfDoc, sheet: ExecutiveSheet, tier: FitTier): { widths: number[]; overflow: number } {
  const hPad = horizontalPadding(tier);
  const measure = (text: string, size: number, bold: boolean) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    return textWidth(doc, text, size);
  };
  const need = sheet.columns.map((c) => {
    const values = [
      measure(c.label, headFontSize(tier), true),
      measure(sheet.total[c.key] ?? "", tier.fontSize, true),
      ...sheet.rows.map((r) => measure(r[c.key] ?? "", tier.fontSize, Boolean(c.strong) || c.key === "name" || c.key === "rank") + (c.key === "rank" ? 9 : 0)),
    ];
    return Math.max(...values) + hPad * 2 + 1;
  });
  const nameIdx = sheet.columns.findIndex((c) => c.key === "name");
  const fixed = need.reduce((s, w, i) => (i === nameIdx ? s : s + w), 0);
  const nameNeed = nameIdx >= 0 ? need[nameIdx] : 0;
  let spare = CONTENT_WIDTH - fixed - nameNeed;
  if (spare >= 0) {
    const totalWeight = sheet.columns.reduce((s, c) => s + c.width, 0);
    return { widths: need.map((w, i) => w + (spare * sheet.columns[i].width) / totalWeight), overflow: 0 };
  }
  const totalLabelNeed = measure(sheet.total.name ?? "", tier.fontSize, true) + hPad * 2 + 1;
  const nameWidth = Math.max(MIN_NAME_WIDTH, totalLabelNeed, CONTENT_WIDTH - fixed);
  spare = CONTENT_WIDTH - fixed - nameWidth;
  return { widths: need.map((w, i) => (i === nameIdx ? nameWidth : w)), overflow: Math.max(0, -spare) };
}

function tableOptions(doc: JsPdfDoc, sheet: ExecutiveSheet, tier: FitTier, bottomReserve: number, onNewPage: (data: HookData) => void): UserOptions {
  const hPad = horizontalPadding(tier);
  const { widths } = columnWidths(doc, sheet, tier);
  const columnStyles: UserOptions["columnStyles"] = {};
  sheet.columns.forEach((c, i) => {
    columnStyles[i] = { cellWidth: widths[i], halign: c.align };
  });
  const hasRows = sheet.rows.length > 0;
  const keyAt = (i: number) => sheet.columns[i]?.key;

  return {
    theme: "plain",
    startY: TABLE_TOP,
    margin: { top: PDF_LAYOUT.margin + PDF_LAYOUT.headerHeight + 12, left: PDF_LAYOUT.margin, right: PDF_LAYOUT.margin, bottom: PDF_LAYOUT.pageHeight - TABLE_BOTTOM + bottomReserve },
    tableWidth: CONTENT_WIDTH,
    showHead: "everyPage",
    showFoot: "lastPage",
    rowPageBreak: "avoid",
    styles: {
      font: "helvetica",
      fontSize: tier.fontSize,
      cellPadding: { top: tier.cellPadding, bottom: tier.cellPadding, left: hPad, right: hPad },
      textColor: PDF_PALETTE.ink,
      fillColor: PDF_PALETTE.paper,
      lineColor: PDF_PALETTE.rule,
      lineWidth: 0,
      overflow: "ellipsize",
      valign: "middle",
    },
    headStyles: { fillColor: PDF_PALETTE.headFill, textColor: PDF_PALETTE.ink, fontStyle: "bold", fontSize: headFontSize(tier) },
    footStyles: { fillColor: PDF_PALETTE.headFill, textColor: PDF_PALETTE.ink, fontStyle: "bold", lineWidth: { top: 0.9 }, lineColor: PDF_PALETTE.ink },
    alternateRowStyles: { fillColor: PDF_PALETTE.zebra },
    columnStyles,
    head: [
      sheet.groups.map((g) => ({ content: g.label, colSpan: g.span, styles: { halign: "center", fillColor: PDF_PALETTE.surface, textColor: PDF_PALETTE.ink2, fontSize: round2(Math.max(MIN_FONT - 0.5, tier.fontSize - 2)), cellPadding: { top: 3, bottom: 3, left: hPad, right: hPad } } })),
      sheet.columns.map((c) => ({ content: c.label, styles: { halign: c.align } })),
    ],
    body: hasRows
      ? sheet.rows.map((r) => sheet.columns.map((c) => r[c.key] ?? ""))
      : [[{ content: sheet.emptyMessage, colSpan: sheet.columns.length, styles: { halign: "center", textColor: PDF_PALETTE.ink2, fontStyle: "italic" } }]],
    foot: [sheet.columns.map((c) => ({ content: sheet.total[c.key] ?? "", styles: { halign: c.align } }))],
    didParseCell: (data: CellHookData) => {
      const col = sheet.columns[data.column.index];
      if (!col) return;
      if (data.section === "body" && hasRows) {
        if (col.strong || col.key === "name") data.cell.styles.fontStyle = "bold";
        if (col.secondary) data.cell.styles.textColor = PDF_PALETTE.ink2;
        if (col.key === "rank" && data.row.index < 3) data.cell.text = [];
      }
      if (data.section === "head" && data.row.index === 1 && col.secondary) data.cell.styles.textColor = PDF_PALETTE.ink2;    },
    didDrawCell: (data: CellHookData) => {
      const doc = data.doc as JsPdfDoc;
      const { cell } = data;
      if (data.section === "head" && data.row.index === 0) {
        const group = sheet.groups.find((_, gi) => sheet.groups.slice(0, gi).reduce((s, g) => s + g.span, 0) === data.column.index);
        if (group?.accent) {
          doc.setDrawColor(group.accent === "teal" ? PDF_PALETTE.teal : PDF_PALETTE.blue);
          doc.setLineWidth(1.4);
          doc.line(cell.x + 3, cell.y + cell.height - 0.7, cell.x + cell.width - 3, cell.y + cell.height - 0.7);
        }
      }
      if (data.section === "head" && data.row.index === 1) {
        doc.setDrawColor(PDF_PALETTE.rule);
        doc.setLineWidth(0.75);
        doc.line(cell.x, cell.y + cell.height, cell.x + cell.width, cell.y + cell.height);
      }
      if (data.section === "body" && hasRows && keyAt(data.column.index) === "rank" && data.row.index < 3) {
        const label = sheet.rows[data.row.index]?.rank ?? "";
        const size = cell.styles.fontSize;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(size);
        const w = textWidth(doc, label, size) + 9;
        const h = Math.min(cell.height - 2, size + 4);
        const cx = cell.x + cell.width / 2;
        const cy = cell.y + cell.height / 2;
        doc.setFillColor(PDF_PALETTE.badgeFill);
        doc.setDrawColor(PDF_PALETTE.teal);
        doc.setLineWidth(0.8);
        doc.roundedRect(cx - w / 2, cy - h / 2, w, h, h / 2, h / 2, "FD");
        doc.setTextColor(PDF_PALETTE.ink);
        doc.text(label, cx, cy, { align: "center", baseline: "middle" });
      }
    },
    willDrawPage: onNewPage,
  };
}

const tableHeight = (table: Table) => [...table.head, ...table.body, ...table.foot].reduce((s, r) => s + r.height, 0);
const PAGINATED_TIER: FitTier = { fontSize: 8.5, cellPadding: 4 };

export async function renderExecutivePdf(sheet: ExecutiveSheet): Promise<RenderedPdf> {
  const { jsPDF, createTable, drawTable } = await loadPdfLibraries();
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "letter" });
  doc.setProperties({ title: sheet.title, subject: `${sheet.subtitle} \u00B7 ${sheet.period}`, author: "Centravity", creator: "Centravity" });

  const notesHeight = sheet.notes.length ? sheet.notes.length * NOTE_LINE + 4 : 0;
  const available = TABLE_BOTTOM - TABLE_TOP - notesHeight;
  const onNewPage = (data: HookData) => {
    if (data.pageNumber > 1) drawHeader(data.doc as JsPdfDoc, sheet, true);
  };

  const paginated = Boolean(sheet.paginate) && sheet.rows.length > ONE_PAGE_ROW_LIMIT;
  let tier = paginated ? PAGINATED_TIER : fitTierFor(sheet.rows.length);
  const tooBig = (t: Table, ft: FitTier) => tableHeight(t) > available || columnWidths(doc, sheet, ft).overflow > 0;
  let table = createTable(doc, tableOptions(doc, sheet, tier, notesHeight, onNewPage));
  while (!paginated && tooBig(table, tier) && (tier.fontSize > MIN_FONT || tier.cellPadding > MIN_PADDING)) {
    tier = { fontSize: round2(Math.max(MIN_FONT, tier.fontSize - 0.25)), cellPadding: round2(Math.max(MIN_PADDING, tier.cellPadding - 0.25)) };
    table = createTable(doc, tableOptions(doc, sheet, tier, notesHeight, onNewPage));
  }
  const measured = tableHeight(table);

  drawHeader(doc, sheet);
  drawKpis(doc, sheet.kpis);
  drawTable(doc, table);

  const finalY = table.finalY ?? TABLE_TOP + measured;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(NOTE_FONT);
  doc.setTextColor(PDF_PALETTE.ink2);
  sheet.notes.forEach((note, i) => {
    const line = fitText(doc, note, CONTENT_WIDTH, NOTE_FONT, 6);
    doc.setFontSize(line.size);
    doc.text(line.text, PDF_LAYOUT.margin, finalY + 10 + i * NOTE_LINE);
  });

  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    drawFooter(doc, sheet, p, pageCount);
  }

  return {
    doc,
    bytes: new Uint8Array(doc.output("arraybuffer")),
    pageCount,
    fit: { ...tier, tableHeight: round2(measured), available: round2(available), tableBottom: round2(finalY) },
    fileName: sheet.fileName,
  };
}

export async function downloadWeeklyRankPdf(input: WeeklyRankExportInput) {
  const rendered = await renderExecutivePdf(buildWeeklyRankSheet(input));
  rendered.doc.save(rendered.fileName);
  return rendered;
}

export async function downloadAgencyMtdPdf(input: AgencyMtdExportInput) {
  const rendered = await renderExecutivePdf(buildAgencyMtdSheet(input));
  rendered.doc.save(rendered.fileName);
  return rendered;
}

export async function downloadTeamPayrollPdf(input: TeamPayrollExportInput) {
  const rendered = await renderExecutivePdf(buildTeamPayrollSheet(input));
  rendered.doc.save(rendered.fileName);
  return rendered;
}

export async function downloadCommissionStatementPdf(input: CommissionStatementExportInput) {
  const rendered = await renderExecutivePdf(buildCommissionStatementSheet(input));
  rendered.doc.save(rendered.fileName);
  return rendered;
}
