"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { supabase } from "../../utils/supabase";
import { isPublicDemoUser, signOutOptions, DEMO_READ_ONLY_CODE } from "../../utils/publicDemoMode";
import { isReviewAsk } from "../../utils/reviewAsks";
import { buildPolicyStatusUpdate, policyStatusToastLabel, type PolicyStatusOptions } from "../../utils/policyStatus";
import { resolveParentLine, isVariableUniversalLife } from "../../utils/productLines";
import { resolveIpsLicensing, type IpsAgencySettings } from "../../utils/ipsCommissionMath";
import { activeTierLabel, calculateCommission, filterCommissionFeed, makeParentLineResolver, resolveAccelerators, resolveRates, emptyCommissionLineTotals } from "../../utils/commissionMath";
import { customTargetProgressFrom, enrichCustomTargets, type CustomTargetRow } from "../../utils/customTargets";
import { isOwnerLevelRole, isManagerLevelRole, canAccessIps } from "../../utils/roles";
import { parseImportedDate, resolveDateRange, type DateRangeKey } from "../../utils/dateRanges";
import { generateCoachingInsight as generateCoachingInsightAction } from "../actions/coaching";
import type { CoachingInsightPayload } from "../actions/coaching.types";
import QuickActionsBar from "../../components/dashboard/QuickActionsBar";
import type { LoggingType } from "../../components/dashboard/LogActivityModal";
import { loadBindCommissionEstimate, type BindEstimateResult } from "../../utils/bindCommissionEstimate";
import { contactPayload, isMissingContactMethodColumn, writeWithContactFallback, type ContactMethod } from "../../utils/contactMethod";
import { isLoggerMessage, isLoggerDataChangedMessage } from "../../utils/loggerBridge";
import { canLogForOthers, canManageAgencyRows, memberName, peerRecipients } from "../../utils/peerLogging";
import { applyPolicyChange, createBindTracker, forgetPolicies, seedBoundPolicies, type PolicyChangeEvent } from "../../utils/bindCelebration";
import { isDemoAgency, refreshDemoAgency } from "../../utils/demoAgency";
import { hashIdentifiersFull } from "../../utils/crypto";
import { encryptIdentifiersForAgency } from "../../utils/e2ee";
import { 
  Target, 
  FileText, ShieldCheck, CheckCircle2, 
  AlertCircle, Users, Copy, TrendingUp, TrendingDown, 
  X, ChevronDown, ChevronUp, Calculator,
  ClipboardList, ArrowRightCircle, CalendarDays, Trophy,
  Plane, Luggage, RefreshCw, Sparkles, Trash2, Filter,
  DownloadCloud
} from "lucide-react";

import DashboardTab from '../../components/DashboardTab';
import GameplanTab from '../../components/gameplan/GameplanTab';
import { compPlanFetchScope } from '../../utils/gameplanMath';
import {
  AgentDashboardTab, MyPerformanceTab, CommissionTab, IpsProductionTab, WeeklyRankTab, AgencyOverviewTab, LifeTab, LedgerTab,
  ReportsTab, CoachingTab, SettingsTab, FeedbackTab, TrainingTab, MyProfileTab,
  LogActivityModal, BindCommissionPopup, PivotModal, AskForReviewModal, ScheduledIpsApptModal, warmDashboardChunks,
} from '../../components/dashboard/lazyDashboard';
import { useDashboardTab } from '../../components/dashboard/DashboardShellContext';
import { memberYtdBaseline, sumYtdBaselines } from '../../utils/ytdBaseline';
import {
  ACTIVITY_STAT_KEYS, AGENCY_ACTIVITY_STAT_KEYS, DASHBOARD_ACTIVITY_COLUMNS, DASHBOARD_ISSUED_POLICY_COLUMNS,
  DASHBOARD_LOAD_REUSE_MS, DASHBOARD_POLICY_COLUMNS, LEDGER_ACTIVITY_COLUMNS, LEDGER_POLICY_COLUMNS, PIPELINE_POLICY_COLUMNS, loadWithRetry, localMonthKey, mapWithConcurrency, mergePartialLoad, type DashboardLoadResults,
} from '../../utils/dashboardLoad';
import { agencyFeedScope, loadAgencyFeed, type AgencyFeedScope } from '../../utils/agencyFeed';

// Controls on an always-dark surface (exact light-mode class tokens, so `dark:bg-slate-900` never
// matches) keep their own light text instead of the legacy forced #111827.
const ALWAYS_DARK = [800, 900, '900/50', 950].map((v) => `:not([class~="bg-slate-${v}"])`).join('');

const GlobalStyles = () => (
  <style dangerouslySetInnerHTML={{__html: `
    body { -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; text-rendering: optimizeLegibility; }
    input, select, textarea { font-weight: 600 !important; }
    html:not(.dark) input:not(.text-white):not(.bg-gray-800)${ALWAYS_DARK}, html:not(.dark) select:not(.text-white):not(.bg-gray-800)${ALWAYS_DARK}, html:not(.dark) textarea:not(.text-white):not(.bg-gray-800)${ALWAYS_DARK} { color: #111827 !important; }
    /* theme-audit: both-themes */ input.bg-gray-800, select.bg-gray-800, textarea.bg-gray-800, .text-white { color: #ffffff !important; }
    html:not(.dark) input:not(.text-white):not(.bg-gray-800)${ALWAYS_DARK}::placeholder, html:not(.dark) textarea:not(.text-white):not(.bg-gray-800)${ALWAYS_DARK}::placeholder { color: #6b7280 !important; opacity: 1 !important; font-weight: 500 !important; }
    /* theme-audit: both-themes */ input.text-white::placeholder, input.bg-gray-800::placeholder, textarea.text-white::placeholder, textarea.bg-gray-800::placeholder { color: #9ca3af !important; opacity: 1 !important; font-weight: 500 !important; }
    html:not(.dark) input:not(.bg-gray-800):not(:focus), html:not(.dark) select:not(.bg-gray-800):not(:focus), html:not(.dark) textarea:not(.bg-gray-800):not(:focus) { border-color: #9ca3af !important; }
    .hide-scroll::-webkit-scrollbar { width: 0px; background: transparent; }
  `}} />
);

type Profile = { id: string; agency_id: string; office_id: string; comp_plan_id: string | null; is_floater: boolean; first_name: string; last_name: string; avatar_url?: string | null; role: string; daily_target_touchpoints: number; daily_target_quotes: number; daily_target_bound: number; weekly_target_touchpoints: number; weekly_target_quotes: number; weekly_target_bound: number; monthly_target_bound: number; monthly_target_premium: number; annual_target_life_apps: number; annual_target_life_premium: number; monthly_base_salary: number; on_vacation?: boolean; streak_touches?: number; streak_quotes?: number; streak_apps?: number; grace_touches?: boolean; grace_quotes?: boolean; grace_apps?: boolean; is_archived?: boolean; close_rate?: number | null; hide_setup_widget?: boolean; is_manual_goals?: boolean; };
type Agency = IpsAgencySettings & { id: string; name: string; timezone?: string; production_days_per_week: number; annual_target_premium: number; annual_target_life_apps: number; ytd_lapse_cancel_rate: number; annual_target_auto_apps: number; annual_target_fire_apps: number; annual_target_commercial_apps: number; annual_target_health_apps: number; ytd_lapse_cancel_auto: number; ytd_lapse_cancel_fire: number; ytd_lapse_cancel_commercial: number; ytd_lapse_cancel_health: number; roam_lvl1_apps: number; roam_lvl1_life_cred: number; roam_lvl1_total_cred: number; roam_lvl2_apps: number; roam_lvl2_life_cred: number; roam_lvl2_total_cred: number; roam_lvl3_apps: number; roam_lvl3_life_cred: number; roam_lvl3_total_cred: number; roam_exotic_apps: number; roam_exotic_life_cred: number; roam_exotic_total_cred: number; roam_exotic_plus_apps: number; roam_exotic_plus_life_cred: number; roam_exotic_plus_total_cred: number; base_comm_auto: number; base_comm_fire: number; base_comm_life: number; base_comm_health: number; current_vc_rate: number; vc_min_auto_gain: number; vc_max_auto_gain: number; vc_min_fire_gain: number; vc_max_fire_gain: number; vc_min_fs_comm: number; vc_max_fs_comm: number; book_size_auto: number; book_size_fire: number; book_size_commercial: number; book_size_life: number; book_size_health: number; prior_pif_auto: number; prior_pif_fire: number; team_bonus_active: boolean; team_bonus_target: number; team_bonus_metric: string; team_bonus_reward: string; prev_month_lapse_auto: number; prev_month_lapse_fire: number; scoreboard_name: string; custom_product_lines?: { name: string, parent: string }[]; custom_roles?: { id: string, name: string, isSystem: boolean, permissions: Record<string, boolean> }[]; streak_touches?: number; streak_quotes?: number; streak_apps?: number; grace_touches?: boolean; grace_quotes?: boolean; grace_apps?: boolean; stealth_mode_active?: boolean; pipeline_auto_archive_days?: number; daily_report_time?: string; celebration_threshold?: number; default_leaderboard_metric?: string; commission_rates?: import("../../utils/commissionRates").CommissionRates; global_close_rate?: number; stripe_customer_id?: string | null; stripe_subscription_id?: string | null; subscription_status?: string | null; plan_id?: string | null; is_beta_user?: boolean; beta_expires_at?: string | null; target_vc_active?: boolean; target_roam_active?: boolean; owner_visible_on_leaderboards?: boolean; allow_peer_activity_logging?: boolean;};
// `client_identifier_hash` is a one-way SHA-256 blind index (see utils/crypto.ts)
// - there is no plaintext name on this object, by design. Any "readable label"
// shown for a policy row comes only from utils/identifierCache.ts's local,
// browser-only cache (see components consuming this type), never from here.
type Policy = { id: string; user_id: string; client_identifier_hash?: string | null; product_line: string; premium_amount: number; payment_cycle: string; status: 'quoted' | 'bound' | 'issued' | 'positive' | 'negative' | 'not_taken' | 'not_sold'; notes?: string | null; logged_at: string; written_at?: string | null; bound_at?: string | null; issued_at?: string | null; effective_date?: string | null; profiles?: { first_name: string; last_name: string }; };
type CompPlan = { id: string; agency_id: string; name: string; rules: any; created_at: string; };

// Minimum gap between Realtime-triggered Scoreboard refetches in one tab, so a busy agency's
// writes don't multiply into a full YTD reload per event on every open dashboard.
const REALTIME_REFRESH_SPACING_MS = 30_000;

// Tabs rendered from fetchAgencyOverview's agency-wide feed.
const AGENCY_FEED_TABS = new Set(['agency', 'weekly', 'life']);
// Tabs that render the Owner's row (subject to agencies.owner_visible_on_leaderboards).
const OWNER_ROW_TABS = new Set(['agency', 'weekly', 'dashboard', 'performance']);
const OWNER_FLAG_REREAD_MS = 60_000;

const DEFAULT_PRODUCT_LINES = [
  {name: 'Auto', parent: 'Auto'}, {name: 'Fire', parent: 'Fire'}, 
  {name: 'Commercial', parent: 'Commercial'}, {name: 'Life', parent: 'Life'}, 
  {name: 'Health', parent: 'Health'}, {name: 'Medicare Supplemental', parent: 'Health'}
];

// Hoisted to module scope: pure constants with no dependency on props/state, shared by every
// dynamic-average / dual-engine What-If calculation (agency-wide and per-producer alike).
const PARENT_CATEGORIES = ['Auto', 'Fire', 'Commercial', 'Life', 'Health'] as const;
type LineAgg = Record<typeof PARENT_CATEGORIES[number], { premium: number; apps: number }>;
const makeLineAgg = (): LineAgg => ({ Auto: { premium: 0, apps: 0 }, Fire: { premium: 0, apps: 0 }, Commercial: { premium: 0, apps: 0 }, Life: { premium: 0, apps: 0 }, Health: { premium: 0, apps: 0 } });


export default function Home() {
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [agencySettings, setAgencySettings] = useState<Agency | null>(null);
  const [loading, setLoading] = useState(true);
  
  // Owned by app/dashboard/layout.tsx now (the persistent sidebar that reads/
  // sets this lives there) — see components/dashboard/DashboardShellContext.tsx
  // for why this moved out of a local useState. This page only ever reads
  // it now; every setActiveTab() call moved to DashboardSidebar.
  const { activeTab, setActiveTab, refreshShellUser } = useDashboardTab();
  
  const [offices, setOffices] = useState<any[]>([]);
  const [compPlans, setCompPlans] = useState<CompPlan[]>([]);
  // RACE-CONDITION GUARD: `compPlans.length === 0` can't distinguish "still fetching" from "this
  // agency genuinely has zero comp plans configured" - both look identical to every commissionPerApp
  // consumer below. This flips true once the scoped comp_plans read has settled at least once, so the What-If
  // engines (personalWhatIf, agencyOverviewData) can defer their math until it's safe to tell a real
  // "no plan assigned" apart from "haven't loaded yet".
  const [compPlansLoaded, setCompPlansLoaded] = useState(false);
  const [compPlansReload, setCompPlansReload] = useState(0);
  const [agencySettingsFailed, setAgencySettingsFailed] = useState(false);
  const [agencyOverviewLoaded, setAgencyOverviewLoaded] = useState(false);
  const [manualBonuses, setManualBonuses] = useState<any[]>([]); 
  
  const [globalOfficeFilter, setGlobalOfficeFilter] = useState('all');
  const [selectedOffice, setSelectedOffice] = useState('all');
  const [selectedProducer, setSelectedProducer] = useState('all');
  // Peer activity logging: who the Scoreboard's one-tap loggers and the Log / Pivot modals credit by
  // default ('' = yourself). Only offered when canLogForOthers() - see utils/peerLogging.ts.
  const [logForUserId, setLogForUserId] = useState('');
  // Backdating support for the Log Quote/Bound modal - defaults to "today" so normal same-day
  // logging behaves exactly as before, but lets a rep correct the date if they forgot to log
  // yesterday's activity. Capped at "today" (see the modal's max attribute) since the
  // protect_ledger_integrity() DB trigger still rejects future-dated activity rows.
  // NOTE: deliberately NOT `new Date().toISOString().slice(0, 10)` - toISOString()
  // converts to UTC first, so for any US timezone (all behind UTC) during local
  // evening/night hours (any time after UTC has already rolled to the next
  // calendar day - as early as 4-5pm Pacific) this would return TOMORROW's date
  // instead of today's. Combined with LogActivityModal's effectiveNow (which
  // re-applies the LOCAL time-of-day on top of whichever Y/M/D this returns),
  // that silently produced a genuinely future timestamp - enough to trip
  // protect_ledger_integrity()'s "No Future Dates" trigger and have the entire
  // insert rejected, with zero rows ever reaching activities/policies. Reading
  // the date fields straight off the local Date object avoids the UTC detour
  // entirely and always reflects the browser's actual local calendar day.
  const todayDateStr = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  // "Log Past Data" flow: picks a backdated date, then hands off to the full Quote/Bound
  // form (openLogModal) pre-dated to that day - see startBackdatedEntry below.
  const [isBackdateModalOpen, setIsBackdateModalOpen] = useState(false);
  const [backdateDate, setBackdateDate] = useState(todayDateStr());

  const [selectedWeekStart, setSelectedWeekStart] = useState<string>(() => {
    const today = new Date();
    const dayOfWeek = today.getDay();
    const distanceToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const startOfWeek = new Date(today);
    startOfWeek.setDate(today.getDate() - distanceToMonday);
    startOfWeek.setHours(0, 0, 0, 0);
    return startOfWeek.toISOString();
  });

  const [overviewMonth, setOverviewMonth] = useState(() => localMonthKey(new Date()));
  const [commissionMonth, setCommissionMonth] = useState(() => localMonthKey(new Date()));
  // Drives whether Agency MTD calculations bucket a policy by when it was written vs. when it was issued
  const [dateFilterMode, setDateFilterMode] = useState<'written' | 'issued'>('issued');
  
  const [toastMessage, setToastMessage] = useState<{msg: string, type: 'success'|'error'} | null>(null);
  const [bindCelebration, setBindCelebration] = useState<{name: string, line: string, premium: number} | null>(null);

  const [aiInsights, setAiInsights] = useState<Record<string, string>>({});
  const [isGeneratingAi, setIsGeneratingAi] = useState<Record<string, boolean>>({});

  const [authMode, setAuthMode] = useState<'login' | 'register_owner' | 'register_producer' | 'forgot_password' | 'reset_password'>('login');
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [authError, setAuthError] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [stats, setStats] = useState({ 
    todayTouches: 0, todayQuotes: 0, todayBound: 0, todayPremium: 0, todayPotentialPremium: 0,
    weekTouches: 0, weekQuotes: 0, weekBound: 0, weekPremium: 0, weekPotentialPremium: 0,
    monthTouches: 0, monthQuotes: 0, monthBound: 0, monthPremium: 0, monthPotentialPremium: 0,
    qtdTouches: 0, qtdQuotes: 0, qtdBound: 0, 
    ytdTouches: 0, ytdQuotes: 0, ytdBound: 0, 
    monthAutoPrem: 0, monthFirePrem: 0, monthCommPrem: 0, monthLifePrem: 0, monthHealthPrem: 0,
    monthLifeHealthApps: 0, monthTotalApps: 0,
    ytdAutoApps: 0, ytdFireApps: 0, ytdCommApps: 0, ytdHealthApps: 0, ytdLifeApps: 0, ytdLifePremium: 0,
    weekPosRes: 0, weekNegRes: 0,
    todayCrossSell: 0, weekCrossSell: 0, monthCrossSell: 0,
    // Inbound calls are tracked separately from Outbound touches (see logInboundCall) so the
    // Scoreboard can show them as two distinct halves of the "Calls" tile.
    todayInbound: 0, weekInbound: 0, monthInbound: 0,
    // Texts are a SUBSET of Touches (activities.communication_method = 'text' on activity_type =
    // 'touchpoint' rows), never added on top. Calls are derived as Touches - Texts so legacy rows
    // (communication_method NULL) fall into Calls and Calls + Texts always equals Total Touches.
    todayTexts: 0, weekTexts: 0, monthTexts: 0,
    // Contacts (activity_type = 'contact'): a real two-way conversation / answered call / replied
    // text. A SEPARATE funnel stage between Touches and Quotes - never added into Touches.
    todayContacts: 0, weekContacts: 0, monthContacts: 0, qtdContacts: 0, ytdContacts: 0,
    // Team's daily/MTD Pivot & Ask-for-Review progress - see the Scoreboard tile just below the
    // Daily/MTD Conversion tiles in DashboardTab.tsx, and PivotModal/AskForReviewModal.
    todayPivots: 0, monthPivots: 0, todayReviews: 0, monthReviews: 0,
    monthIssuedPremLOB: { Auto: 0, Fire: 0, Commercial: 0, Life: 0, Health: 0 },
    monthPipelinePremLOB: { Auto: 0, Fire: 0, Commercial: 0, Life: 0, Health: 0 }
  });

  const [agencyStats, setAgencyStats] = useState({ monthQuotes: 0, monthTotalApps: 0, monthPotentialPremium: 0 });
  
  const [chartData, setChartData] = useState<any[]>([]);
  const [pipeline, setPipeline] = useState<Policy[]>([]);
  const [team, setTeam] = useState<Profile[]>([]);
  // Last-known-good snapshot of `team` exactly as it came back from the DB (set every time
  // fetchTeam resolves) - NOT re-rendered off of, purely a diffing baseline. handleSaveTeamTargets
  // compares each member's current in-memory `team` fields against this baseline before deciding
  // whether to fire a per-member profiles update, so a global agency-level save (e.g. toggling a
  // Corporate Targets switch) can never blindly re-write - and potentially clobber with a stale
  // browser snapshot - a team member's goals/salary that were never actually touched this session.
  const teamBaselineRef = useRef<Profile[]>([]);
  // Monotonic id for fetchDashboardData runs. The effect re-fires on every month/producer/office
  // change, so an older, slower request can resolve AFTER a newer one; without this guard it would
  // overwrite commissionPolicies with the wrong month's rows.
  const dashboardFetchSeqRef = useRef(0);
  const dashboardLoadCacheRef = useRef<{ key: string; at: number; promise: Promise<DashboardLoadResults> } | null>(null);
  // supabase-js re-emits SIGNED_IN on every hidden -> visible tab switch (and alongside getSession() on
  // mount), so without this each focus re-ran the whole manager boot, YTD scans included.
  const profileBootRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);
  const pipelineLoadRef = useRef<{ key: string; at: number } | null>(null);
  const pipelineFetchSeqRef = useRef(0);
  const [archivedTeam, setArchivedTeam] = useState<Profile[]>([]);
  const [teamInvites, setTeamInvites] = useState<any[]>([]);
  // monthPolicies = PRODUCTION feed for the viewed month (dated by bound_at - when the work happened).
  // commissionPolicies = COMMISSION feed (status 'issued' AND issued_at in the viewed month, plus
  // every still-'bound' policy for Pending Commission - see isCommissionPending). They are
  // deliberately separate: a policy bound in August and issued in September is August production
  // and September commission. Never feed one into the other's math.
  const [monthPolicies, setMonthPolicies] = useState<any[]>([]);
  const [commissionPolicies, setCommissionPolicies] = useState<any[]>([]);
  const [whatIfCommission, setWhatIfCommission] = useState<number>(1000);

  const [agencyActivities, setAgencyActivities] = useState<any[]>([]);
  const [agencyPolicies, setAgencyPolicies] = useState<any[]>([]);
  const [expandedProducerId, setExpandedProducerId] = useState<string | null>(null);

  // Custom Corporate Targets (Settings -> Corporate Targets -> Custom Target Builder).
  // customTargets = raw builder rows. The activities/policies below are a lean,
  // PII-free (no customer_name/user_id) agency-wide YTD fetch used only to compute
  // progress - loaded for every role (not gated to owner/manager) since Scoreboard-routed
  // targets must work for producers too.
  const [customTargets, setCustomTargets] = useState<CustomTargetRow[]>([]);
  const [customTargetActivities, setCustomTargetActivities] = useState<any[]>([]);
  const [customTargetPolicies, setCustomTargetPolicies] = useState<any[]>([]);
  const customTargetProgressLoadedRef = useRef(false);
  const customTargetProgressFromRef = useRef(Number.POSITIVE_INFINITY);

  const [isLoggingModalOpen, setIsLoggingModalOpen] = useState(false);
  const [loggingType, setLoggingType] = useState<LoggingType>('quote');
  // Seeds LogActivityModal's own internal `logDate` field each time it's (re)opened - see
  // openLogModal/startBackdatedEntry below. All the rest of the form's state (line items,
  // resolution sentiment, existing-quote picker, submitting flag, etc.) now lives inside
  // components/dashboard/LogActivityModal.tsx itself, since that component is also mounted
  // standalone by app/logger/page.tsx, which has none of this page's state to reach into.
  const [logModalInitialDate, setLogModalInitialDate] = useState(todayDateStr());

  // "Pivot" / "Ask for Review" modals - see components/dashboard/PivotReviewModals.tsx. Both are
  // simple, single-purpose logs (never a companion `policies` row) opened from the two buttons
  // sitting right next to "Log Past Data" on the Scoreboard.
  const [isPivotModalOpen, setIsPivotModalOpen] = useState(false);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [isIpsApptModalOpen, setIsIpsApptModalOpen] = useState(false);

  const [ledgerActivities, setLedgerActivities] = useState<any[]>([]);
  const [ledgerPolicies, setLedgerPolicies] = useState<any[]>([]);
  const [ledgerDateFilter, setLedgerDateFilter] = useState<DateRangeKey>('today');
  const [ledgerCustomStart, setLedgerCustomStart] = useState("");
  const [ledgerCustomEnd, setLedgerCustomEnd] = useState("");
  const [ledgerProducerFilter, setLedgerProducerFilter] = useState("all");
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const [bulkProducerId, setBulkProducerId] = useState("");
  const [bulkOfficeId, setBulkOfficeId] = useState("");
  const [bulkMonth, setBulkMonth] = useState("");
  const [bulkTouches, setBulkTouches] = useState<number | string>("");
  const [bulkData, setBulkData] = useState<any>({});
  const [isImporting, setIsImporting] = useState(false);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    // A newer toast (e.g. an error thrown right after some other success ping) must not get
    // clipped early by an older toast's pending auto-dismiss timer.
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToastMessage({ msg, type });
    // Error toasts frequently carry the raw Postgres/Supabase error (code/details/hint) - give
    // the user enough time to actually read and report it instead of it flashing away in 3s.
    // The toast also renders its own manual dismiss (X) button regardless of this timer.
    const duration = type === 'error' ? 12000 : 3000;
    toastTimerRef.current = setTimeout(() => setToastMessage(null), duration);
  };


  useEffect(() => {
    const isRecovery = window.location.hash.includes('type=recovery') || window.location.search.includes('recovery=true');
    if (isRecovery) {
      setAuthMode('reset_password');
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      if (session?.user?.id && !isRecovery) {
        fetchProfile(session.user.id);
      } else {
        setLoading(false);
      }
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session);
      if (event === 'PASSWORD_RECOVERY' || isRecovery) {
        setAuthMode('reset_password');
      } else if (event === 'SIGNED_IN' && session?.user?.id) {
        if (!isRecovery) fetchProfile(session.user.id);
      } else if (event === 'SIGNED_OUT') {
        profileBootRef.current = null;
        setProfile(null);
        setProfileLoadError(null);
        setTeam([]);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (profile) {
      if ((profile.role === 'producer' || profile.role === 'service') && selectedProducer === 'all') return;
      fetchDashboardData(selectedProducer, profile.agency_id, agencySettings, { reuseRecent: true });
      fetchPipeline(selectedProducer, profile.agency_id, { reuseRecent: true });
    }
  }, [selectedProducer, profile, commissionMonth, globalOfficeFilter, selectedOffice, agencySettings]);

  // BUG FIX (Active Pipeline staleness) - REGRESSION NOTE: this used to just be `activeTab` bolted
  // onto the DEPENDENCY ARRAY of the effect above. That's exactly what broke Weekly Rank: editing
  // an already-mounted component's existing `useEffect` to change the LENGTH of its dependency
  // array (6 items -> 7) is a hard React rule violation the instant Fast Refresh swaps in the
  // edited module on a page that's already open - "The final argument passed to useEffect changed
  // size between renders" - which forces React to abandon the render and Next.js to force a full
  // reload to recover. Mid-reload (or if you happened to be sitting on the Weekly tab when it
  // fired), the page can render with `weeklyOverviewData`/`team`/`agencySettings` still mid-flight,
  // i.e. "blank". A hook's dependency array must have a byte-for-byte STABLE length for the life of
  // the component, so the fix isn't to add a dependency to that effect - it's to give the "refresh
  // when you land on the Dashboard tab" behavior its OWN dedicated effect below, whose array is a
  // fixed size from the moment this file is first loaded and never changes shape on a future edit
  // to this file. Same net effect (pipeline refreshes when you return to the Dashboard tab,
  // matching the Ledger tab's own refresh-on-arrival effect right below), zero risk of ever
  // retriggering this exact class of Fast-Refresh crash again.
  useEffect(() => {
    if (activeTab === 'dashboard' && profile) {
      if ((profile.role === 'producer' || profile.role === 'service') && selectedProducer === 'all') return;
      fetchPipeline(selectedProducer, profile.agency_id, { reuseRecent: true });
    }
  }, [activeTab]);

  useEffect(() => {
    if (activeTab === 'ledger' && profile) {
      fetchLedgerData();
    }
  }, [activeTab, ledgerDateFilter, ledgerCustomStart, ledgerCustomEnd, ledgerProducerFilter, globalOfficeFilter, selectedOffice, profile]);

  const signedInId = profile?.id ?? null;
  useEffect(() => (signedInId ? warmDashboardChunks() : undefined), [signedInId]);

  // Always-fresh refs so the realtime subscription below never has to tear down/reconnect
  // just because `team` or `agencySettings` got a new object/array reference from an unrelated fetch.
  const profileRef = useRef(profile);
  const teamRef = useRef(team);
  const agencySettingsRef = useRef(agencySettings);
  const activeTabRef = useRef(activeTab);
  profileRef.current = profile;
  teamRef.current = team;
  agencySettingsRef.current = agencySettings;
  activeTabRef.current = activeTab;

  // Policy ids known to be bound (utils/bindCelebration.ts): `policies` keeps REPLICA IDENTITY
  // DEFAULT, so an UPDATE event can't say whether the row was already bound.
  const bindTrackerRef = useRef(createBindTracker());
  // Teammates' writes refresh the Scoreboard quietly; latest closure so the listener never resubscribes.
  const realtimeRefreshRef = useRef<() => void>(() => {});
  const agencyFeedStaleRef = useRef(false);
  const agencyFeedLoadedAtRef = useRef(0);
  realtimeRefreshRef.current = () => {
    if (!profile) return;
    const last = dashboardLoadCacheRef.current;
    if (!(last && Date.now() - last.at < 5000)) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    // A teammate's (or the Owner's) bind also moves Agency MTD / Weekly Rank / Life: reload that feed
    // only while one of its tabs is open, otherwise mark it stale for the next visit.
    if (agencyScope === null || Date.now() - agencyFeedLoadedAtRef.current < 10_000) return;
    if (AGENCY_FEED_TABS.has(activeTabRef.current)) fetchAgencyOverview(profile.agency_id, overviewMonth);
    else agencyFeedStaleRef.current = true;
  };

  // REAL-TIME BIND LISTENER
  useEffect(() => {
    if (!profile?.agency_id) return;
    const agencyId = profile.agency_id;
    const tracker = createBindTracker();
    bindTrackerRef.current = tracker;
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let celebrationTimer: ReturnType<typeof setTimeout> | undefined;
    let waitForVisible: (() => void) | undefined;
    let lastRealtimeRefreshAt = 0;
    supabase.from('policies').select('id, status').eq('agency_id', agencyId).eq('status', 'bound').limit(20000)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) console.error('[Realtime] bound policy snapshot failed', error);
        else seedBoundPolicies(tracker, data, { complete: true });
      });

    const policyChannel = supabase.channel('realtime-policies')
      // Server-side filter: without it Realtime checks every agency's policy writes against every
      // open dashboard's RLS, which is the heaviest recurring query on the database.
      .on('postgres_changes', { event: '*', schema: 'public', table: 'policies', filter: `agency_id=eq.${agencyId}` }, (payload) => {
        const newRecord = payload.new as any;
        const currentProfile = profileRef.current;
        if (!currentProfile) return;

        const wasBound = !!newRecord?.id && tracker.known.has(newRecord.id);
        const celebrate = applyPolicyChange(tracker, { eventType: payload.eventType, new: newRecord, old: payload.old as PolicyChangeEvent['old'] });
        // Only production changes move the Scoreboard's bound numbers; quote traffic doesn't refetch.
        const touchesProduction = wasBound || newRecord?.status === 'bound' || newRecord?.status === 'issued';
        if (payload.eventType !== 'DELETE' && touchesProduction && !refreshTimer) {
          const wait = Math.max(2500, REALTIME_REFRESH_SPACING_MS - (Date.now() - lastRealtimeRefreshAt));
          refreshTimer = setTimeout(function run() {
            if (cancelled) return;
            if (document.hidden) {
              waitForVisible = run;
              document.addEventListener('visibilitychange', run, { once: true });
              return;
            }
            waitForVisible = undefined;
            refreshTimer = undefined;
            lastRealtimeRefreshAt = Date.now();
            realtimeRefreshRef.current();
          }, wait);
        }

        if (newRecord && newRecord.agency_id === currentProfile.agency_id) {
          if (celebrate) {
            const threshold = agencySettingsRef.current?.celebration_threshold || 0;
            const premium = Number(newRecord.premium_amount || 0);

            if (premium >= threshold) {
              const producer = teamRef.current.find((t: any) => t.id === newRecord.user_id) || currentProfile;
              const producerName = producer.id === currentProfile.id ? "You" : `${producer.first_name} ${producer.last_name}`;

              setBindCelebration({
                name: producerName,
                line: newRecord.product_line,
                premium: premium
              });

              if (celebrationTimer) clearTimeout(celebrationTimer);
              celebrationTimer = setTimeout(() => setBindCelebration(null), 6000);
            }
          }
        }
      })
      .subscribe();

    return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
      if (celebrationTimer) clearTimeout(celebrationTimer);
      if (waitForVisible) document.removeEventListener('visibilitychange', waitForVisible);
      supabase.removeChannel(policyChannel);
    };
  }, [profile?.agency_id]);

  const fetchProfile = (userId: string | null | undefined, opts?: { force?: boolean }): Promise<void> => {
    const current = profileBootRef.current;
    if (userId && !opts?.force && current?.userId === userId) return current.promise;
    const promise = loadProfile(userId);
    if (userId) {
      profileBootRef.current = { userId, promise };
      promise.catch(() => { if (profileBootRef.current?.promise === promise) profileBootRef.current = null; });
    }
    return promise;
  };

  const loadProfile = async (userId: string | null | undefined) => {
    // Guard against a not-yet-established session firing this with an undefined id
    // (e.g. a stray call site, or an auth event that races ahead of session hydration).
    if (!userId) {
      console.warn('[Settings] fetchProfile called with no userId — skipping fetch.');
      setLoading(false);
      return;
    }

    // .maybeSingle() (instead of .single()) returns { data: null, error: null } for a
    // genuine 0-row result instead of throwing a PostgREST "no rows" error — .single()
    // is what was producing the confusing, near-empty error object.
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();

    if (error) {
      console.error('[Settings] fetchProfile error', error);
      profileBootRef.current = null;
      setProfileLoadError('We had trouble loading your account. Please try again.');
      setLoading(false);
      return;
    }

    // ---- Onboarding gatekeeper ----
    // Two distinct "not fully set up yet" shapes both land here, and both mean the
    // same thing: send them to /onboarding instead of the error screen.
    //   1. `data` is null — no `profiles` row exists at all. This is the normal,
    //      expected state for a brand-new signup: supabase.auth.signUp() only ever
    //      creates the auth.users row, never a profiles row. (app/page.tsx now sends
    //      fresh signups straight to /onboarding itself, so this is mostly a safety
    //      net for anyone who lands on /dashboard directly, e.g. a stale bookmark or
    //      browser back-button right after signing up.)
    //   2. `data` exists but `agency_id` is null — the owner has a row (e.g. from the
    //      legacy register_agency_owner RPC path) but never finished the wizard.
    // Previously (1) retried 3x with backoff and then fell through to a
    // "We couldn't load your account" error screen — but there's nothing erroneous
    // about a brand-new user with no profile row yet, so there's nothing to retry
    // for and nothing to show an error about. Redirect immediately instead.
    if (!data) {
      console.warn('[Onboarding Gate] No profile row for authenticated user — redirecting to /onboarding', userId);
      // Hard navigation, not router.replace() — see app/page.tsx's mount effect
      // comment for why: an SPA transition here would race proxy.ts's own
      // server-side re-validation of this exact same gate, which is exactly
      // the kind of "/dashboard" <-> "/onboarding" ping-pong this gatekeeper
      // exists to prevent, not cause.
      window.location.href = '/onboarding';
      return; // leave `loading` true; we're navigating away, not rendering the dashboard
    }

    if (!data.agency_id) {
      console.warn('[Onboarding Gate] Profile has no agency_id yet — redirecting to /onboarding', userId);
      window.location.href = '/onboarding';
      return; // leave `loading` true; we're navigating away, not rendering the dashboard
    }

    // With the 5-step save-as-you-go wizard, agency_id gets set as early as
    // Step 1 — long before setup is actually done — so it's no longer enough
    // on its own to prove an OWNER is fully onboarded. Catch that case too,
    // scoped tightly:
    //   - role === 'owner' only. Team members never run the wizard themselves
    //     (it's the owner's flow — see "Owner's Full Name" in Step 1), so
    //     gating them on their own onboarding_completed would lock them out
    //     over something they have no way to fix.
    //   - only when `onboarding_step` is present at all on this row, which
    //     proves scripts/add_onboarding_step4_5_columns.sql has actually run
    //     in this environment. If it hasn't, onboarding_completed could be
    //     undefined for EVERY existing owner (old migration never run either)
    //     and this would incorrectly bounce already-live agencies back into
    //     the wizard — so this whole check stays off until we have positive
    //     proof the newer column exists.
    if (data.role === 'owner' && typeof data.onboarding_step === 'number' && !data.onboarding_completed) {
      console.warn('[Onboarding Gate] Owner has not finished the wizard yet — redirecting to /onboarding', userId);
      window.location.href = '/onboarding';
      return;
    }

    // Before setProfile: the Realtime listener subscribes once the profile is set, so the top-up's
    // own inserts never reach it as "new binds".
    if (isDemoAgency(data.agency_id)) await refreshDemoAgency(supabase);

    setProfileLoadError(null);
    setProfile(data);

    if (data.role === 'producer' || data.role === 'service') {
      setSelectedProducer(data.id);
    } else {
      setSelectedProducer('all');
    }

    fetchOffices(data.agency_id);
    fetchAgencySettings(data.agency_id);
    // Pending Invites is an owner/admin-only surface (RLS in
    // scripts/add_agency_invites_table.sql already scopes it that way too) —
    // skip the fetch entirely for everyone else rather than relying on RLS
    // to just quietly return zero rows.
    if (isOwnerLevelRole(data.role)) fetchTeamInvites(data.agency_id);
    // Always load roster for Settings goals UI — custom roles with manage_settings
    // are not always literally role === 'owner'|'manager', so gating on those strings
    // left team/comp-plan bindings empty and hid member targets.
    fetchTeam(data.agency_id);
    fetchArchivedTeam(data.agency_id);
    // Custom Targets load for every role (not gated to owner/manager) — a
    // Scoreboard-routed target must be visible to producers too.
    loadCustomTargetsWithProgress(data.agency_id);

    // Other roles granted Agency MTD / Weekly Rank / Life need agencySettings.custom_roles first; the
    // agency-feed effect below loads theirs.
    if (isManagerLevelRole(data.role)) {
      fetchAgencyOverview(data.agency_id, undefined, 'full');
    }

    setLoading(false);
  };

  const fetchOffices = async (agencyId: string) => {
    const { data, error } = await supabase
      .from('offices')
      .select('*')
      .eq('agency_id', agencyId)
      .order('created_at', { ascending: true });
    console.log('[Revenue] fetchOffices payload', {
      agencyId,
      error,
      count: data?.length ?? 0,
      bookSizes: (data || []).map((o: any) => ({
        id: o.id,
        name: o.name,
        book_size_auto: o.book_size_auto,
        book_size_fire: o.book_size_fire,
        book_size_commercial: o.book_size_commercial,
        book_size_life: o.book_size_life,
        book_size_health: o.book_size_health,
        keys: Object.keys(o || {}).filter((k) => k.includes('book')),
      })),
    });
    if (error) {
      console.error('[Revenue] fetchOffices failed', error);
      return;
    }
    if (data) setOffices(data);
  };

  // Office filtering must key off each team member's CURRENT assigned office (team.office_id),
  // not the office_id stamped onto the individual activity/policy row at insert time. That
  // per-row value can be stale, or simply unset for roles/flows that don't always populate it
  // (e.g. service reps' complex_res/cross_sell activities) - which was silently dropping those
  // rows the moment any specific office was selected instead of "All Locations", even though the
  // acting team member was legitimately assigned to that office. Returns null when no office
  // filter is active (no restriction needed) or an array of eligible user_ids otherwise.
  const getActiveOfficeMemberIds = (): string[] | null => {
    const activeOffice = selectedOffice !== 'all' ? selectedOffice : globalOfficeFilter;
    if (activeOffice === 'all') return null;
    return team.filter(t => t.office_id === activeOffice).map(t => t.id);
  };

  const fetchDashboardData = async (userId: string, agencyId: string, currentSettings?: any, opts?: { reuseRecent?: boolean }) => {
    const fetchSeq = ++dashboardFetchSeqRef.current;
    const targetDate = commissionMonth ? new Date(`${commissionMonth}-02T00:00:00`) : new Date();
    const actualToday = new Date();
    
    const lines = currentSettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, lines);

    const isSameMonth = (d1: Date, target: Date) => d1.getFullYear() === target.getFullYear() && d1.getMonth() === target.getMonth();
    
    const firstDayOfMonth = new Date(targetDate.getFullYear(), targetDate.getMonth(), 1);
    const startOfYear = new Date(targetDate.getFullYear(), 0, 1);
    const startOfQuarter = new Date(targetDate.getFullYear(), Math.floor(targetDate.getMonth() / 3) * 3, 1);
    // Upper bounds too: viewing December from January must not pull the new year's rows into its QTD/YTD.
    const startOfNextQuarter = new Date(startOfQuarter.getFullYear(), startOfQuarter.getMonth() + 3, 1);
    const startOfNextYear = new Date(targetDate.getFullYear() + 1, 0, 1);
    const inQuarter = (d: Date) => d >= startOfQuarter && d < startOfNextQuarter;
    const inYear = (d: Date) => d >= startOfYear && d < startOfNextYear;
    
    const day = actualToday.getDay();
    const diff = actualToday.getDate() - day + (day === 0 ? -6 : 1);
    const thisMonday = new Date(actualToday.getFullYear(), actualToday.getMonth(), diff);
    thisMonday.setHours(0,0,0,0);

    const sevenDaysAgo = new Date(actualToday);
    sevenDaysAgo.setDate(actualToday.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);
    
    const fetchStartDate = new Date(Math.min(startOfYear.getTime(), sevenDaysAgo.getTime(), thisMonday.getTime(), firstDayOfMonth.getTime()));

    const officeMemberIds = getActiveOfficeMemberIds();
    const nextMonthStart = new Date(targetDate.getFullYear(), targetDate.getMonth() + 1, 1);

    // The four loads are independent: run them together so a slow activities read can't hold the
    // revenue cards at $0 behind it, and a failure in one leaves the others' numbers intact.
    // `bound_at`/`written_at` are required on the production policies - see the `boundDate` note in
    // the policies.forEach loop below for why MTD/QTD/YTD Bound Apps must key off them.
    const fetchStartIso = fetchStartDate.toISOString();
    const loadActivities = () => {
      let q = supabase.from('activities').select(DASHBOARD_ACTIVITY_COLUMNS).eq('agency_id', agencyId).gte('logged_at', fetchStartIso).limit(100000);
      if (officeMemberIds) q = q.in('user_id', officeMemberIds);
      return q;
    };
    const loadPolicies = () => {
      let q = supabase.from('policies').select(DASHBOARD_POLICY_COLUMNS).eq('agency_id', agencyId).gte('logged_at', fetchStartIso).limit(100000);
      if (officeMemberIds) q = q.in('user_id', officeMemberIds);
      return q;
    };
    // PRODUCTION vs. COMMISSION feeds are separate queries - see the note above setMonthPolicies.
    // The commission feed is every policy issued in the viewed month (Earned) plus every policy
    // still awaiting issue (Pending - issued_at is NULL until issue, so it can't be date-filtered).
    const loadIssued = () => {
      let q = supabase.from('policies')
        .select(DASHBOARD_ISSUED_POLICY_COLUMNS)
        .eq('agency_id', agencyId)
        .or(`status.eq.bound,and(status.eq.issued,issued_at.gte."${firstDayOfMonth.toISOString()}",issued_at.lt."${nextMonthStart.toISOString()}")`)
        .limit(100000);
      if (officeMemberIds) q = q.in('user_id', officeMemberIds);
      return q;
    };
    const loadBonuses = () => supabase.from('manual_bonuses').select('*').eq('agency_id', agencyId).gte('logged_at', firstDayOfMonth.toISOString());

    // The rows don't depend on `userId` or product-line settings (both are applied client-side
    // below), so effect-driven re-runs - boot fires once for `profile` and again for
    // `agencySettings`, then on every producer switch - share one in-flight/recent load.
    // Explicit refreshes after a write never reuse.
    const loadKey = [agencyId, fetchStartIso, firstDayOfMonth.toISOString(), officeMemberIds ? [...officeMemberIds].sort().join(',') : 'all'].join('|');
    const cached = dashboardLoadCacheRef.current;
    const reuse = Boolean(opts?.reuseRecent && cached && cached.key === loadKey && Date.now() - cached.at < DASHBOARD_LOAD_REUSE_MS);
    const loads = reuse ? cached!.promise : Promise.all([
      loadWithRetry<any[]>(loadActivities),
      loadWithRetry<any[]>(loadPolicies),
      loadWithRetry<any[]>(loadIssued),
      loadWithRetry<any[]>(loadBonuses),
    ]);
    if (!reuse) dashboardLoadCacheRef.current = { key: loadKey, at: Date.now(), promise: loads };

    const [
      { data: activities, error: activitiesError },
      { data: policies, error: policiesError },
      { data: issuedRows, error: issuedError },
      { data: fetchedBonuses, error: bonusesError },
    ] = await loads;
    if ((activitiesError || policiesError || issuedError || bonusesError) && dashboardLoadCacheRef.current?.promise === loads) {
      dashboardLoadCacheRef.current = null;
    }

    // A newer run (month/producer/office change, or a refresh after a write) owns the screen now.
    if (fetchSeq !== dashboardFetchSeqRef.current) return;

    if (activitiesError) {
      console.error('[Dashboard] activities fetch failed', activitiesError);
      showToast('Failed to load activity data — numbers below may be incomplete.', 'error');
    }
    if (policiesError) {
      console.error('[Dashboard] policies fetch failed', policiesError);
      showToast('Failed to load policy data — revenue numbers below may be incomplete.', 'error');
    }
    if (issuedError) {
      console.error('[Dashboard] commission policies fetch failed', issuedError);
      showToast('Failed to load issued policies — commission numbers may be incomplete.', 'error');
    }
    if (bonusesError) {
      console.error('[Dashboard] manual_bonuses fetch failed', bonusesError);
      showToast('Failed to load manual bonuses.', 'error');
    }

    // PRODUCTION vs. COMMISSION date basis (kept strictly separate):
    //   - monthPolicies (below) is the PRODUCTION-side month feed, dated by bound_at (falling back to
    //     written_at -> logged_at for legacy rows) - "when the work happened". It no longer feeds any
    //     commission calculation; it's only used by the production-based What-If fallback.
    //   - commissionPolicies is the ONLY feed for real commission math (commissionData,
    //     teamCommissions, CommissionTab's statement). A policy is on a month's statement only if
    //     status = 'issued' AND issued_at falls in that month. bound_at / logged_at never decide
    //     commission eligibility - see isCommissionEligible in utils/commissionMath.ts, which the
    //     engine also re-applies itself. Still-'bound' rows ride along for Pending Commission only
    //     (isCommissionPending) and never reach the statement or the payout totals. Fetched with its own query (not carved out of `policies`
    //     above) so a policy bound long ago but issued this month is never missed by the
    //     logged_at-based production fetch window.
    const productionAnchorDate = (p: { bound_at?: string | null; written_at?: string | null; logged_at: string }) =>
      p.bound_at || p.written_at || p.logged_at;
    // A failed load keeps the last good rows on screen instead of replacing them with nothing.
    if (!policiesError) setMonthPolicies(policies?.filter(p => isSameMonth(new Date(productionAnchorDate(p)), targetDate)) || []);
    if (!issuedError) setCommissionPolicies(filterCommissionFeed(issuedRows || [], targetDate));

    if (!bonusesError) {
      let validBonuses = fetchedBonuses?.filter(b => isSameMonth(new Date(b.logged_at), targetDate)) || [];
      if (userId !== 'all') validBonuses = validBonuses.filter(b => b.user_id === userId);
      setManualBonuses(validBonuses);
    }

    let tempStats = { 
      todayTouches: 0, todayQuotes: 0, todayBound: 0, todayPremium: 0, todayPotentialPremium: 0,
      weekTouches: 0, weekQuotes: 0, weekBound: 0, weekPremium: 0, weekPotentialPremium: 0,
      monthTouches: 0, monthQuotes: 0, monthBound: 0, monthPremium: 0, monthPotentialPremium: 0,
      qtdTouches: 0, qtdQuotes: 0, qtdBound: 0, 
      ytdTouches: 0, ytdQuotes: 0, ytdBound: 0, 
      monthAutoPrem: 0, monthFirePrem: 0, monthCommPrem: 0, monthLifePrem: 0, monthHealthPrem: 0,
      monthLifeHealthApps: 0, monthTotalApps: 0,
      ytdAutoApps: 0, ytdFireApps: 0, ytdCommApps: 0, ytdHealthApps: 0, ytdLifeApps: 0, ytdLifePremium: 0,
      weekPosRes: 0, weekNegRes: 0,
      todayCrossSell: 0, weekCrossSell: 0, monthCrossSell: 0,
      todayInbound: 0, weekInbound: 0, monthInbound: 0,
      todayTexts: 0, weekTexts: 0, monthTexts: 0,
      todayContacts: 0, weekContacts: 0, monthContacts: 0, qtdContacts: 0, ytdContacts: 0,
      todayPivots: 0, monthPivots: 0, todayReviews: 0, monthReviews: 0,
      monthIssuedPremLOB: { Auto: 0, Fire: 0, Commercial: 0, Life: 0, Health: 0 },
      monthPipelinePremLOB: { Auto: 0, Fire: 0, Commercial: 0, Life: 0, Health: 0 }
    };

    let tempAgencyStats = { monthQuotes: 0, monthTotalApps: 0, monthPotentialPremium: 0 };
    
    const newChartData: any[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() - (6 - i));
      newChartData.push({ dateObj: d, name: d.toLocaleDateString('en-US', { weekday: 'short' }), Touches: 0, Quotes: 0, Bound: 0 });
    }

    const isSameDate = (d1: Date, d2: Date) => d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth() && d1.getDate() === d2.getDate();
    const isSameWeek = (d1: Date) => d1.getTime() >= thisMonday.getTime();

    activities?.forEach(act => {
      const logDate = new Date(act.logged_at);
      
      if (isSameMonth(logDate, targetDate)) {
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') tempAgencyStats.monthQuotes++;
      }

      if (userId !== 'all' && act.user_id !== userId) return;

      if (isSameMonth(logDate, targetDate)) {
        if (act.activity_type === 'touchpoint') {
          tempStats.monthTouches++;
          if (act.communication_method === 'text') tempStats.monthTexts++;
        }
        // Inbound calls are counted separately from Outbound touches - see logInboundCall / the split
        // Calls tile on the Scoreboard. Never merged into monthTouches so Outbound stays pure.
        if (act.activity_type === 'inbound_call') tempStats.monthInbound++;
        if (act.activity_type === 'contact') tempStats.monthContacts++;
        // Service team's "Complex Res" scoreboard tile reads monthQuotes, so complex_res activities
        // are explicitly included here alongside regular quotes.
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') tempStats.monthQuotes++;
        // Service team's "Cross-Sells" scoreboard tile reads monthCrossSell directly (activity-based,
        // so it moves the instant the activity is logged rather than waiting for the quote to bind).
        if (act.activity_type === 'cross_sell') tempStats.monthCrossSell++;
        if (act.activity_type === 'pivot') tempStats.monthPivots++;
        if (act.activity_type === 'review') tempStats.monthReviews++;
      }
      if (isSameWeek(logDate)) {
        if (act.activity_type === 'touchpoint') {
          tempStats.weekTouches++;
          if (act.communication_method === 'text') tempStats.weekTexts++;
        }
        if (act.activity_type === 'inbound_call') tempStats.weekInbound++;
        if (act.activity_type === 'contact') tempStats.weekContacts++;
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') tempStats.weekQuotes++;
        if (act.activity_type === 'cross_sell') tempStats.weekCrossSell++;
      }
      if (isSameDate(logDate, actualToday)) {
        if (act.activity_type === 'touchpoint') {
          tempStats.todayTouches++;
          if (act.communication_method === 'text') tempStats.todayTexts++;
        }
        if (act.activity_type === 'inbound_call') tempStats.todayInbound++;
        if (act.activity_type === 'contact') tempStats.todayContacts++;
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') tempStats.todayQuotes++;
        if (act.activity_type === 'cross_sell') tempStats.todayCrossSell++;
        if (act.activity_type === 'pivot') tempStats.todayPivots++;
        if (act.activity_type === 'review') tempStats.todayReviews++;
      }
      
      if (inQuarter(logDate)) {
        if (act.activity_type === 'touchpoint') tempStats.qtdTouches++;
        if (act.activity_type === 'contact') tempStats.qtdContacts++;
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') tempStats.qtdQuotes++;
      }
      if (inYear(logDate)) {
        if (act.activity_type === 'touchpoint') tempStats.ytdTouches++;
        if (act.activity_type === 'contact') tempStats.ytdContacts++;
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') tempStats.ytdQuotes++;
      }

      const chartDay = newChartData.find(cd => isSameDate(cd.dateObj, logDate));
      if (chartDay) {
        if (act.activity_type === 'touchpoint') chartDay.Touches++;
        if (act.activity_type === 'quote' || act.activity_type === 'complex_res') chartDay.Quotes++;
        // The 7-day chart's "Bound" series is relabeled "Cross-Sells" for service accounts, so a
        // logged cross_sell activity moves that line immediately, same as production reps' bound apps.
        if (act.activity_type === 'cross_sell') chartDay.Bound++;
      }
    });

    policies?.forEach(pol => {
      // `boundDate` - NOT `logged_at` - drives every date-window membership check below (MTD/QTD/
      // YTD/week/today Bound Apps and their premium totals). `logged_at` gets re-stamped to "now"
      // by updatePolicyStatus on every status transition (e.g. bound -> issued, possibly weeks or
      // months after the policy was actually bound), so filtering on it made those calcs silently
      // pull in policies whose real bind date was outside the period, purely because they'd been
      // touched/updated recently. `bound_at` is stamped exactly once, at the moment status first
      // becomes 'bound' (see updatePolicyStatus / LogActivityModal), so it's the authoritative bind
      // date. Falls back to `written_at` (creation-time only - stale for an existing quote converted
      // to bound later, which was the original bug here) then `logged_at` only for legacy rows
      // written before `bound_at` existed.
      // Scoreboard KPIs (Bound Apps, Premium - month/week/today/QTD/YTD, plus the 7-day chart's
      // Bound series) are New Business only, same as the commission engine (utils/commissionMath.ts).
      // A Renewal-flagged policy contributes to nothing below - it never happened as far as the
      // Scoreboard is concerned. Touchpoints/Quotes are unaffected since they're tallied purely from
      // the `activities` table above, which has no concept of a policy's renewal status.
      if (pol.is_renewal) return;

      const boundDate = new Date(pol.bound_at || pol.written_at || pol.logged_at);
      const parentLine = getParentLine(pol.product_line);
      
      if (pol.product_line === 'Complex Resolution') {
         if (userId !== 'all' && pol.user_id !== userId) return;
         if (isSameWeek(boundDate)) {
             if (pol.status === 'positive') tempStats.weekPosRes++;
             if (pol.status === 'negative') tempStats.weekNegRes++;
         }
         return; 
      }

      let premium = Number(pol.premium_amount) || 0;
      const isBoundOrIssued = pol.status === 'bound' || pol.status === 'issued';

      if (isSameMonth(boundDate, targetDate)) {
         if (isBoundOrIssued) { 
             tempAgencyStats.monthTotalApps++;
             tempAgencyStats.monthPotentialPremium += premium;
         }
      }

      if (userId !== 'all' && pol.user_id !== userId) return;

      if (inQuarter(boundDate)) {
         // Quotes are counted exclusively from the activities table above (act.activity_type === 'quote')
         // to avoid double-counting the same quote once as an activity and again as a policy row.
         if (isBoundOrIssued) tempStats.qtdBound++;
      }
      
      if (inYear(boundDate)) {
         if (isBoundOrIssued) {
             tempStats.ytdBound++;
             if (parentLine === 'Auto') tempStats.ytdAutoApps++;
             else if (parentLine === 'Fire') tempStats.ytdFireApps++;
             else if (parentLine === 'Commercial') tempStats.ytdCommApps++;
             else if (parentLine === 'Life') { tempStats.ytdLifeApps++; tempStats.ytdLifePremium += premium; }
             else if (parentLine === 'Health') tempStats.ytdHealthApps++;
         }
      }

      if (isSameMonth(boundDate, targetDate)) {
          if (isBoundOrIssued) { 
              tempStats.monthBound++; 
              tempStats.monthPotentialPremium += premium; 
              tempStats.monthTotalApps++;
              
              if (parentLine === 'Auto') tempStats.monthAutoPrem += premium;
              else if (parentLine === 'Fire') tempStats.monthFirePrem += premium;
              else if (parentLine === 'Commercial') tempStats.monthCommPrem += premium;
              // Life/Health accelerator triggers (life_health_apps, life_premium metrics feeding
              // isLocked thresholds and rate bumps below) must only count ISSUED policies - a
              // bound-but-unissued Life/Health app hasn't actually been placed on the books yet,
              // so it can't unlock a bump or count toward an accelerator threshold.
              else if (parentLine === 'Life' && pol.status === 'issued') { tempStats.monthLifePrem += premium; tempStats.monthLifeHealthApps++; }
              else if (parentLine === 'Health' && pol.status === 'issued') { tempStats.monthHealthPrem += premium; tempStats.monthLifeHealthApps++; }

              if (pol.status === 'issued') {
                 if (parentLine !== 'Standalone' && tempStats.monthIssuedPremLOB[parentLine as keyof typeof tempStats.monthIssuedPremLOB] !== undefined) {
                    tempStats.monthIssuedPremLOB[parentLine as keyof typeof tempStats.monthIssuedPremLOB] += premium;
                 }
                 tempStats.monthPremium += premium;
              } else if (pol.status === 'bound') {
                 if (parentLine !== 'Standalone' && tempStats.monthPipelinePremLOB[parentLine as keyof typeof tempStats.monthPipelinePremLOB] !== undefined) {
                    tempStats.monthPipelinePremLOB[parentLine as keyof typeof tempStats.monthPipelinePremLOB] += premium;
                 }
              }
          }
      }
      if (isSameWeek(boundDate)) {
          if (isBoundOrIssued) { tempStats.weekBound++; tempStats.weekPotentialPremium += premium; }
          if (pol.status === 'issued') { tempStats.weekPremium += premium; }
      }
      if (isSameDate(boundDate, actualToday)) {
          if (isBoundOrIssued) { tempStats.todayBound++; tempStats.todayPotentialPremium += premium; }
          if (pol.status === 'issued') { tempStats.todayPremium += premium; }
      }
      if (isBoundOrIssued) {
        const chartDay = newChartData.find(cd => isSameDate(cd.dateObj, boundDate));
        if (chartDay) chartDay.Bound++;
      }
    });

    // Fold in the onboarding "starting YTD" baseline (profiles.starting_ytd_*) for whichever
    // producer(s) this fetch is scoped to — mirrors the same blend used for ytdOverviewData /
    // agencyOverviewData / lifeOverviewData. Without this, MyPerformanceTab's individual YTD
    // progress bars (stats.ytdAutoApps, stats.ytdLifePremium, etc.) always read as if the selected
    // producer(s) had zero production before they started logging activity in Centravity.
    // - userId === 'all': sum every team member within the active office filter (if any).
    // - userId === a specific id: that one member's baseline only.
    // No baseline exists for Commercial (never collected by the wizard), so ytdCommApps is untouched.
    const statsBaselineMembers = userId !== 'all'
      ? team.filter(t => t.id === userId)
      : (officeMemberIds ? team.filter(t => officeMemberIds.includes(t.id)) : team);
    const statsBaseline = sumYtdBaselines(statsBaselineMembers, targetDate.getFullYear());
    tempStats.ytdAutoApps += statsBaseline.autoApps;
    tempStats.ytdFireApps += statsBaseline.fireApps;
    tempStats.ytdHealthApps += statsBaseline.healthApps;
    tempStats.ytdLifeApps += statsBaseline.lifeApps;
    tempStats.ytdLifePremium += statsBaseline.lifePremium;
    tempStats.ytdBound += statsBaseline.autoApps + statsBaseline.fireApps + statsBaseline.lifeApps + statsBaseline.healthApps;

    const failed = { activities: Boolean(activitiesError), policies: Boolean(policiesError) };
    setStats(prev => mergePartialLoad(prev, tempStats, ACTIVITY_STAT_KEYS, failed));
    setAgencyStats(prev => mergePartialLoad(prev, tempAgencyStats, AGENCY_ACTIVITY_STAT_KEYS, failed));
    // The 7-day chart mixes both feeds (its Bound series counts policies plus cross-sell activities),
    // so a partial failure keeps the previous chart rather than drawing half of it as zeros.
    setChartData(prev => (failed.activities || failed.policies) && prev.length > 0 ? prev : newChartData);
  };

  const addManualBonus = async (name: string, amount: number, clientDescription?: string | null, loggedAtDate?: string) => {
    if (!profile) return;
    const targetUserId = selectedProducer === 'all' ? profile.id : selectedProducer;
    // Spiffs like Google Review / Personal Referral / Referral bonuses take a freeform reference
    // note rather than requiring an exact linked policy - see
    // 20260901040000_manual_bonuses_freeform_description.sql for why that FK was dropped.
    // clientDescription arrives here ALREADY client-side E2EE-encrypted by CommissionTab.tsx
    // (utils/e2ee.ts, same mechanism as policy identifiers) - this function never sees plaintext.
    //
    // loggedAtDate is a local YYYY-MM-DD from the per-tile date picker. Converted to a local-noon
    // ISO timestamp so a backdated claim lands in the calendar month the producer picked instead
    // of whatever NOW() the DB would stamp. Missing/invalid input falls back to today (still
    // written explicitly - never leave logged_at to the column default).
    const toLoggedAtIso = (ymd: string | undefined) => {
      const match = (ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!match) {
        const now = new Date();
        return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0).toISOString();
      }
      return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0).toISOString();
    };

    try {
      const { data, error } = await supabase.from('manual_bonuses').insert([{
        agency_id: profile.agency_id,
        user_id: targetUserId,
        bonus_name: name,
        client_description: clientDescription || null,
        amount: amount,
        logged_at: toLoggedAtIso(loggedAtDate),
      }]).select().single();
      
      if (error) throw error;
      // Only show it in the list if it landed in the month currently being viewed; a backdated
      // claim into another month will appear when the producer navigates to that month.
      const viewed = commissionMonth ? new Date(`${commissionMonth}-02T00:00:00`) : new Date();
      const logged = new Date(data.logged_at);
      if (logged.getFullYear() === viewed.getFullYear() && logged.getMonth() === viewed.getMonth()) {
        setManualBonuses(prev => [data, ...prev]);
      }
      showToast("Bonus logged successfully!", "success");
    } catch (err) {
      console.error(err);
      showToast("Failed to save bonus.", "error");
    }
  };

  const deleteManualBonus = async (id: string) => {
    try {
      await supabase.from('manual_bonuses').delete().eq('id', id);
      setManualBonuses(prev => prev.filter(b => b.id !== id));
      showToast("Bonus removed.", "success");
    } catch (err) {
      console.error(err);
      showToast("Failed to delete bonus.", "error");
    }
  };

  const handleSaveCompPlan = async (plan: any) => {
    try {
      if (plan.id) {
        await supabase.from('comp_plans').update({ name: plan.name, rules: plan.rules }).eq('id', plan.id);
        showToast("Compensation plan updated!", "success");
      } else {
        await supabase.from('comp_plans').insert([{ agency_id: profile?.agency_id, name: plan.name, rules: plan.rules }]);
        showToast("New compensation plan created!", "success");
      }
      setCompPlansReload(n => n + 1);
    } catch (error: any) {
      console.error(error);
      showToast("Failed to save plan", "error");
    }
  };

  const handleDeleteCompPlan = async (id: string) => {
    if (!window.confirm("Are you sure? Any producers currently assigned to this plan will revert to a default zero-commission state.")) return;
    try {
      await supabase.from('comp_plans').delete().eq('id', id);
      showToast("Compensation plan deleted.", "success");
      setCompPlansReload(n => n + 1);
    } catch (error: any) {
      console.error(error);
      showToast("Failed to delete plan", "error");
    }
  };

  const handleAddLocation = async (name: string) => {
    if (!profile) return;
    try {
      const { data, error } = await supabase.from('offices').insert([{ agency_id: profile.agency_id, name }]).select().single();
      if (error) throw error;
      setOffices([...offices, data]);
      showToast("New location added successfully!", "success");
    } catch (error: any) {
      console.error(error);
      showToast("Failed to add location", "error");
    }
  };

  const handleUpdateLocation = async (id: string, newName: string) => {
    try {
      const { error } = await supabase.from('offices').update({ name: newName }).eq('id', id);
      if (error) throw error;
      setOffices(prev => prev.map(o => o.id === id ? { ...o, name: newName } : o));
      showToast("Location renamed successfully!", "success");
    } catch (err: any) {
      console.error(err);
      showToast("Failed to rename location", "error");
    }
  };

  const handleDeleteLocation = async (id: string) => {
    if (offices.length <= 1) return showToast("You must have at least one location.", "error");
    if (!window.confirm("Are you sure? If this location has active policies or producers tied to it, you must move them to another location first, or the deletion will fail.")) return;
    try {
      const { error } = await supabase.from('offices').delete().eq('id', id);
      if (error) {
         if (error.message.includes("violates foreign key constraint")) {
            throw new Error("Cannot delete a location that still has producers, activities, or policies assigned to it.");
         }
         throw error;
      }
      setOffices(prev => prev.filter(o => o.id !== id));
      if (globalOfficeFilter === id) setGlobalOfficeFilter('all');
      showToast("Location removed.", "success");
    } catch (err: any) {
      console.error(err);
      showToast(err.message || "Failed to delete location.", "error");
    }
  };

  const fetchAgencySettings = async (agencyId: string) => {
    const { data, error } = await supabase.from('agencies').select('*').eq('id', agencyId).single();
    if (error) {
      console.error('[Settings] fetchAgencySettings error', error);
      // Revenue/VC math falls back to hardcoded defaults (8% base comm, 0% VC, etc.)
      // whenever agencySettings is null — that's a silent, misleading "$0-ish" render
      // rather than an obvious failure, so surface it instead of failing quietly.
      showToast('Failed to load agency settings — revenue and AEC numbers may be inaccurate.', 'error');
      setAgencySettingsFailed(true);
      return;
    }
    if (data) setAgencySettings(data);
  };

  const fetchTeam = async (agencyId: string) => {
    // Archived (soft-deleted) team members are excluded here so every downstream consumer of
    // `team` - the producer selector, leaderboards, aggregate target sums, Settings > Team
    // Management, etc. - automatically stops surfacing them on active lists without needing its
    // own filter. Their historical policies/activities rows are untouched in the DB, so YTD and
    // agency-wide reporting (which reads directly from those tables, not from `team`) stays intact.
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('agency_id', agencyId)
      .eq('is_archived', false);
    console.log('[Settings] fetchTeam', {
      agencyId,
      error,
      count: data?.length ?? 0,
      sampleTargets: (data || []).slice(0, 3).map((m: any) => ({
        id: m.id,
        name: `${m.first_name} ${m.last_name}`,
        role: m.role,
        daily_target_touchpoints: m.daily_target_touchpoints,
        daily_target_quotes: m.daily_target_quotes,
        daily_target_bound: m.daily_target_bound,
        monthly_target_premium: m.monthly_target_premium,
        comp_plan_id: m.comp_plan_id,
        office_id: m.office_id,
      })),
    });
    if (error) {
      console.error('[Settings] fetchTeam failed', error);
      return;
    }
    if (data) {
      // The public demo login never appears on its own rosters or leaderboards (others can't see it at all).
      const { data: sessionData } = await supabase.auth.getSession();
      const viewerId = isPublicDemoUser(sessionData.session?.user) ? sessionData.session?.user.id : null;
      const members = viewerId ? data.filter((m: any) => m.id !== viewerId) : data;
      setTeam(members);
      // Refresh the diffing baseline alongside `team` itself every time we get a fresh read from
      // the DB (initial load, or after handleSaveTeamTargets's own post-save refetch below) - see
      // teamBaselineRef's declaration for why this exists.
      teamBaselineRef.current = members;
    }
  };

  // Loaded on-demand for Settings > Team Management's "Archived" section, so an owner/manager can
  // still see and reactivate a soft-deleted team member without needing direct DB access.
  const fetchArchivedTeam = async (agencyId: string) => {
    const { data } = await supabase.from('profiles').select('*').eq('agency_id', agencyId).eq('is_archived', true);
    if (data) setArchivedTeam(data);
  };

  // Feeds Settings > Team Management's "Pending Invites" list. Uses the plain
  // client + RLS (scripts/add_agency_invites_table.sql scopes agency_invites
  // reads to owners/admins of the same agency_id) rather than a Server
  // Action, matching every other simple list-fetch on this page (fetchTeam,
  // fetchOffices, etc.) — the invite-sending/accepting side effects are the
  // only parts that actually need service-role access (see
  // app/actions/teamInvites.ts).
  const fetchTeamInvites = async (agencyId: string) => {
    const { data, error } = await supabase
      .from('agency_invites')
      .select('*')
      .eq('agency_id', agencyId)
      .order('created_at', { ascending: false });
    if (error) {
      // Most likely cause: scripts/add_agency_invites_table.sql hasn't been
      // run against this Supabase project yet — degrade to an empty list
      // rather than surfacing a toast for a feature the agency simply
      // doesn't have provisioned yet.
      console.error('[Settings] fetchTeamInvites failed', error);
      return;
    }
    setTeamInvites(data || []);
  };

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      const { error } = await supabase.from('agency_invites').update({ status: 'revoked' }).eq('id', inviteId);
      if (error) throw error;
      setTeamInvites(prev => prev.map(inv => (inv.id === inviteId ? { ...inv, status: 'revoked' } : inv)));
      showToast('Invite revoked.', 'success');
    } catch (err: any) {
      console.error('[Settings] revoke invite failed', err);
      showToast('Failed to revoke invite: ' + err.message, 'error');
    }
  };

  const handleArchiveTeamMember = async (memberId: string) => {
    try {
      const { error } = await supabase.from('profiles').update({ is_archived: true }).eq('id', memberId);
      if (error) throw error;
      setTeam(prev => {
        const archived = prev.find(m => m.id === memberId);
        if (archived) setArchivedTeam(prevArchived => [...prevArchived, { ...archived, is_archived: true }]);
        return prev.filter(m => m.id !== memberId);
      });
      showToast("Team member archived. Their historical sales data is preserved.", "success");
    } catch (error: any) {
      console.error(error);
      showToast("Failed to archive team member: " + error.message, "error");
    }
  };

  const handleReactivateTeamMember = async (memberId: string) => {
    try {
      const { error } = await supabase.from('profiles').update({ is_archived: false }).eq('id', memberId);
      if (error) throw error;
      setArchivedTeam(prev => {
        const reactivated = prev.find(m => m.id === memberId);
        if (reactivated) setTeam(prevTeam => [...prevTeam, { ...reactivated, is_archived: false }]);
        return prev.filter(m => m.id !== memberId);
      });
      showToast("Team member reactivated!", "success");
    } catch (error: any) {
      console.error(error);
      showToast("Failed to reactivate team member: " + error.message, "error");
    }
  };

  // `scope` is passed by fetchProfile, which runs before profileRef/agencySettingsRef hold this user.
  const fetchAgencyOverview = async (agencyId: string, targetMonthStr?: string, scope?: AgencyFeedScope) => {
    const viewer = profileRef.current;
    const resolvedScope = scope !== undefined ? scope : agencyFeedScope(
      viewer?.role,
      agencySettingsRef.current?.custom_roles?.find((r: any) => r.id === viewer?.role)?.permissions,
    );
    const feed = await loadAgencyFeed(supabase, agencyId, resolvedScope, targetMonthStr);
    if (!feed) return;
    const { activities: { data: activities, error: activitiesError }, policies: { data: policies, error: policiesError } } = feed;

    // Keep the last good rows on a failed load: an empty array here renders Agency MTD / Weekly Rank
    // as a real-looking $0 month.
    if (activitiesError) console.error('[Agency Overview] activities fetch failed', activitiesError);
    else setAgencyActivities(activities || []);
    if (policiesError) console.error('[Agency Overview] policies fetch failed', policiesError);
    else setAgencyPolicies(policies || []);
    if (activitiesError || policiesError) showToast('Failed to load agency data — Agency MTD and Weekly Rank may be incomplete.', 'error');
    else { setAgencyOverviewLoaded(true); agencyFeedStaleRef.current = false; agencyFeedLoadedAtRef.current = Date.now(); }
  };

  // After a write. Granted non-manager roles (whose own one-tap logging is the busiest write path)
  // reload the agency-wide feed only while one of its tabs is open; otherwise on their next visit.
  const refreshAgencyOverview = () => {
    const viewer = profileRef.current;
    if (!viewer) return;
    if (isManagerLevelRole(viewer.role) || AGENCY_FEED_TABS.has(activeTabRef.current)) return fetchAgencyOverview(viewer.agency_id);
    agencyFeedStaleRef.current = true;
  };

  const fetchCustomTargets = async (agencyId: string) => {
    const { data, error } = await supabase
      .from('agency_custom_targets')
      .select('*')
      .eq('agency_id', agencyId)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) { console.error('[Custom Targets] fetch failed', error); return null; }
    setCustomTargets((data as CustomTargetRow[]) || []);
    return (data as CustomTargetRow[]) || [];
  };

  // Progress needs two agency-wide YTD scans, so it is only loaded once the agency actually has a
  // custom target (and on the first save of one).
  const loadCustomTargetsWithProgress = async (agencyId: string) => {
    const targets = await fetchCustomTargets(agencyId);
    if (targets === null || targets.length > 0) await fetchCustomTargetProgressData(agencyId, targets || []);
  };

  // Deliberately selects only the columns needed for aggregation (no customer_name,
  // no user_id) so Scoreboard-routed custom targets can be computed for every role,
  // including producers, without widening their access to individually-attributed data.
  const fetchCustomTargetProgressData = async (agencyId: string, targets: CustomTargetRow[]) => {
    const startOfYear = customTargetProgressFrom(targets);
    const [{ data: acts, error: actErr }, { data: pols, error: polErr }] = await Promise.all([
      supabase.from('activities').select('activity_type, logged_at, office_id').eq('agency_id', agencyId).gte('logged_at', startOfYear.toISOString()).limit(100000),
      // bound_at/written_at are required alongside logged_at - see the boundDate note in
      // computeRawMetricValue (utils/customTargets.ts) for why Custom Target progress must key off
      // them for policies.
      supabase.from('policies').select('product_line, status, premium_amount, logged_at, written_at, bound_at, office_id').eq('agency_id', agencyId).gte('logged_at', startOfYear.toISOString()).limit(100000),
    ]);
    if (actErr) console.error('[Custom Targets] activities fetch failed', actErr);
    if (polErr) console.error('[Custom Targets] policies fetch failed', polErr);
    setCustomTargetActivities(acts || []);
    setCustomTargetPolicies(pols || []);
    if (!actErr && !polErr) {
      customTargetProgressLoadedRef.current = true;
      customTargetProgressFromRef.current = startOfYear.getTime();
    }
  };

  const handleSaveCustomTarget = async (target: Partial<CustomTargetRow> & { id?: string }) => {
    try {
      if (!profile) return;
      const payload = {
        agency_id: profile.agency_id,
        office_id: target.office_id || null,
        name: target.name,
        metric_type: target.metric_type,
        period: target.period,
        start_date: target.period === 'custom' ? (target.start_date || null) : null,
        end_date: target.period === 'custom' ? (target.end_date || null) : null,
        target_value: target.target_value,
        display_location: target.display_location,
        tiers: target.tiers || [],
        feeds_into_target_id: target.feeds_into_target_id || null,
        active: target.active ?? true,
      };
      if (target.id) {
        const { error } = await supabase.from('agency_custom_targets').update(payload).eq('id', target.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('agency_custom_targets').insert(payload);
        if (error) throw error;
      }
      const savedTargets = (await fetchCustomTargets(profile.agency_id)) || [];
      if (!customTargetProgressLoadedRef.current || customTargetProgressFrom(savedTargets).getTime() < customTargetProgressFromRef.current) {
        fetchCustomTargetProgressData(profile.agency_id, savedTargets);
      }
      showToast("Custom target saved!", "success");
    } catch (err: any) {
      console.error(err);
      showToast("Failed to save custom target: " + err.message, "error");
    }
  };

  const handleDeleteCustomTarget = async (targetId: string) => {
    try {
      const { error } = await supabase.from('agency_custom_targets').delete().eq('id', targetId);
      if (error) throw error;
      setCustomTargets(prev => prev.filter(t => t.id !== targetId));
      showToast("Custom target deleted.", "success");
    } catch (err: any) {
      console.error(err);
      showToast("Failed to delete custom target: " + err.message, "error");
    }
  };

  const fetchPipeline = async (userId: string, agencyId: string, opts?: { reuseRecent?: boolean }) => {
    const officeMemberIds = getActiveOfficeMemberIds();

    // ROLE-BASED SEARCH SCOPING: an Owner/Office-Manager-level viewer (or anyone explicitly
    // granted the view_agency_dash permission via a custom role) always gets the FULL
    // office/agency's Active Pipeline here - and therefore the Identifier search box that reads
    // from it - regardless of which single producer's scoreboard `selectedProducer` currently
    // has the page pointed at. Without this, an owner who'd clicked into one team member's board
    // to check their numbers would find the search box could only ever turn up THAT one
    // producer's policies - looking exactly like "search is restricted to the logged-in user's
    // own policies" even though they were logged in as the owner. A plain producer/service
    // account is unaffected: `userId` still scopes to just their own work.
    const roleConfig = agencySettings?.custom_roles?.find((r: any) => r.id === profile?.role);
    const canSearchAgencyWide = roleConfig?.permissions?.view_agency_dash ?? isManagerLevelRole(profile?.role);
    const scopedUserId = canSearchAgencyWide ? 'all' : userId;

    const loadKey = [agencyId, scopedUserId, officeMemberIds ? [...officeMemberIds].sort().join(',') : 'all'].join('|');
    const recent = pipelineLoadRef.current;
    if (opts?.reuseRecent && recent && recent.key === loadKey && Date.now() - recent.at < DASHBOARD_LOAD_REUSE_MS) return;
    pipelineLoadRef.current = { key: loadKey, at: Date.now() };
    const fetchSeq = ++pipelineFetchSeqRef.current;

    // BUG FIX: this used to be one single `select('*')...order('logged_at', desc).limit(500)`
    // query - fine for the (large, ever-growing) Issued Archive, but for an agency logging more
    // than 500 rows recently, that cap could silently push an OLDER still-open quote/bound policy
    // (one that's been sitting unconverted for weeks, so it sorts far down a logged_at-desc list)
    // out of `pipeline` entirely - making it invisible not just to the Identifier search box, but
    // to the whole Active Pipeline table. Quoted/Bound are the working set a producer actively
    // needs to find, so they're now fetched with NO cap (a generous safety ceiling, not a
    // "most recent N" cutoff) while the Archive - which already paginates client-side and isn't
    // time-sensitive the same way - keeps a capped, most-recent-first fetch.
    const pipelineQuery = (columns: string, open: boolean) => {
      let q = supabase.from('policies').select(columns).eq('agency_id', agencyId);
      q = open ? q.in('status', ['quoted', 'bound']) : q.not('status', 'in', '(quoted,bound)');
      if (scopedUserId !== 'all') q = q.eq('user_id', scopedUserId);
      if (officeMemberIds) q = q.in('user_id', officeMemberIds);
      return q.order('logged_at', { ascending: false }).limit(open ? 20000 : 500);
    };
    // contact_method arrives with migration 20261216000000; without it, retry rather than lose the pipeline.
    const loadPipelineRows = async (open: boolean): Promise<{ data: any[] | null; error: any }> => {
      const res = await pipelineQuery(PIPELINE_POLICY_COLUMNS, open);
      return isMissingContactMethodColumn(res.error)
        ? pipelineQuery(PIPELINE_POLICY_COLUMNS.split(', ').filter((c) => c !== 'contact_method').join(', '), open)
        : res;
    };

    const [{ data: openData, error: openErr }, { data: archiveData, error: archiveErr }] = await Promise.all([loadPipelineRows(true), loadPipelineRows(false)]);
    if (fetchSeq !== pipelineFetchSeqRef.current) return;
    if (openErr) console.error('[fetchPipeline] open (quoted/bound) fetch failed', openErr);
    if (archiveErr) console.error('[fetchPipeline] archive fetch failed', archiveErr);
    if (openErr || archiveErr) pipelineLoadRef.current = null;
    if (openErr && archiveErr) return;
    if (!openErr) seedBoundPolicies(bindTrackerRef.current, openData);
    setPipeline(prev => [
      ...(openErr ? prev.filter((p: any) => p.status === 'quoted' || p.status === 'bound') : openData || []),
      ...(archiveErr ? prev.filter((p: any) => p.status !== 'quoted' && p.status !== 'bound') : archiveData || []),
    ]);
  };

  const fetchLedgerData = async () => {
    if (!profile) return;
    setLedgerLoading(true);

    try {
      // Date window resolved via the shared utils/dateRanges helper so "This week"/"Last
      // month"/etc. mean exactly the same thing here as they do on the Active Pipeline's date
      // filter (components/DashboardTab.tsx) - see that file's `pipelineDateFilter` for the
      // other consumer. `end === null` means the range is open-ended (still accumulating through
      // right now); every other range is a fully closed [start, end] window.
      const { start: startDate, end: resolvedEnd } = resolveDateRange(ledgerDateFilter, ledgerCustomStart, ledgerCustomEnd);
      const endDate = resolvedEnd || new Date();
      const hasEndBound = resolvedEnd !== null;

      const targetAgency = profile.agency_id;
      
      // Split Touches (audit finding): 'inbound_call' rows were never included in this `.in()`
      // filter, so Inbound Touches silently never made it into `ledgerActivities` at all - the
      // Ledger's "Calls & Touches" table only ever showed outbound 'touchpoint' rows even though
      // the Scoreboard's own Inbound tile (see tempStats.todayInbound in fetchDashboardData) has
      // tracked inbound calls separately all along. Added here so Inbound Touches has real data
      // to split into its own table/metric (see LedgerTab.tsx's inboundTouches).
      let activityQuery = supabase.from('activities')
        .select(LEDGER_ACTIVITY_COLUMNS)
        .eq('agency_id', targetAgency)
        .in('activity_type', ['touchpoint', 'inbound_call', 'contact', 'pivot', 'review', 'quote', 'complex_res', 'cross_sell'])
        .gte('logged_at', startDate.toISOString())
        .order('logged_at', { ascending: false })
        .limit(10000); 
        
      // BUG FIX (data visibility mismatch): policies were fetched (and windowed) purely on
      // `logged_at`, but `logged_at` is NOT a stable "when did this actually happen" timestamp
      // once a policy moves past 'quoted' - it's whatever it was when the row was first logged,
      // which can be days/weeks before it's actually bound/issued. Every other surface on this
      // dashboard (Today's Production roster/scoreboard, Weekly Rank, Agency MTD) already keys a
      // bound/issued policy's real date off `bound_at || written_at || logged_at` for exactly this
      // reason - see e.g. the `boundDate` note in fetchDashboardData above. The Ledger never did,
      // so a policy that showed as bound "today" everywhere else could silently fall outside the
      // Ledger's SQL `gte('logged_at', startDate)` floor and vanish from it entirely (confirmed
      // live: a policy bound today with a `logged_at` from weeks earlier). Quotes have no
      // bound_at/written_at yet, so `logged_at` remains correct - and the only meaningful date -
      // for them.
      //
      // Fix: cast a wider net on the SQL floor (mirrors the Roster's own -60 day widen) using
      // whichever of logged_at/written_at/bound_at is the OLDEST candidate for each window's real
      // start, then apply the precise bound_at||written_at||logged_at effective-date window
      // client-side before setting ledgerPolicies, so a query only ever needs to scan generously
      // rather than perfectly.
      const LEDGER_SQL_FLOOR_BUFFER_DAYS = 60;
      const sqlFloor = new Date(startDate);
      sqlFloor.setDate(sqlFloor.getDate() - LEDGER_SQL_FLOOR_BUFFER_DAYS);

      // `!user_id` pins the embed to the credited producer: policies.logged_by (migration
      // 20261204000000) is a second FK to profiles, which makes a bare `profiles(...)` ambiguous.
      const ledgerPolicyQuery = (columns: string) => supabase.from('policies')
        .select(`${columns}, profiles!user_id(first_name, last_name)`)
        .eq('agency_id', targetAgency)
        .gte('logged_at', sqlFloor.toISOString())
        .order('logged_at', { ascending: false })
        .limit(10000);
      let policyQuery = ledgerPolicyQuery(LEDGER_POLICY_COLUMNS);
      let legacyPolicyQuery = ledgerPolicyQuery(LEDGER_POLICY_COLUMNS.split(', ').filter((c) => c !== 'contact_method').join(', '));

      if (hasEndBound) {
        activityQuery = activityQuery.lte('logged_at', endDate.toISOString());
        // No .lte() widen needed on the policy query's upper bound - the effective-date window
        // applied client-side below already re-checks the exact endDate boundary precisely.
      }

      const userRoleConfig = agencySettings?.custom_roles?.find((r: any) => r.id === profile?.role);
      const canViewAll = userRoleConfig?.permissions?.view_agency_dash ?? isManagerLevelRole(profile.role);

      const officeMemberIds = getActiveOfficeMemberIds();
      if (officeMemberIds && canViewAll) {
        activityQuery = activityQuery.in('user_id', officeMemberIds);
        policyQuery = policyQuery.in('user_id', officeMemberIds);
        legacyPolicyQuery = legacyPolicyQuery.in('user_id', officeMemberIds);
      }

      if (!canViewAll) {
        activityQuery = activityQuery.eq('user_id', profile.id);
        policyQuery = policyQuery.eq('user_id', profile.id);
        legacyPolicyQuery = legacyPolicyQuery.eq('user_id', profile.id);
      } else if (ledgerProducerFilter !== 'all') {
        activityQuery = activityQuery.eq('user_id', ledgerProducerFilter);
        policyQuery = policyQuery.eq('user_id', ledgerProducerFilter);
        legacyPolicyQuery = legacyPolicyQuery.eq('user_id', ledgerProducerFilter);
      }

      // contact_method arrives with migration 20261216000000; the legacy query only runs if it's missing.
      const loadLedgerPolicies = async () => {
        const res = await policyQuery;
        return isMissingContactMethodColumn(res.error) ? legacyPolicyQuery : res;
      };
      const [{ data: aData, error: aErr }, { data: pData, error: pErr }] = await Promise.all([activityQuery, loadLedgerPolicies()]);

      if (aErr) console.error("Activity Fetch Error:", aErr);
      if (pErr) console.error("Policy Fetch Error:", pErr);

      // Precise client-side re-check against the effective date (bound_at || written_at ||
      // logged_at for bound/issued rows; logged_at for everything else, since 'quoted' rows have
      // no bound_at/written_at yet) - the SQL query above only guarantees a wide enough net, not
      // the exact window.
      const effectiveDate = (p: any) => new Date(p.bound_at || p.written_at || p.logged_at);
      const windowedPolicies = (pData || []).filter((p: any) => {
        const d = effectiveDate(p);
        if (d < startDate) return false;
        if (hasEndBound && d > endDate) return false;
        return true;
      });

      const enrichedActivities = (aData || []).map((act: any) => {
        const user = team.find(t => t.id === act.user_id) || (profile.id === act.user_id ? profile : null);
        return { ...act, profiles: { first_name: user ? user.first_name : 'Unknown', last_name: user ? user.last_name : 'User' } };
      });

      setLedgerActivities(enrichedActivities);
      setLedgerPolicies(windowedPolicies);
    } catch (err) {
      console.error("Ledger Fetch Error:", err);
    } finally {
      setLedgerLoading(false);
    }
  };

  const deleteActivity = async (id: string) => {
    if (!window.confirm("Are you sure you want to delete this activity? This cannot be undone.")) return;
    try {
      // RLS (activities_delete_scoped) filters rows out instead of erroring, so check what was removed.
      const { data: removed, error } = await supabase.from('activities').delete().eq('id', id).select('id');
      if (error) throw error; 
      if (!removed?.length) { showToast("You can only delete your own entries (Owners/Managers can delete any).", "error"); return; }
      
      showToast("Activity permanently deleted.", "success");
      fetchLedgerData();
      if (profile) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    } catch (err: any) {
      console.error("Delete Activity Error:", err);
      showToast("Failed to delete activity. Check database permissions.", "error");
    }
  };

  const deletePolicy = async (id: string) => {
    if (!window.confirm("Are you sure you want to delete this policy? This cannot be undone.")) return;
    try {
      const { error } = await supabase.from('policies').delete().eq('id', id);
      if (error) throw error; 
      forgetPolicies(bindTrackerRef.current, [id]);

      showToast("Policy permanently deleted.", "success");
      fetchLedgerData();
      if (profile) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    } catch (err: any) {
      console.error("Delete Policy Error:", err);
      showToast("Failed to delete policy. Check database permissions.", "error");
    }
  };

  // Data Ledger "Bulk Delete" - each ledger table (Bound Policies, Quotes, Complex Resolutions,
  // Calls & Touches, etc.) manages its own checkbox selection locally (see LedgerTab.tsx), but the
  // actual delete still funnels through here so it goes through the exact same
  // `.delete().in('id', ids)` query + refresh pattern as the single-row delete above, rather than
  // firing `ids.length` separate DELETE requests. Returns a boolean so the caller (LedgerTab) only
  // clears its local checkbox selection after a confirmed, successful delete.
  const deleteActivitiesBulk = async (ids: string[]): Promise<boolean> => {
    if (ids.length === 0) return false;
    if (!window.confirm(`Are you sure you want to delete ${ids.length} ${ids.length === 1 ? 'activity' : 'activities'}? This cannot be undone.`)) return false;
    try {
      const { data: removed, error } = await supabase.from('activities').delete().in('id', ids).select('id');
      if (error) throw error;
      const removedCount = removed?.length ?? 0;
      if (removedCount < ids.length) {
        showToast(`${removedCount} of ${ids.length} deleted - you can only delete your own entries (Owners/Managers can delete any).`, removedCount ? "success" : "error");
        fetchLedgerData();
        if (profile && removedCount) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
        return removedCount > 0;
      }

      showToast(`${ids.length} ${ids.length === 1 ? 'activity' : 'activities'} permanently deleted.`, "success");
      fetchLedgerData();
      if (profile) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
      return true;
    } catch (err: any) {
      console.error("Bulk Delete Activities Error:", err);
      showToast("Failed to delete selected activities. Check database permissions.", "error");
      return false;
    }
  };

  const deletePoliciesBulk = async (ids: string[]): Promise<boolean> => {
    if (ids.length === 0) return false;
    if (!window.confirm(`Are you sure you want to delete ${ids.length} ${ids.length === 1 ? 'policy' : 'policies'}? This cannot be undone.`)) return false;
    try {
      const { error } = await supabase.from('policies').delete().in('id', ids);
      if (error) throw error;
      forgetPolicies(bindTrackerRef.current, ids);

      showToast(`${ids.length} ${ids.length === 1 ? 'policy' : 'policies'} permanently deleted.`, "success");
      fetchLedgerData();
      if (profile) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
      return true;
    } catch (err: any) {
      console.error("Bulk Delete Policies Error:", err);
      showToast("Failed to delete selected policies. Check database permissions.", "error");
      return false;
    }
  };

  // Ledger "Edit" support - lets an owner/manager correct a mis-logged numerical value
  // (premium, sentiment, date/time) after the fact instead of having to delete and re-log it.
  const updateLedgerActivity = async (id: string, updates: Record<string, any>) => {
    try {
      const { error } = await supabase.from('activities').update(updates).eq('id', id);
      if (error) throw error;

      showToast("Activity updated.", "success");
      fetchLedgerData();
      if (profile) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    } catch (err: any) {
      console.error("Update Activity Error:", err);
      showToast("Failed to update activity: " + (err.message || "check database permissions."), "error");
    }
  };

  const updateLedgerPolicy = async (id: string, updates: Record<string, any>) => {
    try {
      const { error } = await supabase.from('policies').update(updates).eq('id', id);
      if (error) throw error;

      showToast("Policy updated.", "success");
      fetchLedgerData();
      if (profile) fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    } catch (err: any) {
      console.error("Update Policy Error:", err);
      showToast("Failed to update policy: " + (err.message || "check database permissions."), "error");
    }
  };

  const submitHistoricalData = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bulkProducerId || !bulkMonth) return showToast("Producer and Month are required.", "error");
    setIsImporting(true);

    try {
      const [yearStr, monthStr] = bulkMonth.split('-');
      const targetYear = parseInt(yearStr, 10);
      const targetMonth = parseInt(monthStr, 10) - 1; 

      const getScatteredDate = () => {
        let maxDay = new Date(targetYear, targetMonth + 1, 0).getDate();
        const now = new Date();
        const isCurrentMonth = targetYear === now.getFullYear() && targetMonth === now.getMonth();
        
        if (isCurrentMonth) {
           maxDay = now.getDate(); 
        }

        const workDays = [];
        for (let i = 1; i <= maxDay; i++) {
          const d = new Date(targetYear, targetMonth, i);
          if (d.getDay() !== 0 && d.getDay() !== 6) workDays.push(i); 
        }
        if (workDays.length === 0) workDays.push(1); 
        
        const randomDay = workDays[Math.floor(Math.random() * workDays.length)];
        const randomHour = Math.floor(Math.random() * (17 - 8 + 1)) + 8; 
        const randomMin = Math.floor(Math.random() * 60);
        const randomSec = Math.floor(Math.random() * 60);
        
        let generatedDate = new Date(targetYear, targetMonth, randomDay, randomHour, randomMin, randomSec);

        if (generatedDate.getTime() > now.getTime()) {
           generatedDate = new Date(now.getTime() - Math.floor(Math.random() * 300000)); 
        }
        
        return generatedDate.toISOString();
      };

      const targetProfile = team.find(t => t.id === bulkProducerId) || profile;
      const targetOffice = bulkOfficeId || targetProfile?.office_id || profile?.office_id;
      
      const activitiesToLog: any[] = [];
      const policiesToLog: any[] = [];

      const touchCount = Number(bulkTouches) || 0;
      for (let i = 0; i < touchCount; i++) {
        activitiesToLog.push({
          agency_id: profile?.agency_id,
          office_id: targetOffice,
          user_id: bulkProducerId,
          activity_type: 'touchpoint',
          logged_at: getScatteredDate()
        });
      }

      Object.entries(bulkData).forEach(([line, data]: [string, any]) => {
         const quotes = Number(data.quotes) || 0;
         const boundApps = Number(data.bound) || 0; 
         const issuedApps = Number(data.issued) || 0; 
         const totalPrem = Number(data.prem) || 0;
         
         const totalApps = boundApps + issuedApps;
         const premPerApp = totalApps > 0 ? (totalPrem / totalApps) : 0;

         for (let i = 0; i < quotes; i++) {
           activitiesToLog.push({
             agency_id: profile?.agency_id,
             office_id: targetOffice,
             user_id: bulkProducerId,
             activity_type: 'quote',
             logged_at: getScatteredDate()
           });
         }

         for (let i = 0; i < boundApps; i++) {
           const scatteredDate = getScatteredDate();
           policiesToLog.push({
             agency_id: profile?.agency_id,
             office_id: targetOffice,
            user_id: bulkProducerId,
            // No real identifier for a bulk-scattered historical count row - leave
            // client_identifier_hash null rather than hashing a meaningless placeholder.
            product_line: line,
            premium_amount: premPerApp,
            payment_cycle: 'monthly',
            status: 'bound', 
             logged_at: scatteredDate,
             written_at: scatteredDate,
             bound_at: scatteredDate
           });
         }

         for (let i = 0; i < issuedApps; i++) {
           const scatteredDate = getScatteredDate();
           policiesToLog.push({
             agency_id: profile?.agency_id,
             office_id: targetOffice,
            user_id: bulkProducerId,
            product_line: line,
            premium_amount: premPerApp,
            payment_cycle: 'monthly',
            status: 'issued', 
             logged_at: scatteredDate,
             written_at: scatteredDate,
             bound_at: scatteredDate,
             issued_at: scatteredDate
           });
         }
      });

      const chunkArray = (arr: any[], size: number) => Array.from({ length: Math.ceil(arr.length / size) }, (v, i) => arr.slice(i * size, i * size + size));
      
      if (activitiesToLog.length > 0) {
        const actChunks = chunkArray(activitiesToLog, 500);
        for (const chunk of actChunks) {
          const { error } = await supabase.from('activities').insert(chunk);
          if (error) throw error;
        }
      }

      if (policiesToLog.length > 0) {
        const polChunks = chunkArray(policiesToLog, 500);
        for (const chunk of polChunks) {
          const { error } = await supabase.from('policies').insert(chunk);
          if (error) throw error;
        }
      }

      showToast(`Successfully scattered & imported data for ${bulkMonth}!`, "success");
      
      setBulkTouches("");
      setBulkData({});
      
      if (profile) {
        fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
        refreshAgencyOverview();
      }
    } catch (err: any) {
      console.error(err);
      showToast("Error saving historical data: " + err.message, "error");
    } finally {
      setIsImporting(false);
    }
  };

  const handleCsvUpload = async (file: File) => {
    if (!profile) return;
    setIsImporting(true);

    try {
      const text = await file.text();
      
      const parseCSVRow = (str: string): string[] => {
          const result: string[] = [];
          let inQuotes = false;
          let currentVal = '';
          for (let i = 0; i < str.length; i++) {
              const char = str[i];
              if (char === '"') {
                  inQuotes = !inQuotes;
              } else if (char === ',' && !inQuotes) {
                  result.push(currentVal.trim());
                  currentVal = '';
              } else {
                  currentVal += char;
              }
          }
          result.push(currentVal.trim());
          return result;
      };

      const parsedRows: string[][] = text.split(/\r?\n/).map(parseCSVRow);
      const dataRows = parsedRows.slice(1).filter((row: string[]) => row.length >= 5 && row.join('').trim() !== ''); 
      
      const policiesArray: any[] = [];

      // Some vendor exports (e.g. Digital Whiteboard) evenly split a household's total premium
      // across every vehicle, producing N completely identical rows (same customer, LOB, status,
      // date, AND premium) for an N-car household. Those rows are indistinguishable by content
      // alone, so instead we track how many times we've seen each exact fingerprint *within this
      // upload* and use that running count (occurrenceIndex) as the tie-breaker: the 1st, 2nd, 3rd,
      // etc. occurrence of an identical row is treated as a distinct car, not a repeat of the same
      // one. This map persists across the whole forEach below (not reset per row).
      const occurrenceMap = new Map<string, number>();

      dataRows.forEach((row: string[]) => {
        // 🚨 CRITICAL FIX: MAPPED MARKETING SOURCE COLUMN 🚨
        const [producerRaw, dateWrittenRaw, customerNameRaw, activityRaw, lobRaw, productRaw, premiumRaw, marketingRaw, issuedDateRaw, statusRaw] = row;
        
        const safeActivity = (activityRaw || '').toLowerCase();
        const safeStatus = (statusRaw || '').toLowerCase();

        // 🚨 CRITICAL FIX: OTHER ACTIVITIES FILTER 🚨
        // Some carrier exports label a bound sale as "Written" in the
        // Activity and/or Status column instead of "Application"/"Policy". Without explicitly
        // allowing that vocabulary here, those rows were being silently dropped before ever
        // reaching the status-mapping logic below - never becoming a policy at all. Some rows also
        // carry a valid "Issued"/"Bound" Status with a blank or generic Activity column, so those
        // two keywords are explicitly allowed here too (checked in both columns) - the row is only
        // ever dropped if NONE of these keywords appear anywhere in Activity or Status.
        const hasQualifyingKeyword = ['application', 'quote', 'policy', 'written', 'issued', 'bound'].some(
            kw => safeActivity.includes(kw) || safeStatus.includes(kw)
        );
        if (!hasQualifyingKeyword) {
            return; 
        }

        if (
            safeActivity.includes('renew') || safeStatus.includes('renew') ||
            safeActivity.includes('cancel') || safeStatus.includes('cancel') ||
            safeActivity.includes('endorse') || safeActivity.includes('change') || 
            safeActivity.includes('reinst') || safeActivity.includes('transfer')
        ) {
            return; 
        }

        let mappedUserId = profile.id; 
        let mappedOfficeId = profile.office_id;

        if (producerRaw && producerRaw.trim() !== '') {
           let parsedLast = "", parsedFirst = "";
           const parts = producerRaw.split(',');
           
           if (parts.length === 2) {
               parsedLast = parts[0].trim().toLowerCase();
               parsedFirst = parts[1].trim().toLowerCase();
           } else {
               const spaceParts = producerRaw.split(' ');
               parsedLast = spaceParts[0].trim().toLowerCase();
               parsedFirst = spaceParts.length > 1 ? spaceParts[1].trim().toLowerCase() : "";
           }

           const matchedTeamMember = team.find(t => {
            const dbFirst = (t.first_name || '').toLowerCase().trim();
            const dbLast = (t.last_name || '').toLowerCase().trim();
            const rawLower = producerRaw.toLowerCase();

            if (dbFirst === parsedFirst && dbLast === parsedLast) return true;
            if (dbFirst === parsedFirst && dbLast === '') return true;
            if (dbFirst && rawLower.includes(dbFirst)) return true;

            return false;
        });
           
           if (matchedTeamMember) {
               mappedUserId = matchedTeamMember.id;
               mappedOfficeId = matchedTeamMember.office_id;
           }
        }

        const cleanRawName = (customerNameRaw || '').trim().toLowerCase();

        let finalCustomerName = 'Historical Import';
        if (customerNameRaw && customerNameRaw.trim() !== '') {
          const cleanName = customerNameRaw.trim();
          if (cleanName.includes(',')) {
            const [last, first] = cleanName.split(',');
            const firstStr = (first || '').trim().split(' ')[0];
            const lastStr = (last || '').trim();
            if (firstStr && lastStr) {
                finalCustomerName = `${firstStr.charAt(0).toUpperCase() + firstStr.slice(1).toLowerCase()} ${lastStr.charAt(0).toUpperCase()}.`;
            }
          } else if (cleanName.includes(' ')) {
            const parts = cleanName.split(' ');
            const firstStr = (parts[0] || '').trim();
            const lastStr = (parts[parts.length - 1] || '').trim();
            if (firstStr && lastStr) {
                finalCustomerName = `${firstStr.charAt(0).toUpperCase() + firstStr.slice(1).toLowerCase()} ${lastStr.charAt(0).toUpperCase()}.`;
            }
          } else {
            finalCustomerName = cleanName.charAt(0).toUpperCase() + cleanName.slice(1).toLowerCase();
          }
        }

        const safePremiumString = premiumRaw || '0';
        const premium = Number(safePremiumString.replace(/[^0-9.-]+/g,"")) || 0;
        
        let finalStatus = 'bound';
        let isQuote = safeActivity.includes('quote') || safeStatus.includes('quote');
        
        if (isQuote) finalStatus = 'quoted';
        else if (safeStatus.includes('issued') || safeActivity.includes('issued')) finalStatus = 'issued';
        // Vocabulary lock-in: some carrier exports use "Written" as their
        // label for a bound sale, in either the Activity or Status column. That text - along with
        // "Bound"/"Application" - explicitly maps to Tallybound's internal 'bound' status so it
        // flows correctly through every downstream pipeline and YTD calculation that checks for it.
        else if (safeStatus.includes('written') || safeActivity.includes('written') || safeStatus.includes('bound') || safeActivity.includes('bound') || safeActivity.includes('application')) finalStatus = 'bound';

        const finalDateStr = (finalStatus === 'issued' && issuedDateRaw) ? issuedDateRaw.trim() : (dateWrittenRaw || '').trim();
        const safeDate = (parseImportedDate(finalDateStr) ?? new Date()).toISOString();

        // Parse the CSV's own "Written Date" / "Issued Date" columns independently so both
        // survive intact regardless of which one drove the collapsed logged_at above.
        const parsedWrittenDate = parseImportedDate(dateWrittenRaw)?.toISOString() ?? null;
        const parsedIssuedDate = parseImportedDate(issuedDateRaw)?.toISOString() ?? null;

        const rawLobText = `${lobRaw || ''} ${productRaw || ''}`.toLowerCase().trim();
        let productLine = "Auto"; 
        
        if (rawLobText.includes('comm') || rawLobText.includes('bop') || rawLobText.includes('bus') || rawLobText.includes('biz') || rawLobText.includes('commer') || rawLobText.includes('work')) {
            productLine = "Commercial";
        } else if (rawLobText.includes('life')) {
            productLine = "Life";
        } else if (rawLobText.includes('health') || rawLobText.includes('med') || rawLobText.includes('care')) {
            productLine = "Health";
        } else if (rawLobText.includes('auto') || rawLobText.includes('car') || rawLobText.includes('veh') || rawLobText.includes('pass') || rawLobText.includes('motor')) {
            productLine = "Auto"; 
        } else if (rawLobText.includes('fire') || rawLobText.includes('home') || rawLobText.includes('rent') || rawLobText.includes('dwel') || rawLobText.includes('condo') || rawLobText.includes('prop')) {
            productLine = "Fire"; 
        } else {
            productLine = (lobRaw || productRaw || 'Auto').trim();
        }

        // Multi-item households (e.g. 3 vehicles under one Auto policy, each logged as its own CSV
        // row) must NOT collapse into a single record just because they share the same customer +
        // parent line + producer. There's no policy/item number column in this export, so we lean
        // on every per-item signal the row actually gives us:
        //   1. itemDescriptor - the raw "Line of Business" + "Product" text (rawLobText above).
        //   2. premium - each vehicle/coverage on a household almost always carries its own
        //      distinct premium, even when the Product text itself is too generic (e.g. every car
        //      just says "Auto") to tell them apart on its own. This was the missing piece: after
        //      folding in itemDescriptor alone, Gross Auto Apps was still compressed (~312 vs a
        //      true 471), meaning the export's Product/LOB text is identical across a customer's
        //      vehicles and premium is the only remaining differentiator available in the export.
        // A single policy's own status-progression rows (quoted -> bound -> issued) describe the
        // same item, so their descriptor AND premium stay identical across rows and they still
        // correctly merge below; genuinely distinct items (different vehicles/coverages, and/or
        // different premiums) get their own entry instead of being squashed into one.
        const itemDescriptor = rawLobText;

        // Final tie-breaker for vendor exports (e.g. Digital Whiteboard) that evenly split a
        // household's total premium across every vehicle, producing N completely identical rows
        // (same customer, LOB, status, date, AND premium) for an N-car household. Since those rows
        // are indistinguishable by content, we count how many times this exact fingerprint has
        // already been seen in this upload; the resulting occurrenceIndex (0, 1, 2, 3, ...) is
        // folded into the identity key below so the 1st/2nd/3rd/... identical row is recognized as
        // its own distinct car instead of being merged into the first one.
        const rowKey = `${cleanRawName}-${productLine}-${finalStatus}-${premium}`;
        const occurrenceIndex = occurrenceMap.get(rowKey) || 0;
        occurrenceMap.set(rowKey, occurrenceIndex + 1);

        let matched = false;
        for (let existing of policiesArray) {
            if (existing.rawFullName === cleanRawName && existing.productLine === productLine && existing.mappedUserId === mappedUserId && existing.itemDescriptor === itemDescriptor && existing.premium === premium && existing.occurrenceIndex === occurrenceIndex) {
                // Any identity match (same customer + line + producer + item + premium +
                // occurrence) dedupes into the existing entry, regardless of row order in the CSV.
                // Rows can arrive out of chronological order (e.g. a "bound" row before its
                // "quoted" row, or a stray repeat of the same status), so we must not gate the
                // merge on "isProgression" - doing so previously left `matched` false for
                // same-status or regressive rows and silently created a duplicate policy entry for
                // every such row.
                matched = true;

                const statusRank: Record<string, number> = { 'quoted': 1, 'bound': 2, 'issued': 3 };
                if (statusRank[finalStatus] > statusRank[existing.status]) {
                    existing.status = finalStatus;
                    existing.loggedAt = safeDate;
                }
                // Written date is backfilled from whichever row first reports one; issued date only
                // becomes known once a row for this policy actually reports an issued status.
                if (!existing.writtenAt && parsedWrittenDate) existing.writtenAt = parsedWrittenDate;
                if (finalStatus === 'issued') existing.issuedAt = parsedIssuedDate || existing.issuedAt || safeDate;
                // Premium is now part of the identity key above (it always equals existing.premium
                // by the time we get here), so there's nothing left to reconcile on this field.
                if (isQuote || finalStatus === 'quoted') {
                    existing.hasQuote = true;
                }
                break;
            }
        }

        if (!matched) {
            policiesArray.push({
              mappedUserId,
              mappedOfficeId,
              rawFullName: cleanRawName,
              finalCustomerName,
              productLine,
              itemDescriptor,
              occurrenceIndex,
              premium,
              status: finalStatus,
              loggedAt: safeDate,
              // Left null when the CSV's own "Written Date" column is blank/invalid for this row,
              // so a later out-of-order row for the same policy can still backfill it above. The
              // safeDate fallback is only applied once, at write time below, if nothing ever fills it.
              writtenAt: parsedWrittenDate,
              issuedAt: finalStatus === 'issued' ? (parsedIssuedDate || safeDate) : null,
              hasQuote: isQuote
            });
        }
      });

      const policiesToLog: any[] = [];
      const activitiesToLog: any[] = []; 

      // `finalCustomerName` only ever lived in-memory for in-upload dedup/formatting above -
      // it must become a hash (never plaintext) before it's part of an insert payload. The
      // generic "Historical Import" fallback isn't a real identifier, so it's passed through as
      // "" (the batch RPC returns null for blanks) rather than hashing a meaningless placeholder
      // shared by every unmatched row. One round trip for the whole file, not one per row.
      // hashIdentifiersFull (not the plain hashIdentifiers) so bulk-imported identifiers also get
      // a partial/"contains" search index (client_identifier_trigrams) - not just the exact-match
      // hash. See utils/crypto.ts and supabase/migrations/20260827030000_add_blind_trigram_search.sql.
      const importIdentifiers = policiesArray.map((data) => (data.finalCustomerName && data.finalCustomerName !== 'Historical Import') ? data.finalCustomerName : '');
      const identifierHashes = await hashIdentifiersFull(importIdentifiers);
      // Encrypted alongside the hash/trigrams (never instead of - see utils/e2ee.ts) purely so
      // an Owner/Manager can later see the REAL name for a bulk-imported teammate's row instead
      // of the "Secure Customer" placeholder. One agency-key fetch for the whole file, not one
      // per row.
      const identifierCiphertexts = await encryptIdentifiersForAgency(importIdentifiers, profile.agency_id);

      policiesArray.forEach((data, idx) => {
         policiesToLog.push({
            agency_id: profile.agency_id,
            office_id: data.mappedOfficeId,
            user_id: data.mappedUserId,
            client_identifier_hash: identifierHashes[idx]?.hash ?? null,
            client_identifier_trigrams: identifierHashes[idx]?.trigrams ?? null,
            client_identifier_ciphertext: identifierCiphertexts[idx]?.ciphertext ?? null,
            client_identifier_iv: identifierCiphertexts[idx]?.iv ?? null,
            product_line: data.productLine, 
            premium_amount: data.premium,
            payment_cycle: 'monthly', 
            status: data.status, 
            logged_at: data.loggedAt,
            written_at: data.writtenAt || data.loggedAt,
            // Only stamp bound_at for rows the CSV already reports as bound/issued - a row still
            // sitting at 'quoted' hasn't been bound yet, so it should have no bind date at all.
            bound_at: (data.status === 'bound' || data.status === 'issued') ? (data.writtenAt || data.loggedAt) : null,
            issued_at: data.issuedAt
         });

         if (data.hasQuote) {
            activitiesToLog.push({
               agency_id: profile.agency_id,
               office_id: data.mappedOfficeId,
               user_id: data.mappedUserId,
               activity_type: 'quote',
               logged_at: data.loggedAt
            });
         }
      });

      const chunkArray = (arr: any[], size: number) => Array.from({ length: Math.ceil(arr.length / size) }, (v, i) => arr.slice(i * size, i * size + size));
      
      if (activitiesToLog.length > 0) {
          const actChunks = chunkArray(activitiesToLog, 500);
          for (const chunk of actChunks) {
            const { error } = await supabase.from('activities').insert(chunk);
            if (error) throw error;
          }
      }

      if (policiesToLog.length > 0) {
        const polChunks = chunkArray(policiesToLog, 500);
        for (const chunk of polChunks) {
          const { error } = await supabase.from('policies').insert(chunk);
          if (error) throw error;
        }
      }

      showToast(`Successfully imported ${policiesToLog.length} pure new business policies!`, "success");
      
      await fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
      await fetchPipeline(selectedProducer, profile.agency_id);
      await fetchLedgerData();
      await refreshAgencyOverview();

    } catch (err: any) {
      console.error(err);
      showToast("Failed to parse CSV. Make sure it matches your ECRM export format.", "error");
    } finally {
      setIsImporting(false);
    }
  };

  // Called by SettingsTab's "Manage Historical Data" -> HistoricalYtdEditor
  // after a successful save (onboarding YTD baseline, agency book-size/
  // targets, or a team member's temp password). This whole /dashboard view
  // is a client-rendered SPA fetched via supabase-js (see the architecture
  // note in app/actions/onboarding.ts) — there's no Next.js fetch/data cache
  // sitting in front of it, so router.refresh()/revalidatePath would be a
  // no-op here. The actual "propagate corrected numbers to the UI instantly"
  // mechanism is the same one every other mutation on this page already
  // uses: re-run the same fetchers that populated the dashboard in the first
  // place. See submitHistoricalData above for the identical pattern.
  const refreshAfterHistoricalEdit = () => {
    if (profile) {
      fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
      refreshAgencyOverview();
    }
  };

  // Called by Settings -> Annual Plan after "Push to Live": the deploy RPC just rewrote producers'
  // monthly_target_bound and this office's live targets server-side, so re-pull everything that reads them.
  const refreshAfterPlanDeploy = () => {
    if (!profile) return;
    fetchOffices(profile.agency_id);
    fetchTeam(profile.agency_id);
    refreshAfterHistoricalEdit();
  };

  const handleUpdateRole = async (memberId: string, newRole: string) => {
    try {
      const { error } = await supabase.from('profiles').update({ role: newRole }).eq('id', memberId);
      if (error) throw error;
      setTeam(prev => prev.map(m => m.id === memberId ? { ...m, role: newRole } : m));
      showToast(`Role successfully updated to ${newRole.toUpperCase()}!`, "success");
    } catch (error: any) { 
      console.error(error); 
      showToast("Failed to update role", "error"); 
    }
  };

  const handleSaveOfficeGoals = async (officeId: string, officeData: any) => {
    try {
      // Life PIF/lapse + AEC 2.0 (migration 20261201010000): only sent when the row has them, and dropped on a
      // database that doesn't have the columns yet so the rest of Branch Settings still saves.
      const aecV2Fields: Record<string, unknown> = {};
      for (const k of ['prior_pif_life', 'prev_month_lapse_life', 'ytd_lapse_cancel_life', 'aec_v2_config']) {
        if (officeData[k] !== undefined) aecV2Fields[k] = officeData[k];
      }
      const update = (extra: Record<string, unknown>) => supabase.from('offices').update({
        ...extra,
        annual_target_premium: officeData.annual_target_premium,
        annual_target_life_apps: officeData.annual_target_life_apps,
        annual_target_auto_apps: officeData.annual_target_auto_apps,
        annual_target_fire_apps: officeData.annual_target_fire_apps,
        annual_target_commercial_apps: officeData.annual_target_commercial_apps,
        annual_target_health_apps: officeData.annual_target_health_apps,
        
        base_comm_auto: officeData.base_comm_auto,
        base_comm_fire: officeData.base_comm_fire,
        base_comm_life: officeData.base_comm_life,
        base_comm_health: officeData.base_comm_health,
        
        book_size_auto: officeData.book_size_auto,
        book_size_fire: officeData.book_size_fire,
        book_size_commercial: officeData.book_size_commercial,
        book_size_life: officeData.book_size_life,
        book_size_health: officeData.book_size_health,
        
        prior_pif_auto: officeData.prior_pif_auto,
        prior_pif_fire: officeData.prior_pif_fire,
        prev_month_lapse_auto: officeData.prev_month_lapse_auto,
        prev_month_lapse_fire: officeData.prev_month_lapse_fire,
        
        ytd_lapse_cancel_rate: officeData.ytd_lapse_cancel_rate,
        ytd_lapse_cancel_auto: officeData.ytd_lapse_cancel_auto,
        ytd_lapse_cancel_fire: officeData.ytd_lapse_cancel_fire,
        ytd_lapse_cancel_commercial: officeData.ytd_lapse_cancel_commercial,
        ytd_lapse_cancel_health: officeData.ytd_lapse_cancel_health,
        
        current_vc_rate: officeData.current_vc_rate,
        vc_min_auto_gain: officeData.vc_min_auto_gain,
        vc_max_auto_gain: officeData.vc_max_auto_gain,
        vc_min_fire_gain: officeData.vc_min_fire_gain,
        vc_max_fire_gain: officeData.vc_max_fire_gain,
        vc_min_fs_comm: officeData.vc_min_fs_comm,
        vc_max_fs_comm: officeData.vc_max_fs_comm,

        team_bonus_active: officeData.team_bonus_active,
        team_bonus_metric: officeData.team_bonus_metric,
        team_bonus_target: officeData.team_bonus_target,
        team_bonus_reward: officeData.team_bonus_reward
      }).eq('id', officeId);

      let { error } = await update(aecV2Fields);
      let skippedNewFields = false;
      if (error && ['42703', 'PGRST204'].includes(error.code) && Object.keys(aecV2Fields).length > 0) {
        ({ error } = await update({}));
        skippedNewFields = !error;
      }

      if (error) throw error;
      if (skippedNewFields) {
        showToast("Office goals saved, but Life lapse and AEC 2.0 fields need migration 20261201010000 first.", "error");
      } else {
        showToast("Office goals saved successfully!", "success");
      }

      // Keep in-memory offices in sync so Enterprise book/renewal sums update immediately
      setOffices((prev: any[]) =>
        prev.map((o) => (o.id === officeId ? { ...o, ...officeData } : o))
      );
      
      if (profile) fetchOffices(profile.agency_id);
    } catch (error: any) {
      console.error(error);
      showToast("Failed to save office goals: " + error.message, "error");
    }
  };

  const handleSaveTeamTargets = async () => {
    // The agency-level save (production days, roam tiers, Corporate Targets toggles, etc.)
    // and the per-member profile saves (each team member's individual daily/weekly/monthly/
    // annual targets) are independent operations against independent tables. They used to run
    // sequentially inside one try block where a single `throw` on the agency update — e.g. a
    // schema-cache miss on a column whose migration script hadn't been run yet, see
    // scripts/add_corporate_targets_toggles.sql — would abort the whole function before the
    // `for` loop below ever ran, silently discarding every individual team member's edits with
    // no trace beyond a toast that's easy to miss. Now each half is isolated in its own
    // try/catch and BOTH always run, so a failure on one side can never swallow the other, and
    // the resulting toast tells you exactly which half (if any) failed.
    let agencyError: string | null = null;
    let memberErrors: string[] = [];

    if (agencySettings) {
      try {
        const { error: agencyErr } = await supabase.from('agencies').update({
          production_days_per_week: agencySettings.production_days_per_week,
          roam_lvl1_apps: agencySettings.roam_lvl1_apps,
          roam_lvl1_life_cred: agencySettings.roam_lvl1_life_cred,
          roam_lvl1_total_cred: agencySettings.roam_lvl1_total_cred,
          roam_lvl2_apps: agencySettings.roam_lvl2_apps,
          roam_lvl2_life_cred: agencySettings.roam_lvl2_life_cred,
          roam_lvl2_total_cred: agencySettings.roam_lvl2_total_cred,
          roam_lvl3_apps: agencySettings.roam_lvl3_apps,
          roam_lvl3_life_cred: agencySettings.roam_lvl3_life_cred,
          roam_lvl3_total_cred: agencySettings.roam_lvl3_total_cred,
          roam_exotic_apps: agencySettings.roam_exotic_apps,
          roam_exotic_life_cred: agencySettings.roam_exotic_life_cred,
          roam_exotic_total_cred: agencySettings.roam_exotic_total_cred,
          roam_exotic_plus_apps: agencySettings.roam_exotic_plus_apps,
          roam_exotic_plus_life_cred: agencySettings.roam_exotic_plus_life_cred,
          roam_exotic_plus_total_cred: agencySettings.roam_exotic_plus_total_cred,
          team_bonus_active: agencySettings.team_bonus_active,
          team_bonus_target: agencySettings.team_bonus_target,
          team_bonus_metric: agencySettings.team_bonus_metric,
          team_bonus_reward: agencySettings.team_bonus_reward,
          scoreboard_name: (agencySettings as any).scoreboard_name,
          custom_product_lines: agencySettings.custom_product_lines,
          custom_roles: agencySettings.custom_roles,
          vc_min_fs_comm: agencySettings.vc_min_fs_comm,
          vc_max_fs_comm: agencySettings.vc_max_fs_comm,
          timezone: agencySettings.timezone,
          stealth_mode_active: agencySettings.stealth_mode_active,
          pipeline_auto_archive_days: agencySettings.pipeline_auto_archive_days,
          daily_report_time: agencySettings.daily_report_time,
          celebration_threshold: agencySettings.celebration_threshold,
          default_leaderboard_metric: agencySettings.default_leaderboard_metric,
          // Corporate Targets (OBA carrier-agnostic compliance) - gates whether the VC and
          // Roam widgets render anywhere in the app. Requires
          // scripts/add_corporate_targets_toggles.sql to have been run against this database —
          // if that migration hasn't been applied yet, Supabase will reject this whole update
          // with a "column not found in schema cache" error (see the try/catch isolation note
          // above for why that no longer takes team member saves down with it).
          target_vc_active: agencySettings.target_vc_active,
          target_roam_active: agencySettings.target_roam_active,
          // Owner leaderboard visibility toggle (see supabase/migrations/*_add_owner_visible_on_leaderboards.sql).
          // When true, the whole team sees the Owner's isolated "Agency Owner" section on Agency
          // MTD (AgencyOverviewTab.tsx) and Weekly Rank (WeeklyRankTab.tsx). When false, only the
          // owner/admin themselves can see it (isOwnerLevelRole check in each tab).
          owner_visible_on_leaderboards: agencySettings.owner_visible_on_leaderboards
        }).eq('id', agencySettings.id);

        if (agencyErr) throw new Error(agencyErr.message);
      } catch (error: any) {
        console.error('[Save Team Targets] agency update failed', error);
        agencyError = error.message;
      }
    }

    // BUGFIX (data-loss): this used to unconditionally re-save EVERY team member's full set of
    // goals/salary/role/office/comp-plan fields on every single call to this function - including
    // when the owner had only touched an unrelated agency-level toggle (Corporate Targets, Global
    // Settings, etc.) and never opened a single member's edit panel. Since `team` is only ever
    // fetched once per page load (fetchTeam, called from fetchProfile), any member whose row had
    // been updated elsewhere since that fetch (another admin's browser tab, the onboarding wizard,
    // a comp-plan reassignment, etc.) would have their newer DB values silently clobbered back to
    // this owner's stale in-memory snapshot the moment they saved ANYTHING on this page - reading
    // to the "wiped back to old/default values" symptom.
    //
    // Fix: diff each member's relevant fields against teamBaselineRef (the exact data returned by
    // the last fetchTeam call) and only send a profiles update for members that actually changed
    // in THIS browser session. A member nobody touched is never written to at all, so their
    // current DB row - whatever it is - is always explicitly preserved.
    const PROFILE_TARGET_FIELDS = [
      'role', 'office_id', 'comp_plan_id', 'is_floater', 'on_vacation', 'is_manual_goals',
      'daily_target_touchpoints', 'daily_target_quotes', 'daily_target_bound',
      'weekly_target_touchpoints', 'weekly_target_quotes', 'weekly_target_bound',
      'monthly_target_bound', 'monthly_target_premium',
      'annual_target_life_apps', 'annual_target_life_premium',
      'monthly_base_salary',
    ] as const;

    const baselineById = new Map((teamBaselineRef.current || []).map((m: any) => [m.id, m]));
    const normalize = (v: any) => (v === undefined ? null : v);
    const dirtyMembers = team.filter((member: any) => {
      const baseline = baselineById.get(member.id);
      // No baseline on record (e.g. a brand-new member added this session, before any fetchTeam
      // has run since) - save it to be safe rather than silently dropping a real new hire's setup.
      if (!baseline) return true;
      return PROFILE_TARGET_FIELDS.some(field => {
        const current = normalize((member as any)[field]);
        const original = normalize((baseline as any)[field]);
        // comp_plan_id treats '' and null as equivalent (see the `=== '' ? null` normalization
        // already applied at write-time below).
        if (field === 'comp_plan_id') return (current || null) !== (original || null);
        return current !== original;
      });
    });

    // Sanitize every count/goal field to a whole number before it ever reaches Postgres.
    // daily_target_touchpoints/quotes/bound, weekly_target_touchpoints/quotes/bound,
    // monthly_target_bound/premium, and annual_target_life_apps/premium are ALL `integer`
    // columns (confirmed live against the DB - none of them are numeric/decimal). None of them
    // are conceptually fractional either (you can't log "1.8 touches" or target "1.8 apps/day"),
    // so a decimal reaching this payload is always unintentional input, not a real use case to
    // preserve - e.g. someone typing "1.8" into a plain <input type="number"> Daily/Weekly/Monthly
    // goal field (those have no `step` restriction, so browsers happily accept a decimal point)
    // used to reach Supabase as a raw float/string and blow up the whole per-member save with
    // "invalid input syntax for type integer" - taking every OTHER field for that member down
    // with it in the same failed request. Math.round(Number(...)) keeps the UI free to accept
    // whatever a manager types, while guaranteeing what's actually sent is always a clean integer.
    // monthly_base_salary is deliberately excluded - it's a genuine `numeric` column (confirmed
    // live) meant to support fractional dollars (e.g. $3,500.50/mo), so it's only coerced to a
    // number, never rounded.
    const toInt = (v: any) => Math.round(Number(v) || 0);

    await Promise.all(dirtyMembers.map(async (member: any) => {
      const m: any = member;
      try {
        const { error: profileErr } = await (supabase.from('profiles') as any).update({
            role: m.role,
            office_id: m.office_id,
            comp_plan_id: m.comp_plan_id === '' ? null : m.comp_plan_id,
            is_floater: m.is_floater,
            on_vacation: m.on_vacation ?? false,
            // Goal mode. The daily_/weekly_target_* values written just below are ALWAYS whatever is
            // in `team` for this member, and Settings keeps that in lockstep with the mode: with
            // is_manual_goals = true they are the owner's hand-typed numbers (the reverse math never
            // touches them); with false they are the Monthly-App-Target-derived numbers. So one
            // write path stores the right values for both modes. Only sent when the column exists
            // on the fetched row (or is being turned on), so an un-migrated DB can't make every
            // team save fail on an unknown column.
            ...((('is_manual_goals' in (baselineById.get(m.id) || {})) || m.is_manual_goals) ? { is_manual_goals: !!m.is_manual_goals } : {}),
            daily_target_touchpoints: toInt(m.daily_target_touchpoints),
            daily_target_quotes: toInt(m.daily_target_quotes),
            daily_target_bound: toInt(m.daily_target_bound),
            weekly_target_touchpoints: toInt(m.weekly_target_touchpoints),
            weekly_target_quotes: toInt(m.weekly_target_quotes),
            weekly_target_bound: toInt(m.weekly_target_bound),
            monthly_target_bound: toInt(m.monthly_target_bound),
            monthly_target_premium: toInt(m.monthly_target_premium),
            // Life goals are annual-only now — monthly_target_life_apps/premium dropped
            // (scripts/drop_profile_monthly_life_goals.sql). annual_target_life_* is what
            // every pacing consumer actually reads; a monthly pace is derived from it
            // on-demand (annual / 12) wherever one's needed, never stored separately.
            annual_target_life_apps: toInt(m.annual_target_life_apps),
            annual_target_life_premium: toInt(m.annual_target_life_premium),
            monthly_base_salary: Number(m.monthly_base_salary) || 0
        }).eq('id', m.id);

        if (profileErr) throw new Error(profileErr.message);
      } catch (error: any) {
        console.error(`[Save Team Targets] profile update failed for ${m.first_name} ${m.last_name} (${m.id})`, error);
        memberErrors.push(`${m.first_name} ${m.last_name}: ${error.message}`);
      }
    }));

    // Re-sync `team` (and its baseline) straight from the DB after any writes actually happened,
    // so the baseline never drifts stale across repeated saves within the same Settings session.
    if (dirtyMembers.length > 0 && profile?.agency_id) {
      await fetchTeam(profile.agency_id);
    }

    if (!agencyError && memberErrors.length === 0) {
      showToast("Agency Targets & Permissions updated successfully!");
    } else if (agencyError && memberErrors.length === 0) {
      showToast(`Team member targets saved, but Agency Settings failed: ${agencyError}`, "error");
    } else if (!agencyError && memberErrors.length > 0) {
      showToast(`Agency Settings saved, but ${memberErrors.length} team member(s) failed: ${memberErrors.join('; ')}`, "error");
    } else {
      showToast(`Save Failed — Agency Settings: ${agencyError}. Team members: ${memberErrors.join('; ')}`, "error");
    }
  };

  // boundOrigin ('call' | 'text' | 'inbound_other') is how this deal closed - passed by the quick
  // quoted -> bound/issued paths (Pipeline inline row, Life tab), which skip LogActivityModal, so
  // bound_origin is captured here exactly like the modal's own Bound submit does.
  // contactMethod: the one-tap override on a quote -> bound conversion. Omitted = the quote's own
  // saved contact_method stays on the row (carry-forward).
  // statusOpts (Commissions audit controls): an explicit issue day for 'issued', and Withdrawn vs.
  // Declined for a 'not_taken' close. Date rules live in utils/policyStatus.ts. Resolves true on success.
  const updatePolicyStatus = async (policyId: string, newStatus: string, finalPremium?: number, notes?: string, boundOrigin?: string, contactMethod?: ContactMethod | null, statusOpts?: PolicyStatusOptions): Promise<boolean> => {
    if (!profile) return false;
    try {
      const { data: existing } = await supabase.from('policies').select('status, bound_at, issued_at, user_id').eq('id', policyId).maybeSingle();
      const updateData: any = buildPolicyStatusUpdate(existing, newStatus, statusOpts);
      // Only ever written on the quoted -> not_sold transition (see the inline notes prompt in
      // components/DashboardTab.tsx) - a short "why didn't they buy" note that flows straight into
      // the seeded Sparring Ring context if the producer hits "Send to Coaching" (see
      // sendNotSoldDealToSparring below).
      if (newStatus === 'not_sold' && notes !== undefined) updateData.notes = notes || null;
      if (finalPremium !== undefined && finalPremium !== null) updateData.premium_amount = finalPremium;
      if (boundOrigin && (newStatus === 'bound' || newStatus === 'issued')) updateData.bound_origin = boundOrigin;
      if (contactMethod && (newStatus === 'bound' || newStatus === 'issued')) updateData.contact_method = contactMethod;

      const { error: updateErr } = await writeWithContactFallback((strip) => supabase.from('policies').update(contactPayload(updateData, strip)).eq('id', policyId));
      if (updateErr) throw updateErr;
      showToast(`Policy marked as ${policyStatusToastLabel(newStatus, statusOpts?.closedReason)}!`);
      const becameProduction = (newStatus === 'bound' || newStatus === 'issued') && existing && existing.status !== 'bound' && existing.status !== 'issued';
      if (becameProduction && existing.user_id) showBindEstimate(existing.user_id, [policyId]);
      
      fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
      fetchPipeline(selectedProducer, profile.agency_id);
      refreshAgencyOverview();
      return true;
    } catch (error: any) {
      console.error(error);
      if (error?.code !== DEMO_READ_ONLY_CODE) showToast("Error updating policy: " + error.message, "error");
      return false;
    }
  };

  // One-shot "seed" for the Coaching tab's Sparring Ring, set by DashboardTab's "Send to
  // Coaching" button ONLY for a `not_sold` deal (see onSendToSparring prop below) and consumed
  // (cleared back to null) by CoachingTab the moment it hands it off to SparringRing, so
  // navigating away and back to Coaching afterwards doesn't keep re-triggering a fresh session.
  const [pendingSparringSeed, setPendingSparringSeed] = useState<{ productLine: string; premiumAmount: number; notes: string | null } | null>(null);

  // Coaching Insights' "Adjust Goals" modal (components/coaching/AdjustGoalsModal.tsx) saves through
  // here. Writes the producer's goal columns, then re-reads `team` via fetchTeam - which also refreshes
  // teamBaselineRef, so a later Settings save doesn't see this change as a stale diff - so every
  // consumer of `team` (Scoreboard, Weekly Rank, Settings) reflects it immediately, no reload.
  const saveProducerGoals = async (producerId: string, fields: Record<string, any>) => {
    const { error } = await (supabase.from('profiles') as any).update(fields).eq('id', producerId);
    if (error) throw new Error(error.message);
    if (profile?.agency_id) await fetchTeam(profile.agency_id);
    // The signed-in user's own row lives in `profile` as well as `team` - keep them in step.
    setProfile((prev: any) => (prev && prev.id === producerId ? { ...prev, ...fields } : prev));
  };

  const sendNotSoldDealToSparring = (pol: Policy) => {
    setPendingSparringSeed({ productLine: pol.product_line, premiumAmount: pol.premium_amount, notes: pol.notes ?? null });
    setActiveTab('coaching');
  };

  // Opens the shared LogActivityModal (components/dashboard/LogActivityModal.tsx) for this tab.
  // `initialDate` lets startBackdatedEntry below seed a non-today date without this page needing
  // to reach into the modal's own internal state (it owns logDate itself now).
  const openLogModal = (type: LoggingType, initialDate?: string) => {
    setLoggingType(type);
    setLogModalInitialDate(initialDate || todayDateStr());
    setIsLoggingModalOpen(true);
  };

  // Fires once LogActivityModal has finished writing to Supabase - this tab's own job is just to
  // refresh whatever derived state (stats, pipeline, agency overview) depends on the new row(s).
  const handleLogActivitySuccess = (message: string) => {
    if (!profile) return;
    showToast(message);
    setIsLoggingModalOpen(false);
    fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    fetchPipeline(selectedProducer, profile.agency_id);
    refreshAgencyOverview();
  };

  // "Estimated Commission Earned on Issue" after a bind (utils/bindCommissionEstimate.ts). Shown only
  // in this browser - the agency-wide Realtime celebration never carries a commission figure.
  const [bindEstimate, setBindEstimate] = useState<BindEstimateResult | null>(null);
  const bindEstimateSeqRef = useRef(0);
  const showBindEstimate = (creditUserId: string, policyIds: string[]) => {
    if (!profile?.agency_id || policyIds.length === 0) return;
    const seq = ++bindEstimateSeqRef.current;
    const producer = creditUserId === profile.id ? profile : team.find(t => t.id === creditUserId);
    loadBindCommissionEstimate(supabase, {
      agencyId: profile.agency_id, creditUserId, policyIds,
      viewer: { id: profile.id, role: profile.role }, viewerCanViewTeamComm: Boolean(canViewTeamComm), producerRole: producer?.role,
    })
      .then((res) => { if (seq === bindEstimateSeqRef.current) setBindEstimate('skip' in res ? null : res); })
      .catch((err) => console.error('[Dashboard] bind commission estimate failed', err));
  };

  // `method` defaults to 'call' and is normalized (anything but 'text' -> 'call') so a stray click
  // event passed as the first argument can never write garbage. Both methods are stored as the same
  // activity_type = 'touchpoint', so Total Touches / targets / streaks / rank all keep counting them
  // together; communication_method only drives the Call vs. Text breakdown (NULL = legacy = Call).
  // Teammates this user may credit (empty unless peer logging applies to them).
  const peerCreditOptions = useMemo(
    () => (canLogForOthers(profile, agencySettings) ? peerRecipients(team, profile) : []),
    [profile, agencySettings, team]
  );
  // Scheduled IPS Appt: only owners/managers may book on a teammate's behalf (ips_appointments RLS).
  const ipsApptCreditOptions = useMemo(
    () => (canManageAgencyRows(profile, agencySettings) ? peerRecipients(team, profile) : []),
    [profile, agencySettings, team]
  );
  // `forUserId` must be a string id: the one-tap loggers are also passed straight to onClick, so a click
  // event can land here. Anything not in peerCreditOptions falls back to the signed-in user.
  const resolveLogTarget = (forUserId?: unknown) => {
    const requested = typeof forUserId === 'string' ? forUserId : logForUserId;
    const member = requested && requested !== profile?.id ? peerCreditOptions.find(m => m.id === requested) : undefined;
    return member
      ? { userId: member.id, officeId: member.office_id || profile!.office_id, label: ` for ${memberName(member)}`, peer: true }
      : { userId: profile!.id, officeId: profile!.office_id, label: '', peer: false };
  };
  // A teammate's row isn't in this view's optimistic counters, so refetch instead.
  const refreshAfterPeerLog = () => {
    if (!profile) return;
    fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
    refreshAgencyOverview();
  };

  const logTouchpoint = async (method: 'call' | 'text' = 'call', forUserId?: string) => {
    if (!profile) return;
    const communicationMethod: 'call' | 'text' = method === 'text' ? 'text' : 'call';
    const target = resolveLogTarget(forUserId);
    
    const { error } = await supabase.from('activities').insert([{ 
      activity_type: 'touchpoint', 
      communication_method: communicationMethod,
      agency_id: profile.agency_id, 
      office_id: target.officeId,
      user_id: target.userId,
      logged_at: new Date().toISOString() 
    }]);
    
    if (error) { console.error("Database Error:", error); showToast("Cloud Sync Failed", "error"); return; }

    const isText = communicationMethod === 'text';
    if (target.peer) { showToast(`${isText ? "+1 Text" : "+1 Call"}${target.label}!`); refreshAfterPeerLog(); return; }
    setStats(prev => ({
      ...prev,
      todayTouches: prev.todayTouches + 1,
      weekTouches: prev.weekTouches + 1,
      monthTouches: prev.monthTouches + 1,
      todayTexts: prev.todayTexts + (isText ? 1 : 0),
      weekTexts: prev.weekTexts + (isText ? 1 : 0),
      monthTexts: prev.monthTexts + (isText ? 1 : 0),
    }));
    setChartData(prev => {
      if (!prev || prev.length < 7) return prev; 
      const newChart = [...prev];
      newChart[6] = { ...newChart[6], Touches: newChart[6].Touches + 1 };
      return newChart;
    });
    showToast(isText ? "+1 Text!" : "+1 Call!");
    refreshAgencyOverview();
  };

  // Inbound calls are logged as their own activity_type so Outbound touches (the "Touches" KPI/target/
  // streak) never get diluted by calls the producer didn't generate. Deliberately does NOT touch the
  // 7-day trend chart's Touches series, which stays Outbound-only to match the Agency MTD page.
  const logInboundCall = async (forUserId?: unknown) => {
    if (!profile) return;
    const target = resolveLogTarget(forUserId);

    const { error } = await supabase.from('activities').insert([{ 
      activity_type: 'inbound_call', 
      agency_id: profile.agency_id, 
      office_id: target.officeId,
      user_id: target.userId,
      logged_at: new Date().toISOString() 
    }]);

    if (error) { console.error("Database Error:", error); showToast("Cloud Sync Failed", "error"); return; }
    if (target.peer) { showToast(`+1 Inbound Call${target.label}!`); refreshAfterPeerLog(); return; }

    setStats(prev => ({ ...prev, todayInbound: prev.todayInbound + 1, monthInbound: prev.monthInbound + 1 }));
    showToast("+1 Inbound Call!");
    refreshAgencyOverview();
  };

  // A "Contact" = a successful connection (two-way conversation, answered call, replied text). Its
  // own activity_type so it's a distinct funnel stage between Touches and Quotes: it never inflates
  // Touches / the Touches target / streaks / Touch-to-Contact ratios, which all key off 'touchpoint'.
  // Like logInboundCall it deliberately doesn't touch the 7-day chart's Touches series.
  const logContact = async (forUserId?: unknown) => {
    if (!profile) return;
    const target = resolveLogTarget(forUserId);

    const { error } = await supabase.from('activities').insert([{
      activity_type: 'contact',
      agency_id: profile.agency_id,
      office_id: target.officeId,
      user_id: target.userId,
      logged_at: new Date().toISOString()
    }]);

    if (error) { console.error("Database Error:", error); showToast("Cloud Sync Failed", "error"); return; }
    if (target.peer) { showToast(`🗣️ +1 Convo${target.label}!`); refreshAfterPeerLog(); return; }

    setStats(prev => ({ ...prev, todayContacts: prev.todayContacts + 1, weekContacts: prev.weekContacts + 1, monthContacts: prev.monthContacts + 1 }));
    showToast("🗣️ +1 Convo!");
    refreshAgencyOverview();
  };

  // Relays "inbound"/"outbound" taps from the /logger pop-out window (see app/logger/page.tsx +
  // utils/loggerBridge.ts) into this exact same tab's own logInboundCall/logTouchpoint - those two
  // are instant one-tap counters with no form, so there's no reason for the pop-out not to relay
  // them here. Quote/Bound are NOT relayed anymore - the pop-out now renders its own local copy of
  // LogActivityModal and submits independently (it has its own Supabase session/data fetch - see
  // app/logger/page.tsx), so instead it pings this tab with "dataChanged" once it's done, and this
  // tab just refetches its own stats/pipeline to pick up whatever the pop-out just wrote.
  useEffect(() => {
    const handleLoggerMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || !profile) return;
      if (isLoggerDataChangedMessage(event.data)) {
        fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
        fetchPipeline(selectedProducer, profile.agency_id);
        refreshAgencyOverview();
        return;
      }
      if (!isLoggerMessage(event.data)) return;
      // The pop-out picks its own "Credit To"; a message without one (older pop-out) logs for this user.
      const forUserId = event.data.userId || profile.id;
      switch (event.data.action) {
        case 'inbound': logInboundCall(forUserId); break;
        case 'contact': logContact(forUserId); break;
        // 'outbound' is the pre-split generic action (e.g. a pop-out window still open from before
        // this deploy) - treated as a Call, matching how legacy touches are interpreted.
        case 'outbound':
        case 'outbound_call': logTouchpoint('call', forUserId); break;
        case 'outbound_text': logTouchpoint('text', forUserId); break;
      }
    };
    window.addEventListener('message', handleLoggerMessage);
    return () => window.removeEventListener('message', handleLoggerMessage);
  }, [profile, logInboundCall, logTouchpoint, logContact, selectedProducer, agencySettings]);

  // "Log Past Data" - opens the date-picker modal below; the actual quote/bound entry itself
  // then reuses the full openLogModal form (product line, premium, payment cycle) so historical
  // production is captured with the same rigor as same-day entries.
  const openBackdateModal = () => {
    setBackdateDate(todayDateStr());
    setIsBackdateModalOpen(true);
  };

  // Hands off from the lightweight date-picker to the full Quote/Bound (or, for Service-role
  // users, Complex Resolution/Cross-Sell — see LogActivityModal) form, pre-dating it to the chosen
  // backdateDate so the modal's `logged_at`/`written_at`/`bound_at` timestamps (and therefore the
  // activities + policies rows it writes) all land on that historical day.
  const startBackdatedEntry = (type: LoggingType) => {
    setIsBackdateModalOpen(false);
    openLogModal(type, backdateDate);
  };

  // "Pivot" / "Ask for Review" - PivotModal/AskForReviewModal own their own submit logic (identifier
  // hashing/encryption + the `activities` insert itself); this tab's job is just opening them and,
  // once one succeeds, refreshing the stats the new Scoreboard tile and Reports page read (no
  // pipeline/agency-overview refetch needed - unlike Quote/Bound/Complex Resolution, neither writes
  // a `policies` row, so nothing there ever changes).
  const openPivotModal = () => setIsPivotModalOpen(true);
  const openReviewModal = () => setIsReviewModalOpen(true);
  const openIpsApptModal = () => setIsIpsApptModalOpen(true);
  const handleIpsApptSuccess = (message: string) => {
    showToast(message);
    setIsIpsApptModalOpen(false);
  };
  const handlePivotReviewSuccess = (message: string) => {
    if (!profile) return;
    showToast(message);
    setIsPivotModalOpen(false);
    setIsReviewModalOpen(false);
    fetchDashboardData(selectedProducer, profile.agency_id, agencySettings);
  };
  
  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    setAuthError("");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        // Must land on the standalone /reset-password catcher (same as app/page.tsx): /dashboard is
        // proxy-gated, so a recovery link that lands there is bounced to "/" before it can be redeemed.
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      showToast("Recovery email sent! Check your inbox.", "success");
      setAuthMode('login');
    } catch (err: any) {
      setAuthError(err.message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    setAuthError("");
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      showToast("Password updated successfully! You are now logged in.", "success");
      window.history.replaceState(null, '', window.location.pathname);
      setAuthMode('login');
      const { data: { user } } = await supabase.auth.getUser();
      if (user) fetchProfile(user.id);
    } catch (err: any) {
      setAuthError(err.message);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    setAuthError("");
    try {
      if (authMode === 'register_owner') {
        const { data: authData, error: authError } = await supabase.auth.signUp({ email, password });
        if (authError) throw authError;
        
        if (authData.user) {
          const { error: rpcError } = await supabase.rpc('register_agency_owner', {
            target_user_id: authData.user.id,
            new_first_name: firstName,
            new_last_name: lastName,
            new_agency_name: agencyName
          });

          if (rpcError) {
              showToast("Setup Error: " + rpcError.message, "error");
              throw new Error("Server Bypass Failed: " + rpcError.message);
          }
          
          await fetchProfile(authData.user.id);
          showToast("Agency registered successfully!");
        }
      } else if (authMode === 'register_producer') {
        const { data: authData, error: authError } = await supabase.auth.signUp({ email, password });
        if (authError) throw authError;
        
        if (authData.user) {
          const cleanInviteCode = inviteCode.trim();
          
          const { error: rpcError } = await supabase.rpc('register_agency_producer', {
            target_user_id: authData.user.id,
            target_agency_id: cleanInviteCode,
            new_first_name: firstName,
            new_last_name: lastName
          });

          if (rpcError) {
              showToast("Setup Error: " + rpcError.message, "error");
              throw new Error("Server Bypass Failed: " + rpcError.message);
          }

          await fetchProfile(authData.user.id);
          showToast("Joined agency successfully!");
        }
      } else {
        const { data: authData, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        
        if (authData.user) {
          await fetchProfile(authData.user.id);
        }
      }
    } catch (err: any) { 
      setAuthError(err.message); 
    } finally { 
      setIsLoggingIn(false); 
    }
  };

  // NOTE: this was previously a literal no-op stub (`async (member: any) => {}`)
  // with no Server Action, no API route, and no OPENAI_API_KEY anywhere in the
  // codebase — `git log -S` on the stub confirms zero prior working version to
  // restore. This is a net-new implementation (see app/actions/coaching.ts).
  // `mode` is the per-producer YTD/Last-30-Days toggle from AgencyOverviewTab's
  // local state — everything else the prompt needs (goalCommission, member's
  // MTD stats) is already in scope here, so we reuse it rather than
  // recomputing a second, potentially-drifted copy of the same numbers.
  const generateCoachingInsight = async (member: any, mode: 'ytd' | 'mtd' = 'mtd') => {
    if (!member?.id || isGeneratingAi[member.id]) return;

    setIsGeneratingAi(prev => ({ ...prev, [member.id]: true }));

    try {
      const { data: { session: liveSession } } = await supabase.auth.getSession();
      const accessToken = liveSession?.access_token;
      if (!accessToken) {
        showToast("Your session expired — please refresh and try again.", "error");
        return;
      }

      const activeWhatIf = member.whatIf?.[mode];
      const requiredTouches = activeWhatIf?.reqTouches ?? member.reqTouches ?? 0;
      const requiredQuotes = activeWhatIf?.reqQuotes ?? member.reqQuotes ?? 0;
      const requiredApps = activeWhatIf?.reqApps ?? member.reqApps ?? 0;

      const payload: CoachingInsightPayload = {
        accessToken,
        producerName: `${member.first_name || ""} ${member.last_name || ""}`.trim() || "This producer",
        role: member.role || "producer",
        mode,
        goalCommission: whatIfCommission || 0,
        currentTouches: member.monthTouches || 0,
        currentQuotes: member.monthQuotes || 0,
        currentApps: member.monthBound || 0,
        currentPremium: member.monthPremium || 0,
        closeRate: member.closeRate || 0,
        quoteRate: activeWhatIf?.quoteRate ?? null,
        commissionPerApp: activeWhatIf?.commissionPerApp ?? null,
        requiredTouches,
        requiredQuotes,
        requiredApps,
        linesBreakdown: member.linesBreakdown,
      };

      const result = await generateCoachingInsightAction(payload);

      if (!result.success || !result.insight) {
        showToast(result.error || "Failed to generate coaching insight.", "error");
        return;
      }

      setAiInsights(prev => ({ ...prev, [member.id]: result.insight! }));
    } catch (err: any) {
      console.error("[generateCoachingInsight] failed", err);
      showToast(err?.message || "Failed to generate coaching insight.", "error");
    } finally {
      setIsGeneratingAi(prev => ({ ...prev, [member.id]: false }));
    }
  };

  // --- DYNAMIC RBAC LOGIC FOR UI & DATA RENDERING ---
  const userRoleConfig = agencySettings?.custom_roles?.find((r: any) => r.id === profile?.role);
  
  const canViewAgencyDash = userRoleConfig?.permissions?.view_agency_dash ?? isManagerLevelRole(profile?.role);
  // Bookkeeper needs the Agency Payroll view even though it isn't a
  // manager-level role - mirrors the same OR added in app/dashboard/layout.tsx
  // and components/CommissionTab.tsx; keep all three in sync.
  const isBookkeeper = profile?.role === 'bookkeeper';
  const canViewTeamComm = userRoleConfig?.permissions?.view_team_comm ?? (isManagerLevelRole(profile?.role) || isBookkeeper);
  const canManageSettings = userRoleConfig?.permissions?.manage_settings ?? isOwnerLevelRole(profile?.role);
  // Strictly the literal agency owner (no custom_roles override, no 'admin'
  // carve-out) — gates the "Agent Dashboard" tab. See
  // components/AgentDashboardTab.tsx's header comment for why this is
  // deliberately narrower than canManageSettings/isOwnerLevelRole.
  const isStrictOwner = profile?.role === 'owner';
  // IPS Production: owner/admin or a flagged Registered Rep only. No custom_roles override - this is a
  // securities-licensing gate mirrored 1:1 by the ips_* RLS (user_has_ips_access), not a UI preference.
  const ipsLicensing = useMemo(() => resolveIpsLicensing(agencySettings), [agencySettings]);
  const canViewIps = canAccessIps(profile) && ipsLicensing.productionUnlocked;

  const canViewWeeklyRank = userRoleConfig?.permissions?.view_weekly_rank ?? canViewAgencyDash;
  const canViewAgencyMtd = userRoleConfig?.permissions?.view_agency_mtd ?? canViewAgencyDash;
  const canViewLifeModule = userRoleConfig?.permissions?.view_life_module ?? canViewAgencyDash;
  const canViewReports = userRoleConfig?.permissions?.view_reports ?? isManagerLevelRole(profile?.role);
  const agencyScope = agencyFeedScope(profile?.role, userRoleConfig?.permissions);

  // Manager-level roles load the agency feed in fetchProfile. A role granted Agency MTD / Weekly Rank /
  // Life loads it once agencySettings.custom_roles resolves, and drops it if the grant is revoked.
  const aggregateFeedAgencyRef = useRef<string | null>(null);
  useEffect(() => {
    const agencyId = profile?.agency_id;
    if (!agencyId || !agencySettings) return;
    if (agencyScope !== 'aggregate') {
      if (agencyScope === null && aggregateFeedAgencyRef.current) {
        aggregateFeedAgencyRef.current = null;
        setAgencyActivities([]);
        setAgencyPolicies([]);
        setAgencyOverviewLoaded(false);
      }
      return;
    }
    if (aggregateFeedAgencyRef.current === agencyId) return;
    aggregateFeedAgencyRef.current = agencyId;
    fetchAgencyOverview(agencyId, undefined, 'aggregate');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.agency_id, agencySettings, agencyScope]);

  useEffect(() => {
    if (!profile?.agency_id || !AGENCY_FEED_TABS.has(activeTab) || !agencyFeedStaleRef.current) return;
    fetchAgencyOverview(profile.agency_id, overviewMonth);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // agencies.owner_visible_on_leaderboards is read once at boot, but the Owner can flip it any time.
  // Teammates re-read just that column when they open a tab that shows the Owner row (at most once a
  // minute; the boot load counts as the first read) and merge it only if it changed.
  const ownerFlagReadAtRef = useRef(0);
  const agencySettingsLoaded = Boolean(agencySettings);
  useEffect(() => {
    const agencyId = profile?.agency_id;
    if (!agencyId || !agencySettingsLoaded || isOwnerLevelRole(profile?.role)) return;
    if (ownerFlagReadAtRef.current === 0) { ownerFlagReadAtRef.current = Date.now(); return; }
    if (!OWNER_ROW_TABS.has(activeTab) || Date.now() - ownerFlagReadAtRef.current < OWNER_FLAG_REREAD_MS) return;
    ownerFlagReadAtRef.current = Date.now();
    supabase.from('agencies').select('owner_visible_on_leaderboards').eq('id', agencyId).maybeSingle().then(({ data, error }) => {
      if (error || !data) return;
      const next = data.owner_visible_on_leaderboards === true;
      setAgencySettings((prev: any) => (prev && (prev.owner_visible_on_leaderboards === true) !== next ? { ...prev, owner_visible_on_leaderboards: next } : prev));
    });
  }, [activeTab, profile?.agency_id, profile?.role, agencySettingsLoaded]);

  // Teammates' comp plans (tiers, rates) are only ever loaded with team-commission access; everyone else
  // gets just their own row (RLS comp_plans_select_scoped enforces the same). Waits for agencySettings
  // because custom_roles can grant or revoke view_team_comm.
  useEffect(() => {
    const agencyId = profile?.agency_id;
    if (!agencyId || (!agencySettingsLoaded && !agencySettingsFailed)) return;
    const scope = compPlanFetchScope({ canViewTeamComm, compPlanId: profile?.comp_plan_id });
    let cancelled = false;
    (async () => {
      let rows: CompPlan[] | null = [];
      if (scope.kind !== 'none') {
        let query = supabase.from('comp_plans').select('*').eq('agency_id', agencyId);
        if (scope.kind === 'own') query = query.eq('id', scope.planId);
        const { data, error } = await query.order('created_at', { ascending: true });
        console.log('[Settings] fetchCompPlans', { agencyId, scope: scope.kind, error, count: data?.length ?? 0 });
        if (error) console.error('[Settings] fetchCompPlans failed', error);
        rows = data;
      }
      if (cancelled) return;
      if (rows) setCompPlans(rows);
      // Settled regardless of success/empty/error, so `compPlansLoaded` reliably means
      // "safe to trust compPlans.length now" instead of spinning forever on a failed request.
      setCompPlansLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [profile?.agency_id, profile?.comp_plan_id, canViewTeamComm, agencySettingsLoaded, agencySettingsFailed, compPlansReload]);

  // Powers Settings -> Conversion Metrics (see SettingsTab.tsx). Reuses the same
  // agency-wide YTD `agencyPolicies` fetch that feeds Agency MTD (fetchAgencyOverview)
  // instead of issuing a dedicated query - same trade-off as that tab: if an owner has
  // browsed Agency MTD to a past month right before opening Settings, this reflects
  // that month's fetch window rather than a hard "now" YTD, which self-corrects the
  // next time fetchAgencyOverview() runs (e.g. tab reload, any write action).
  //
  // Quotes = EVERY policies row dated (by logged_at) in the window, regardless of its
  // current `status` - matching the exact "quoted" denominator convention already
  // established in utils/coachingMetrics.ts's rangeCloseRate (a policy row is created
  // the moment a quote happens, so its mere existence *is* the quote event; whether it
  // later becomes bound/issued/not_taken/not_sold doesn't erase that it was quoted).
  // Bound = policies with status in ('bound','issued'), dated by bound_at (falling back
  // to written_at/logged_at).
  //
  // NOTE: this intentionally does NOT reuse `agencyActivities`/'quote' activity rows for
  // the numerator - that array is fetched by fetchAgencyOverview() over only a ~2-month
  // window (firstDayOfPrevMonth..endOfTargetMonth, sized for the month-scoped Agency MTD
  // tab), so computing a full-YTD count from it silently undercounted (e.g. 46 instead
  // of the true ~2,556 YTD quotes) while `agencyPolicies` below is already correctly
  // fetched from Jan 1 with no status filter - that mismatch is what previously produced
  // "840 bound / 46 quotes" => an impossible 1826% close rate.
  // Per-producer YTD touch (outbound call + text) and Contact counts - the inputs of the Touch ->
  // Contact and Contact -> Quote ratios that Team Management's reverse goal math (utils/goalMath.ts) needs. Fetched as one cheap
  // head-only COUNT per producer rather than pulling rows (the activities feed above only spans ~2
  // months, and a full-year touch log would blow past any row cap). Manager-level only, since that's
  // who can open Team Management.
  const [ytdTouchCounts, setYtdTouchCounts] = useState<Record<string, number>>({});
  const [ytdContactCounts, setYtdContactCounts] = useState<Record<string, number>>({});
  const teamIdsKey = team.map(m => m.id).join(',');
  useEffect(() => {
    if (!profile?.agency_id || !isManagerLevelRole(profile.role) || team.length === 0) return;
    let cancelled = false;
    const startOfYearIso = new Date(new Date().getFullYear(), 0, 1).toISOString();
    const countYtd = async (userId: string, activityType: 'touchpoint' | 'contact') => {
      const { count, error } = await supabase
        .from('activities')
        .select('id', { count: 'exact', head: true })
        .eq('agency_id', profile.agency_id)
        .eq('user_id', userId)
        .eq('activity_type', activityType)
        .gte('logged_at', startOfYearIso);
      if (error) console.error(`[Goals] YTD ${activityType} count failed for`, userId, error);
      return error ? 0 : (count || 0);
    };
    mapWithConcurrency(team, 2, async (m) => {
      const [touches, contacts] = await Promise.all([countYtd(m.id, 'touchpoint'), countYtd(m.id, 'contact')]);
      return [m.id, touches, contacts] as const;
    }).then(entries => {
      if (cancelled) return;
      setYtdTouchCounts(Object.fromEntries(entries.map(([id, t]) => [id, t])));
      setYtdContactCounts(Object.fromEntries(entries.map(([id, , c]) => [id, c])));
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.agency_id, profile?.role, teamIdsKey]);

  const conversionMetricsData = useMemo(() => {
    const now = new Date();
    const startOfYear = new Date(now.getFullYear(), 0, 1);
    const r30Start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);

    let agencyYtdQuotes = 0, agencyYtdBound = 0;
    const byMember: Record<string, { ytdQuotes: number; ytdBound: number; r30Quotes: number; r30Bound: number }> = {};
    team.forEach((m) => { byMember[m.id] = { ytdQuotes: 0, ytdBound: 0, r30Quotes: 0, r30Bound: 0 }; });

    // The rolling 30 days cross Jan 1 in early January, so they're counted independently of the YTD check.
    agencyPolicies.forEach((pol: any) => {
      const d = new Date(pol.logged_at);
      const entry = byMember[pol.user_id];
      if (entry && d >= r30Start) entry.r30Quotes++;
      if (d < startOfYear) return;
      agencyYtdQuotes++;
      if (entry) entry.ytdQuotes++;
    });

    agencyPolicies.forEach((pol: any) => {
      if (pol.status !== 'bound' && pol.status !== 'issued') return;
      const d = new Date(pol.bound_at || pol.written_at || pol.logged_at);
      const entry = byMember[pol.user_id];
      if (entry && d >= r30Start) entry.r30Bound++;
      if (d < startOfYear) return;
      agencyYtdBound++;
      if (entry) entry.ytdBound++;
    });

    const memberRates: Record<string, { ytd: number; r30: number; ytdQuotes: number; ytdBound: number; ytdTouches: number; ytdContacts: number }> = {};
    Object.entries(byMember).forEach(([id, v]) => {
      memberRates[id] = {
        ytd: v.ytdQuotes > 0 ? (v.ytdBound / v.ytdQuotes) * 100 : 0,
        r30: v.r30Quotes > 0 ? (v.r30Bound / v.r30Quotes) * 100 : 0,
        // Raw counts (not just the %s) so the reverse goal math can apply its own minimum-sample
        // rules before trusting a live ratio - see utils/goalMath.ts.
        ytdQuotes: v.ytdQuotes,
        ytdBound: v.ytdBound,
        ytdTouches: ytdTouchCounts[id] || 0,
        // Analytics only (Settings conversion panel) - the goal engine never reads ytdContacts.
        ytdContacts: ytdContactCounts[id] || 0,
      };
    });

    return {
      agencyYtdCloseRate: agencyYtdQuotes > 0 ? (agencyYtdBound / agencyYtdQuotes) * 100 : 0,
      agencyYtdQuotes,
      agencyYtdBound,
      memberRates,
    };
  }, [team, agencyPolicies, ytdTouchCounts, ytdContactCounts]);

  // --- USE MEMO DATA ENGINES ---
  const commissionOfficeId = selectedOffice !== 'all' ? selectedOffice : globalOfficeFilter;
  const commissionOfficeLabel = commissionOfficeId === 'all'
    ? 'All Locations'
    : (offices.find((o: any) => o.id === commissionOfficeId)?.name || 'Selected Location');
  const globalOfficeLabel = globalOfficeFilter === 'all'
    ? 'All Locations'
    : (offices.find((o: any) => o.id === globalOfficeFilter)?.name || 'Selected Location');
  // Weekly Rank / Agency MTD render while these loads are still in flight; a PDF exported then would
  // be an "Agency" sheet with no producers.
  const reportDataReady = Boolean(agencySettings) && team.length > 0 && agencyOverviewLoaded;

  const filteredActivities = useMemo(() => {
    return globalOfficeFilter === 'all' ? agencyActivities : agencyActivities.filter(a => a.office_id === globalOfficeFilter);
  }, [agencyActivities, globalOfficeFilter]);

  const filteredPolicies = useMemo(() => {
    const byOffice = globalOfficeFilter === 'all' ? agencyPolicies : agencyPolicies.filter(p => p.office_id === globalOfficeFilter);
    // Written vs. Issued toggle: attach the date that should actually drive month/year bucketing
    // for this policy, based on dateFilterMode. "Written" means "bound" here, so it must key off
    // `bound_at` (set once, the moment status first became bound) - not `written_at` alone, which
    // is only set at creation and stays stale for an existing quote converted to bound later (the
    // same bug already fixed on the main Scoreboard's own MTD calc in fetchDashboardData). Falls
    // back to written_at/logged_at for legacy rows, or to logged_at for not-yet-issued policies in
    // 'issued' mode (issued_at is null until a policy is marked 'issued').
    return byOffice.map(p => ({
      ...p,
      effectiveDate: (dateFilterMode === 'written' ? (p.bound_at || p.written_at || p.logged_at) : (p.issued_at || p.logged_at))
    }));
  }, [agencyPolicies, globalOfficeFilter, dateFilterMode]);

  // AGENCY EFFECTIVE RATE ENGINE - the fallback basis for any producer's What-If commissionPerApp
  // when they have no resolvable comp plan (comp_plan_id is null, or points at a plan not currently
  // present in `compPlans`). This used to fall back to a disconnected, hardcoded 10%/$85 constant
  // with zero relationship to how this agency actually pays commission - producers WITH a plan were
  // blended against their own real per-line rate table (e.g. 2% P&C / 20% Life here), while
  // producers WITHOUT one got an arbitrary guess, so two people's What-If numbers silently ran
  // through two different formulas with no shared basis (the root cause of the "5,000 vs 12 apps"
  // report). This computes, per product line, the REAL premium-weighted average rate actually
  // realized this window by every team member who DOES have a resolvable plan (base rates only - no
  // accelerator bumps, since this is meant to be a stable agency-wide anchor, not a mirror of any
  // one person's unlocked tier) - so a no-plan producer is compared against "what this agency
  // actually pays for this line", applied to THEIR OWN real product mix, not a flat guess.
  const agencyEffectiveRates = useMemo(() => {
    const lines = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, lines);

    const now = new Date();
    const targetYear = now.getFullYear();
    const r30Start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);

    const zeroByLine = () => ({ Auto: 0, Fire: 0, Commercial: 0, Life: 0, Health: 0 });
    const earnedYtd = zeroByLine(), premiumYtd = zeroByLine();
    const earnedR30 = zeroByLine(), premiumR30 = zeroByLine();

    team.forEach(member => {
      const plan = compPlans.find(p => p.id === member.comp_plan_id);
      if (!plan) return; // Only real, resolvable plans feed the agency baseline - see header comment.
      const baseRates = plan.rules?.base_rates || plan.rules?.baseRates || {};
      const rates: Record<string, number> = {
        Auto: Number(baseRates.auto_nb) || 0,
        Fire: Number(baseRates.fire_nb) || 0,
        Commercial: Number(baseRates.commercial_nb) || 0,
        Life: Number(baseRates.life_nb) || 0,
        Health: Number(baseRates.health_nb) || 0,
      };

      agencyPolicies.forEach((pol: any) => {
        if (pol.user_id !== member.id) return;
        if (pol.is_renewal) return;
        if (pol.status !== 'bound' && pol.status !== 'issued') return;
        const parentLine = getParentLine(pol.product_line);
        if (!(PARENT_CATEGORIES as readonly string[]).includes(parentLine)) return;
        const premium = Number(pol.premium_amount) || 0;
        const rate = rates[parentLine] || 0;
        const d = new Date(pol.bound_at || pol.written_at || pol.logged_at);
        if (d.getFullYear() === targetYear) {
          premiumYtd[parentLine as keyof typeof premiumYtd] += premium;
          earnedYtd[parentLine as keyof typeof earnedYtd] += premium * (rate / 100);
        }
        if (d >= r30Start) {
          premiumR30[parentLine as keyof typeof premiumR30] += premium;
          earnedR30[parentLine as keyof typeof earnedR30] += premium * (rate / 100);
        }
      });
    });

    const blendedRate = (earned: Record<string, number>, premium: Record<string, number>) => {
      const totalEarned = PARENT_CATEGORIES.reduce((s, l) => s + earned[l], 0);
      const totalPremium = PARENT_CATEGORIES.reduce((s, l) => s + premium[l], 0);
      // Absolute last-resort floor - only reachable if literally nobody agency-wide with a real
      // plan has bound anything in this window yet (e.g. a brand-new agency with zero history).
      return totalPremium > 0 ? (totalEarned / totalPremium) * 100 : 10;
    };

    const buildRatesMap = (earned: Record<string, number>, premium: Record<string, number>, blended: number) =>
      PARENT_CATEGORIES.reduce((acc, line) => {
        acc[line] = premium[line] > 0 ? (earned[line] / premium[line]) * 100 : blended;
        return acc;
      }, {} as Record<typeof PARENT_CATEGORIES[number], number>);

    const ytdBlended = blendedRate(earnedYtd, premiumYtd);
    const r30Blended = blendedRate(earnedR30, premiumR30);

    return {
      ytd: buildRatesMap(earnedYtd, premiumYtd, ytdBlended),
      r30: buildRatesMap(earnedR30, premiumR30, r30Blended),
      ytdBlended,
      r30Blended,
    };
  }, [team, compPlans, agencyPolicies, agencySettings]);

  // With the variable-products license on, VUL is paid by the IPS target/excess split (CommissionTab's
  // IPS & Securities card), so it must not also earn the P&C/Life comp-plan Life rate.
  const plCommissionPolicies = useMemo(
    () => (ipsLicensing.vulSplit ? commissionPolicies.filter((p) => !isVariableUniversalLife(p?.product_line || '')) : commissionPolicies),
    [commissionPolicies, ipsLicensing.vulSplit]
  );

  const commissionData = useMemo(() => {
    // RBAC GUARD (fixes the Commissions-tab data leak): `selectedProducer` is GLOBAL, shared page
    // state - it's also driven by the Scoreboard's producer dropdown, which a restricted viewer
    // (e.g. an office manager with canViewTeamComm=false) can still touch for legitimate
    // performance-viewing reasons gated by a completely different permission (canViewAgencyDash).
    // Previously this memo trusted `selectedProducer` unconditionally, so selecting a team member
    // on the Scoreboard and then switching to the Commissions tab silently carried that OTHER
    // person's real salary/commission data along with it. A viewer without canViewTeamComm may
    // only ever resolve to their OWN id here - never whatever producer happens to be selected
    // elsewhere in the app.
    const activeUserId = (canViewTeamComm && selectedProducer !== 'all') ? selectedProducer : profile?.id;
    const activeProfile = (activeUserId === profile?.id) ? profile : team.find(t => t.id === activeUserId);
    
    const manualBonusTotal = manualBonuses.reduce((acc, curr) => acc + Number(curr.amount), 0);

    if (!activeProfile?.comp_plan_id || compPlans.length === 0) {
      return { total: manualBonusTotal, earnedTotal: manualBonusTotal, issuedComm: 0, pipelineComm: 0, pendingApps: 0, pendingPremium: 0, pendingExcludedApps: 0, bonusTotal: manualBonusTotal, isLocked: false, planName: null, thresholds: null, flatBonuses: [], acceleratorBreakdown: {}, appliedBumps: {} };
    }
    
    const plan = compPlans.find(p => p.id === activeProfile.comp_plan_id);
    if (!plan) return { total: manualBonusTotal, earnedTotal: manualBonusTotal, issuedComm: 0, pipelineComm: 0, pendingApps: 0, pendingPremium: 0, pendingExcludedApps: 0, bonusTotal: manualBonusTotal, isLocked: false, planName: null, thresholds: null, flatBonuses: [], acceleratorBreakdown: {}, appliedBumps: {} };

    // Real math (retroactive tiers, additive stacking, renewal exclusion, Financial Services =
    // Life+Health) lives in utils/commissionMath.ts - shared with the teamCommissions loop below so
    // the two can never drift out of sync again.
    const lines = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const result = calculateCommission({
      policies: plCommissionPolicies,
      commissionMonth: commissionMonth ? new Date(`${commissionMonth}-02T00:00:00`) : new Date(),
      userId: activeUserId || '',
      rules: plan.rules,
      manualBonusTotal,
      getParentLine: makeParentLineResolver(lines),
    });

    return { ...result, planName: plan.name, tierLabel: activeTierLabel(plan.rules, result) };
  }, [profile, team, selectedProducer, compPlans, plCommissionPolicies, commissionMonth, agencySettings, manualBonuses, canViewTeamComm]);

  const blendedCommRate = useMemo(() => {
    const totalPrem = stats.monthAutoPrem + stats.monthFirePrem + stats.monthCommPrem + stats.monthLifePrem + stats.monthHealthPrem;
    // FIX (unify fallback): previously a flat {auto:10,fire:10,...} guess whenever the active
    // producer had no resolvable comp plan. Now it's this agency's own real, premium-weighted
    // average rate per line over the last 30 days (see agencyEffectiveRates above) - the same
    // whole-number-percent convention every other rate in this file uses (divided by 100 below).
    const fallbackRates = {
      auto: agencyEffectiveRates.r30.Auto, fire: agencyEffectiveRates.r30.Fire, comm: agencyEffectiveRates.r30.Commercial,
      life: agencyEffectiveRates.r30.Life, health: agencyEffectiveRates.r30.Health,
    };
    const commRates = (commissionData as any)?.rates || fallbackRates;

    let rate = agencyEffectiveRates.r30Blended;
    if (totalPrem > 0) {
       const weightedComm = 
         (stats.monthAutoPrem * (commRates.auto || 0)) +
         (stats.monthFirePrem * (commRates.fire || 0)) +
         (stats.monthCommPrem * (commRates.comm || 0)) +
         (stats.monthLifePrem * (commRates.life || 0)) +
         (stats.monthHealthPrem * (commRates.health || 0));
       rate = weightedComm / totalPrem;
    } else {
       rate = commRates.auto || agencyEffectiveRates.r30Blended || 10;
    }
    
    if (rate === 0) rate = agencyEffectiveRates.r30Blended || 10;
    return rate / 100;
  }, [stats, commissionData, agencyEffectiveRates]);

  // personalWhatIf (Dashboard tab's personal What-If calculator) is defined further below, AFTER
  // agencyOverviewData - see that block for why (it reuses agencyOverviewData's literal computed
  // output to guarantee identical numbers between the two pages, so it has to come after that
  // memo is declared).

  const teamCommissions = useMemo(() => {
    if (selectedProducer !== 'all' || !profile || !canViewTeamComm) return null;

    const result: Record<string, any> = {};
    const lines = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = makeParentLineResolver(lines);

    team.forEach(member => {
      const mBonuses = manualBonuses.filter(b => b.user_id === member.id);
      const manualBonusTotal = mBonuses.reduce((acc, curr) => acc + Number(curr.amount), 0);

      if (!member.comp_plan_id || compPlans.length === 0) {
          result[member.id] = { total: manualBonusTotal, earnedTotal: manualBonusTotal, issuedComm: 0, pipelineComm: 0, pendingApps: 0, pendingPremium: 0, pendingExcludedApps: 0, bonusTotal: manualBonusTotal, isLocked: false };
          return;
      }

      const plan = compPlans.find(p => p.id === member.comp_plan_id);
      if (!plan) {
          result[member.id] = { total: manualBonusTotal, earnedTotal: manualBonusTotal, issuedComm: 0, pipelineComm: 0, pendingApps: 0, pendingPremium: 0, pendingExcludedApps: 0, bonusTotal: manualBonusTotal, isLocked: false };
          return;
      }

      // Same shared engine as commissionData above (utils/commissionMath.ts) - retroactive tiers,
      // additive stacking, renewal exclusion, and Financial Services = Life+Health all applied
      // identically for every team member.
      result[member.id] = calculateCommission({
        policies: plCommissionPolicies,
        commissionMonth: commissionMonth ? new Date(`${commissionMonth}-02T00:00:00`) : new Date(),
        userId: member.id,
        rules: plan.rules,
        manualBonusTotal,
        getParentLine,
      });
    });

    return result;
  }, [team, compPlans, selectedProducer, profile, plCommissionPolicies, commissionMonth, manualBonuses, agencySettings, canViewTeamComm]);

  const weeklyOverviewData = useMemo(() => {
    if (!profile || !canViewWeeklyRank) return null;

    const lines = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, lines);

    const startOfWeek = new Date(selectedWeekStart);
    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);
    endOfWeek.setHours(23, 59, 59, 999);

    const startOfPrevWeek = new Date(startOfWeek);
    startOfPrevWeek.setDate(startOfPrevWeek.getDate() - 7);
    const endOfPrevWeek = new Date(startOfWeek);
    endOfPrevWeek.setDate(endOfPrevWeek.getDate() - 1);
    endOfPrevWeek.setHours(23, 59, 59, 999);

    const actualToday = new Date();
    let currentPacingDay = 5; 
    if (actualToday >= startOfWeek && actualToday <= endOfWeek) {
      const dayOfWeek = actualToday.getDay(); 
      const distanceToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
      currentPacingDay = Math.min(distanceToMonday + 1, agencySettings?.production_days_per_week || 5);
    }
    const prodDays = agencySettings?.production_days_per_week || 5;

    // Stats are computed for the FULL team (owner/admin included) so an isolated "Agency Owner"
    // section can render on WeeklyRankTab (gated by agencySettings.owner_visible_on_leaderboards -
    // see the ownerRows split below) - the owner/admin rows are then pulled OUT of the actual
    // ranked touchesRank/quotesRank/appsRank arrays, same reasoning as the pre-existing exclusion
    // comment this replaces: their production still rolls into agency-wide totals everywhere those
    // are computed straight from policies/activities, just not into a ranked "who's #1 this week"
    // list the rest of the team is compared against.
    const allMemberRows = team.map(member => {
      let wTouches = 0, wQuotes = 0, wBoundApps = 0, prevTouches = 0, prevQuotes = 0, prevBoundApps = 0, pAndCPremium = 0, lAndHPremium = 0;
      let wContacts = 0, wPivots = 0, prevContacts = 0, prevPivots = 0, wReviews = 0, prevReviews = 0;
      let quotesByLine = { Auto: 0, Fire: 0, Life: 0, Health: 0, Commercial: 0 };
      let boundByLine = { Auto: 0, Fire: 0, Life: 0, Health: 0, Commercial: 0 };

      filteredActivities.forEach(act => {
        if (act.user_id !== member.id) return;
        const logDate = new Date(act.logged_at);
        if (logDate >= startOfWeek && logDate <= endOfWeek) {
          // Weekly Rank's "Touches" tile is the sum of Outbound touches + Inbound calls (unlike the
          // Agency MTD page, which strictly tallies Outbound only - see agencyOverviewData below).
          if (act.activity_type === 'touchpoint' || act.activity_type === 'inbound_call') wTouches++;
          if (act.activity_type === 'quote' || act.activity_type === 'complex_res') wQuotes++;
          if (act.activity_type === 'contact') wContacts++;
          if (act.activity_type === 'pivot') wPivots++;
          if (isReviewAsk(act)) wReviews++;
        } else if (logDate >= startOfPrevWeek && logDate <= endOfPrevWeek) {
          if (act.activity_type === 'touchpoint' || act.activity_type === 'inbound_call') prevTouches++;
          if (act.activity_type === 'quote' || act.activity_type === 'complex_res') prevQuotes++;
          if (act.activity_type === 'contact') prevContacts++;
          if (act.activity_type === 'pivot') prevPivots++;
          if (isReviewAsk(act)) prevReviews++;
        }
      });

      filteredPolicies.forEach(pol => {
        if (pol.user_id !== member.id) return;
        // bound_at (falls back to written_at, unchanged from before, for still-'quoted' rows) - not
        // raw logged_at - decides week membership for bound/issued apps, same fix/note as the
        // Scoreboard's own boundDate calc in fetchDashboardData above.
        const logDate = new Date(pol.bound_at || pol.written_at || pol.logged_at);
        const parentLine = getParentLine(pol.product_line);
        
        if (logDate >= startOfWeek && logDate <= endOfWeek) {
          if (pol.status === 'quoted') {
            if (parentLine !== 'Standalone' && parentLine in quotesByLine) quotesByLine[parentLine as keyof typeof quotesByLine]++;
          } else if (pol.status === 'bound' || pol.status === 'issued') {
            wBoundApps++;
            if (parentLine in boundByLine) boundByLine[parentLine as keyof typeof boundByLine]++;
            const prem = Number(pol.premium_amount);
            if (['Auto', 'Fire', 'Commercial'].includes(parentLine)) pAndCPremium += prem;
            else if (['Life', 'Health'].includes(parentLine)) lAndHPremium += prem;
          }
        } else if (logDate >= startOfPrevWeek && logDate <= endOfPrevWeek) {
           if (pol.status === 'bound' || pol.status === 'issued') prevBoundApps++;
        }
      });

      return { ...member, wTouches, wQuotes, wBoundApps, prevTouches, prevQuotes, prevBoundApps, pAndCPremium, lAndHPremium, quotesByLine, boundByLine, wContacts, wPivots, prevContacts, prevPivots, wReviews, prevReviews };
    });

    const leaderboard = allMemberRows.filter(row => !isOwnerLevelRole(row.role));
    const ownerRows = allMemberRows.filter(row => isOwnerLevelRole(row.role));

    return {
      currentPacingDay, prodDays,
      weekStart: startOfWeek.toISOString(), weekEnd: endOfWeek.toISOString(),
      touchesRank: [...leaderboard].sort((a, b) => b.wTouches - a.wTouches),
      quotesRank: [...leaderboard].sort((a, b) => b.wQuotes - a.wQuotes),
      appsRank: [...leaderboard].sort((a, b) => b.wBoundApps - a.wBoundApps),
      // Owner/admin rows, sorted by bound apps for a stable display order - NOT part of any
      // ranked list above. See WeeklyRankTab.tsx's "Agency Owner" section for the
      // owner_visible_on_leaderboards gating (owner/admin can always see this; the rest of the
      // team only sees it when that toggle is on).
      ownerRows: [...ownerRows].sort((a, b) => b.wBoundApps - a.wBoundApps),
    };
  }, [filteredActivities, filteredPolicies, team, profile, agencySettings, selectedWeekStart, canViewWeeklyRank]);

  const agencyOverviewData = useMemo(() => {
    if (!profile || !canViewAgencyMtd) return null;
    // RACE-CONDITION GUARD: defer the entire per-member What-If pass until compPlans has actually
    // settled - see personalWhatIf's identical guard above for the full rationale. Reuses this
    // memo's existing "return null while not ready" convention (same as the canViewAgencyMtd check
    // right above), which AgencyOverviewTab.tsx already renders nothing for.
    if (!compPlansLoaded) return null;

    const linesDict = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, linesDict);

    const targetDate = overviewMonth ? new Date(`${overviewMonth}-02T00:00:00`) : new Date();
    const targetYear = targetDate.getFullYear();
    const targetMonthNum = targetDate.getMonth();
    
    const prevMonthDate = new Date(targetYear, targetMonthNum - 1, 1);
    const prevYear = prevMonthDate.getFullYear();
    const prevMonthNum = prevMonthDate.getMonth();

    const actualToday = new Date();
    const isViewingCurrentMonth = targetYear === actualToday.getFullYear() && targetMonthNum === actualToday.getMonth();

    // Rolling last-30-days window powering the What-If "Last 30 Days" micro-engine below. Anchored to
    // "now" when browsing the live month, or to the last day of the viewed month when browsing history,
    // so the engine always reflects a real trailing-30-day snapshot instead of resetting to zero on the 1st.
    const rollingAnchor = isViewingCurrentMonth ? actualToday : new Date(targetYear, targetMonthNum + 1, 0);
    const rollingWindowStart = new Date(rollingAnchor.getFullYear(), rollingAnchor.getMonth(), rollingAnchor.getDate() - 29);
    const rollingWindowEnd = new Date(rollingAnchor.getFullYear(), rollingAnchor.getMonth(), rollingAnchor.getDate(), 23, 59, 59, 999);
    const inRollingWindow = (d: Date) => d >= rollingWindowStart && d <= rollingWindowEnd;

    let totals = { todayTouches: 0, todayQuotes: 0, monthBound: 0, monthPremium: 0, monthQuotes: 0, monthTouches: 0, prevMonthBound: 0, prevMonthPremium: 0, prevMonthQuotes: 0, prevMonthTouches: 0, targetTouches: 0, targetQuotes: 0, targetBound: 0 };
    
    team.forEach(member => {
      totals.targetTouches += (member.weekly_target_touchpoints || 0) * 4.33;
      totals.targetQuotes += (member.weekly_target_quotes || 0) * 4.33;
      totals.targetBound += (member.monthly_target_bound || 0);
    });

    // --- DYNAMIC AGENCY AVERAGES ---
    // True average premium per parent category (Auto/Fire/Commercial/Life/Health), derived from the
    // agency's actual bound/issued history in filteredPolicies (mapped through custom_product_lines).
    // These replace hardcoded fallbacks (e.g. $850) whenever a producer has no volume of their own to average.
    const agencyYtdLines = makeLineAgg();
    const agencyMtdLines = makeLineAgg();
    const agencyR30Lines = makeLineAgg();

    filteredPolicies.forEach(pol => {
      const isBoundOrIssued = pol.status === 'bound' || pol.status === 'issued';
      if (!isBoundOrIssued) return;
      const parentLine = getParentLine(pol.product_line) as typeof PARENT_CATEGORIES[number];
      if (!PARENT_CATEGORIES.includes(parentLine)) return;
      const logDate = new Date((pol as any).effectiveDate);
      const premium = Number(pol.premium_amount) || 0;
      if (inRollingWindow(logDate)) {
        agencyR30Lines[parentLine].premium += premium;
        agencyR30Lines[parentLine].apps += 1;
      }
      if (logDate.getFullYear() !== targetYear) return;
      agencyYtdLines[parentLine].premium += premium;
      agencyYtdLines[parentLine].apps += 1;
      if (logDate.getMonth() === targetMonthNum) {
        agencyMtdLines[parentLine].premium += premium;
        agencyMtdLines[parentLine].apps += 1;
      }
    });

    const avgPremiumByLine = (agg: LineAgg) => {
      const avg: Record<string, number> = {};
      let totalPremium = 0, totalApps = 0;
      PARENT_CATEGORIES.forEach(line => {
        avg[line] = agg[line].apps > 0 ? agg[line].premium / agg[line].apps : 0;
        totalPremium += agg[line].premium;
        totalApps += agg[line].apps;
      });
      avg.Blended = totalApps > 0 ? totalPremium / totalApps : 0;
      return avg;
    };

    const agencyAvgPremiumYtd = avgPremiumByLine(agencyYtdLines);
    const agencyAvgPremiumMtd = avgPremiumByLine(agencyMtdLines);
    const agencyAvgPremiumR30 = avgPremiumByLine(agencyR30Lines);
    // If a category has no volume this month yet, fall back to its own YTD average, then the agency blend.
    PARENT_CATEGORIES.forEach(line => {
      if (!agencyAvgPremiumMtd[line]) agencyAvgPremiumMtd[line] = agencyAvgPremiumYtd[line] || agencyAvgPremiumYtd.Blended;
      if (!agencyAvgPremiumYtd[line]) agencyAvgPremiumYtd[line] = agencyAvgPremiumMtd.Blended || agencyAvgPremiumYtd.Blended;
      if (!agencyAvgPremiumR30[line]) agencyAvgPremiumR30[line] = agencyAvgPremiumYtd[line] || agencyAvgPremiumYtd.Blended;
    });

    // Resolves accelerators from a comp plan's rules against a given set of production metrics,
    // returning the effective (possibly bumped) per-line commission rates. Delegates the actual
    // stacking (Rule 2) to the same utils/commissionMath.ts helper the real payroll engine uses,
    // so this leaderboard "What-If" projection never disagrees with the real Commission tab about
    // whether accelerators stack. `lifePremium` here is expected to already be Life + Health
    // combined (Rule 4: Financial Services) - see the call sites below.
    const resolveAcceleratedRates = (baseRates: any, accelerators: any[], metrics: { lifeHealthApps: number; lifePremium: number; pncPremium: number; totalPremium: number; totalApps: number }) => {
      const pseudoMetrics = {
        monthLifeHealthApps: metrics.lifeHealthApps,
        financialServicesPremium: metrics.lifePremium,
        pncPremium: metrics.pncPremium,
        monthPotentialPremium: metrics.totalPremium,
        monthTotalApps: metrics.totalApps,
        issuedPremLOB: emptyCommissionLineTotals(),
        pipelinePremLOB: emptyCommissionLineTotals(),
        issuedAppsLOB: emptyCommissionLineTotals(),
        pipelineAppsLOB: emptyCommissionLineTotals(),
      };
      const { bumps } = resolveAccelerators(accelerators, pseudoMetrics);
      const rates = resolveRates(baseRates, bumps);
      return {
        Auto: rates.auto,
        Fire: rates.fire,
        Commercial: rates.comm,
        Life: rates.life,
        Health: rates.health,
      } as Record<typeof PARENT_CATEGORIES[number], number>;
    };

    // Blended $ commission expected per bound app, weighted by a producer's own line mix
    // (falling back to the agency-wide mix when they have no bound apps yet in the window).
    const commissionPerApp = (avgPremiumMap: Record<string, number>, ratesMap: Record<string, number>, memberAgg: LineAgg, agencyAgg: LineAgg, memberTotalApps: number) => {
      const agencyTotalApps = PARENT_CATEGORIES.reduce((sum, line) => sum + agencyAgg[line].apps, 0);
      return PARENT_CATEGORIES.reduce((sum, line) => {
        const mix = memberTotalApps > 0
          ? memberAgg[line].apps / memberTotalApps
          : (agencyTotalApps > 0 ? agencyAgg[line].apps / agencyTotalApps : 1 / PARENT_CATEGORIES.length);
        return sum + mix * (avgPremiumMap[line] || 0) * ((ratesMap[line] || 0) / 100);
      }, 0);
    };

    // NOTE: this map runs over the FULL team (owner included) because `totals` below is mutated
    // as a side effect inside this same callback (totals.monthBound++, etc.) - that's the real
    // "macro agency revenue" the owner's production must keep rolling up into. Owner/admin is
    // filtered OUT of the returned `leaderboard` array itself, right before the return statement
    // further down, so only the ranking (not the totals) excludes them.
    const perMemberOverviewRows = team.map(member => {
      let tTouches = 0, tQuotes = 0, mBound = 0, mPremium = 0, mQuotes = 0, mTouches = 0;
      let lines = { Auto: 0, Fire: 0, Life: 0, Health: 0, Commercial: 0 };
      let mtdLineAgg = makeLineAgg();

      // YTD Trajectory aggregates (full production history fetched for the target year)
      let ytdTouches = 0, ytdQuotes = 0, ytdBound = 0, ytdPremium = 0, ytdLifeApps = 0, ytdLifePremium = 0;
      let ytdLineAgg = makeLineAgg();

      // Rolling last-30-days aggregates powering the "Last 30 Days" What-If micro-engine.
      // Tracked independently of the calendar-month buckets above so KPI cards/pacing (which
      // still key off calendar MTD) are unaffected by this engine's rolling window.
      let r30Touches = 0, r30Quotes = 0, r30Bound = 0, r30Premium = 0;
      let r30LineAgg = makeLineAgg();
      
      filteredActivities.forEach(act => {
        if (act.user_id !== member.id) return;
        const logDate = new Date(act.logged_at);
        if (logDate.getFullYear() === targetYear && logDate.getMonth() === targetMonthNum) {
          // Agency MTD strictly tallies Outbound touches only ('touchpoint') - Inbound calls
          // ('inbound_call') are intentionally excluded here, unlike the Weekly Rank page's Touches tile.
          if (act.activity_type === 'touchpoint') { mTouches++; totals.monthTouches++; if (isViewingCurrentMonth && logDate.getDate() === actualToday.getDate()) { tTouches++; totals.todayTouches++; } }
          if (act.activity_type === 'quote' || act.activity_type === 'complex_res') { mQuotes++; totals.monthQuotes++; if (isViewingCurrentMonth && logDate.getDate() === actualToday.getDate()) { tQuotes++; totals.todayQuotes++; } }
        } else if (logDate.getFullYear() === prevYear && logDate.getMonth() === prevMonthNum) {
          if (act.activity_type === 'touchpoint') totals.prevMonthTouches++;
          if (act.activity_type === 'quote' || act.activity_type === 'complex_res') totals.prevMonthQuotes++;
        }
        if (logDate.getFullYear() === targetYear) {
          if (act.activity_type === 'touchpoint') ytdTouches++;
          if (act.activity_type === 'quote' || act.activity_type === 'complex_res') ytdQuotes++;
        }
        if (inRollingWindow(logDate)) {
          if (act.activity_type === 'touchpoint') r30Touches++;
          if (act.activity_type === 'quote' || act.activity_type === 'complex_res') r30Quotes++;
        }
      });

      filteredPolicies.forEach(pol => {
        if (pol.user_id !== member.id) return;
        const logDate = new Date((pol as any).effectiveDate);
        const parentLine = getParentLine(pol.product_line);
        const premium = Number(pol.premium_amount) || 0;
        const isBoundOrIssued = pol.status === 'bound' || pol.status === 'issued';
        const isTargetYear = logDate.getFullYear() === targetYear;

        if (isBoundOrIssued && isTargetYear) {
          ytdBound++; ytdPremium += premium;
          if (PARENT_CATEGORIES.includes(parentLine as any)) {
            ytdLineAgg[parentLine as typeof PARENT_CATEGORIES[number]].premium += premium;
            ytdLineAgg[parentLine as typeof PARENT_CATEGORIES[number]].apps += 1;
          }
          if (parentLine === 'Life') { ytdLifeApps++; ytdLifePremium += premium; }
        }

        if (!isBoundOrIssued) return;

        if (inRollingWindow(logDate)) {
          r30Bound++; r30Premium += premium;
          if (PARENT_CATEGORIES.includes(parentLine as any)) {
            r30LineAgg[parentLine as typeof PARENT_CATEGORIES[number]].premium += premium;
            r30LineAgg[parentLine as typeof PARENT_CATEGORIES[number]].apps += 1;
          }
        }

        if (isTargetYear && logDate.getMonth() === targetMonthNum) {
          mBound++; totals.monthBound++; mPremium += premium; totals.monthPremium += premium;
          if (parentLine !== 'Standalone' && parentLine in lines) lines[parentLine as keyof typeof lines]++;
          if (PARENT_CATEGORIES.includes(parentLine as any)) {
            mtdLineAgg[parentLine as typeof PARENT_CATEGORIES[number]].premium += premium;
            mtdLineAgg[parentLine as typeof PARENT_CATEGORIES[number]].apps += 1;
          }
        } else if (logDate.getFullYear() === prevYear && logDate.getMonth() === prevMonthNum) {
          totals.prevMonthBound++; totals.prevMonthPremium += premium;
        }
      });

      // Fold this member's own onboarding "starting YTD" baseline (profiles.starting_ytd_*) into
      // their individual YTD aggregates — mirrors the same blend ytdOverviewData's calculateStats()
      // does for the agency-wide totals, just scoped to one producer. Without this, every YTD-mode
      // leaderboard stat (avg premium by line, accelerator thresholds, the What-If YTD engine) read
      // as if the member had zero production before they started logging activity in Centravity.
      // No baseline exists for Commercial (never collected by the wizard), so it's untouched here.
      const memberBaseline = memberYtdBaseline(member, targetYear);
      const memberAutoBaselineApps = memberBaseline.autoApps;
      const memberAutoBaselinePremium = memberBaseline.autoPremium;
      const memberFireBaselineApps = memberBaseline.fireApps;
      const memberFireBaselinePremium = memberBaseline.firePremium;
      const memberLifeBaselineApps = memberBaseline.lifeApps;
      const memberLifeBaselinePremium = memberBaseline.lifePremium;
      const memberHealthBaselineApps = memberBaseline.healthApps;
      const memberHealthBaselinePremium = memberBaseline.healthPremium;

      ytdLineAgg.Auto.apps += memberAutoBaselineApps;
      ytdLineAgg.Auto.premium += memberAutoBaselinePremium;
      ytdLineAgg.Fire.apps += memberFireBaselineApps;
      ytdLineAgg.Fire.premium += memberFireBaselinePremium;
      ytdLineAgg.Life.apps += memberLifeBaselineApps;
      ytdLineAgg.Life.premium += memberLifeBaselinePremium;
      ytdLineAgg.Health.apps += memberHealthBaselineApps;
      ytdLineAgg.Health.premium += memberHealthBaselinePremium;

      ytdBound += memberAutoBaselineApps + memberFireBaselineApps + memberLifeBaselineApps + memberHealthBaselineApps;
      ytdPremium += memberAutoBaselinePremium + memberFireBaselinePremium + memberLifeBaselinePremium + memberHealthBaselinePremium;
      ytdLifeApps += memberLifeBaselineApps;
      ytdLifePremium += memberLifeBaselinePremium;

      const memberYtdAvgPremium = PARENT_CATEGORIES.reduce((acc, line) => {
        acc[line] = ytdLineAgg[line].apps > 0 ? ytdLineAgg[line].premium / ytdLineAgg[line].apps : (agencyAvgPremiumYtd[line] || agencyAvgPremiumYtd.Blended);
        return acc;
      }, {} as Record<string, number>);

      const memberR30AvgPremium = PARENT_CATEGORIES.reduce((acc, line) => {
        acc[line] = r30LineAgg[line].apps > 0 ? r30LineAgg[line].premium / r30LineAgg[line].apps : (agencyAvgPremiumR30[line] || agencyAvgPremiumR30.Blended);
        return acc;
      }, {} as Record<string, number>);

      // Cross-reference the producer's assigned comp plan accelerators against their own production
      // to see if they've unlocked bumped base P&C/Life rates, for each engine independently.
      const plan = compPlans.find(p => p.id === member.comp_plan_id);
      const hasResolvablePlan = !!plan;
      const rules = plan?.rules || {};
      const baseRates = rules.base_rates || rules.baseRates || {};
      const accelerators = rules.accelerators || [];

      const ytdLifeHealthApps = (ytdLineAgg.Life?.apps || 0) + (ytdLineAgg.Health?.apps || 0);
      // Financial Services bucket (Rule 4) = Life + Health premium combined, not Life alone.
      const ytdFinancialServicesPremium = ytdLifePremium + (ytdLineAgg.Health?.premium || 0);
      const ytdPncPremium = (ytdLineAgg.Auto?.premium || 0) + (ytdLineAgg.Fire?.premium || 0) + (ytdLineAgg.Commercial?.premium || 0);

      const r30LifeHealthApps = (r30LineAgg.Life?.apps || 0) + (r30LineAgg.Health?.apps || 0);
      const r30FinancialServicesPremium = r30LineAgg.Life.premium + r30LineAgg.Health.premium;
      const r30PncPremium = r30LineAgg.Auto.premium + r30LineAgg.Fire.premium + r30LineAgg.Commercial.premium;

      // FIX (unify fallback): a producer without a resolvable plan no longer gets a flat 10%/$85
      // guess - they're compared against agencyEffectiveRates (this agency's own real,
      // premium-weighted average rate per line), applied to THEIR OWN real product mix exactly
      // like everyone else below. Accelerators never apply here since there's no plan to
      // accelerate against.
      const ytdRates = hasResolvablePlan
        ? resolveAcceleratedRates(baseRates, accelerators, {
            lifeHealthApps: ytdLifeHealthApps, lifePremium: ytdFinancialServicesPremium, pncPremium: ytdPncPremium, totalPremium: ytdPremium, totalApps: ytdBound
          })
        : agencyEffectiveRates.ytd;

      const r30Rates = hasResolvablePlan
        ? resolveAcceleratedRates(baseRates, accelerators, {
            lifeHealthApps: r30LifeHealthApps, lifePremium: r30FinancialServicesPremium, pncPremium: r30PncPremium, totalPremium: r30Premium, totalApps: r30Bound
          })
        : agencyEffectiveRates.r30;

      // FIX (harden denominator): `ytdBound`/`r30Bound` count EVERY bound/issued policy agency-wide
      // regardless of product line (correctly so - they also drive the close-rate math above, which
      // must include every close). But `commissionPerApp`'s `mix` fractions are numerators keyed by
      // the 5 PARENT_CATEGORIES only - using ytdBound/r30Bound as that denominator meant any policy
      // whose product_line failed to resolve to one of the 5 categories inflated the denominator
      // without ever contributing a numerator, silently deflating mix (and therefore commissionPerApp)
      // for anyone with unmapped-line volume. Use the actual mapped-apps count instead.
      const ytdMappedApps = PARENT_CATEGORIES.reduce((sum, line) => sum + ytdLineAgg[line].apps, 0);
      const r30MappedApps = PARENT_CATEGORIES.reduce((sum, line) => sum + r30LineAgg[line].apps, 0);

      const ytdCommissionPerApp = commissionPerApp(memberYtdAvgPremium, ytdRates, ytdLineAgg, agencyYtdLines, ytdMappedApps);
      const r30CommissionPerApp = commissionPerApp(memberR30AvgPremium, r30Rates, r30LineAgg, agencyR30Lines, r30MappedApps);

      // Last-resort floor only - unreachable in normal operation now that the no-plan case is
      // driven by agencyEffectiveRates above; only guards literal 0/NaN if the agency has zero
      // premium history at all (e.g. a brand-new agency with nothing bound yet).
      const safeYtdCommissionPerApp = ytdCommissionPerApp > 0 ? ytdCommissionPerApp : 85;
      const safeR30CommissionPerApp = r30CommissionPerApp > 0 ? r30CommissionPerApp : 85;

      const ytdCloseRateDec = ytdQuotes > 0 ? (ytdBound / ytdQuotes) : 0.20;
      const ytdQuoteRateDec = ytdTouches > 0 ? (ytdQuotes / ytdTouches) : 0.10;

      const r30CloseRateDec = r30Quotes > 0 ? (r30Bound / r30Quotes) : 0.20;
      const r30QuoteRateDec = r30Touches > 0 ? (r30Quotes / r30Touches) : 0.10;

      // YTD TRAJECTORY ENGINE: required touches/quotes/apps using accelerated YTD rates + YTD averages
      const ytdReqApps = Math.max(1, Math.ceil(whatIfCommission / safeYtdCommissionPerApp));
      const ytdReqQuotes = Math.max(1, Math.ceil(ytdReqApps / ytdCloseRateDec));
      const ytdReqTouches = Math.max(1, Math.ceil(ytdReqQuotes / ytdQuoteRateDec));

      // LAST-30-DAYS MICRO-VIEW ENGINE: required touches/quotes/apps using only the trailing
      // 30-day window's rates + averages (rolling, not reset by calendar month boundaries).
      const r30ReqApps = Math.max(1, Math.ceil(whatIfCommission / safeR30CommissionPerApp));
      const r30ReqQuotes = Math.max(1, Math.ceil(r30ReqApps / r30CloseRateDec));
      const r30ReqTouches = Math.max(1, Math.ceil(r30ReqQuotes / r30QuoteRateDec));

      const whatIf = {
        ytd: {
          reqApps: ytdReqApps, reqQuotes: ytdReqQuotes, reqTouches: ytdReqTouches,
          avgPremiumByLine: memberYtdAvgPremium, rates: ytdRates, commissionPerApp: safeYtdCommissionPerApp,
          closeRate: ytdQuotes > 0 ? ((ytdBound / ytdQuotes) * 100).toFixed(1) : "0.0",
          quoteRate: ytdTouches > 0 ? ((ytdQuotes / ytdTouches) * 100).toFixed(1) : "0.0",
          ytdPremium, ytdBound, ytdLifeApps, ytdLifePremium
        },
        // Key kept as "mtd" for backward compatibility with the UI's WhatIfMode type, but the
        // underlying window is now a rolling last-30-days snapshot rather than calendar MTD.
        mtd: {
          reqApps: r30ReqApps, reqQuotes: r30ReqQuotes, reqTouches: r30ReqTouches,
          avgPremiumByLine: memberR30AvgPremium, rates: r30Rates, commissionPerApp: safeR30CommissionPerApp,
          closeRate: r30Quotes > 0 ? ((r30Bound / r30Quotes) * 100).toFixed(1) : "0.0",
          quoteRate: r30Touches > 0 ? ((r30Quotes / r30Touches) * 100).toFixed(1) : "0.0"
        }
      };

      return { 
        ...member, 
        todayTouches: isViewingCurrentMonth ? tTouches : mTouches, 
        todayQuotes: isViewingCurrentMonth ? tQuotes : mQuotes, 
        monthBound: mBound, 
        monthPremium: mPremium, 
        monthTouches: mTouches, 
        monthQuotes: mQuotes, 
        linesBreakdown: lines, 
        closeRate: mQuotes > 0 ? ((mBound / mQuotes) * 100).toFixed(1) : "0.0",
        whatIf,
        // Backward-compatible defaults mirror the rolling last-30-days engine
        reqApps: r30ReqApps,
        reqQuotes: r30ReqQuotes,
        reqTouches: r30ReqTouches
      };
    });

    // Owner/admin excluded here (not from perMemberOverviewRows/totals above) - see the note at
    // the top of this memo. Their production already counted toward every `totals` figure above.
    const leaderboard = perMemberOverviewRows.filter(row => !isOwnerLevelRole(row.role));
    // Pulled out (not ranked against the team) for AgencyOverviewTab.tsx's isolated "Agency Owner"
    // section, gated there by agencySettings.owner_visible_on_leaderboards - owner/admin can
    // always see their own row; the rest of the team only sees it when that toggle is on.
    const ownerRows = perMemberOverviewRows.filter(row => isOwnerLevelRole(row.role));

    return { 
      totals, 
      agencyAvgPremium: { ytd: agencyAvgPremiumYtd, mtd: agencyAvgPremiumMtd, r30: agencyAvgPremiumR30 },
      leaderboard: leaderboard.sort((a, b) => b.monthPremium - a.monthPremium),
      ownerRows: ownerRows.sort((a, b) => b.monthPremium - a.monthPremium),
    };
  }, [filteredActivities, filteredPolicies, team, profile, overviewMonth, agencySettings, canViewAgencyMtd, compPlans, compPlansLoaded, whatIfCommission, agencyEffectiveRates]);

  // Dynamic per-app dollar value for the Dashboard tab's personal "What-If" calculator.
  // FIX (What-If math discrepancy): this used to run its OWN, architecturally different formula -
  // a single blended commission rate x a single blended avg-premium-per-app, over calendar MTD -
  // while the Agency MTD page ran a completely separate per-line (mix x avgPremium x rate) engine
  // over YTD/rolling-30-day windows. Two different formulas over two different windows can never
  // reliably agree, even for the exact same producer. Rather than re-approximate Agency MTD's
  // engine a second time (and risk it drifting again on the next edit), reuse its literal computed
  // output for this exact producer whenever it's available - i.e. whenever the viewer can also see
  // Agency MTD to compare against (agencyOverviewData is gated identically, by canViewAgencyMtd;
  // that's also exactly why this memo is declared AFTER agencyOverviewData instead of near
  // blendedCommRate where it used to live). Defaults to `.mtd` (Agency MTD's own rolling-
  // last-30-days default view - see AgencyOverviewTab.tsx's getWhatIfMode) so "same inputs" really
  // does mean the same producer, the same $ goal, AND the same default window.
  const personalWhatIf = useMemo(() => {
    // RACE-CONDITION GUARD: compPlans hasn't finished its initial fetch yet. Without this, every
    // producer - including ones who DO have a real plan - would transiently fall through
    // commissionData's `compPlans.length === 0` branch and get bucketed into the no-plan fallback
    // for one render before snapping to their real number the instant compPlans arrives. Deferring
    // here means the UI can show an explicit loading state instead of a real-looking number that's
    // silently wrong for a split second.
    if (!compPlansLoaded) {
      return { reqApps: 0, reqQuotes: 0, reqTouches: 0, commissionPerApp: 0, isLoading: true };
    }

    const activeUserId = selectedProducer === 'all' ? profile?.id : selectedProducer;
    if (agencyOverviewData) {
      const matchedRow = [...agencyOverviewData.leaderboard, ...agencyOverviewData.ownerRows].find((row: any) => row.id === activeUserId);
      if (matchedRow?.whatIf?.mtd) {
        const engine = matchedRow.whatIf.mtd;
        return {
          reqApps: engine.reqApps, reqQuotes: engine.reqQuotes, reqTouches: engine.reqTouches,
          commissionPerApp: engine.commissionPerApp, isLoading: false,
        };
      }
    }

    // FALLBACK ENGINE - only reached when agencyOverviewData isn't available at all (roles below
    // canViewAgencyMtd, e.g. plain producers, who have no Agency MTD page to cross-check against
    // in the first place, so a mismatch here is unobservable). Kept as the same dynamic-avg-
    // premium/blended-rate approximation this widget always used (with agencyEffectiveRates now
    // driving blendedCommRate's own no-plan fallback - see that memo above), purely so this widget
    // never goes blank for those roles.
    const lines = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, lines);

    let agencyTotalPremium = 0, agencyTotalApps = 0;
    monthPolicies.forEach((pol: any) => {
      if (pol.status !== 'bound' && pol.status !== 'issued') return;
      if (pol.is_renewal) return; // Scoreboard/What-If math is New Business only.
      const parentLine = getParentLine(pol.product_line);
      if (!(PARENT_CATEGORIES as readonly string[]).includes(parentLine)) return;
      agencyTotalPremium += Number(pol.premium_amount) || 0;
      agencyTotalApps += 1;
    });
    const dynamicAvgPremiumPerApp = agencyTotalApps > 0 ? agencyTotalPremium / agencyTotalApps : 0;

    const ownAvgPremiumPerApp = stats.monthBound > 0 ? stats.monthPremium / stats.monthBound : dynamicAvgPremiumPerApp;
    const commissionPerApp = ownAvgPremiumPerApp * blendedCommRate;
    // Last-resort floor only - unreachable in normal operation now that blendedCommRate's own
    // no-plan fallback is driven by agencyEffectiveRates instead of a flat constant; this only
    // guards a literal 0/NaN if the agency has zero premium history at all (brand-new agency).
    const safeCommissionPerApp = commissionPerApp > 0 ? commissionPerApp : 85;

    const closeRateDec = stats.monthQuotes > 0 ? (stats.monthBound / stats.monthQuotes) : 0.20;
    const quoteRateDec = stats.monthTouches > 0 ? (stats.monthQuotes / stats.monthTouches) : 0.10;

    const reqApps = Math.max(1, Math.ceil(whatIfCommission / safeCommissionPerApp));
    const reqQuotes = Math.max(1, Math.ceil(reqApps / closeRateDec));
    const reqTouches = Math.max(1, Math.ceil(reqQuotes / quoteRateDec));

    return { reqApps, reqQuotes, reqTouches, commissionPerApp: safeCommissionPerApp, isLoading: false };
  }, [monthPolicies, agencySettings, stats, blendedCommRate, whatIfCommission, compPlansLoaded, agencyOverviewData, selectedProducer, profile]);

  const lifeOverviewData = useMemo(() => {
    if (!profile || !canViewLifeModule) return null;
    
    const linesDict = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    const getParentLine = (line: string) => resolveParentLine(line, linesDict);

    const targetDate = overviewMonth ? new Date(`${overviewMonth}-02T00:00:00`) : new Date();
    const targetYear = targetDate.getFullYear();
    const targetMonthNum = targetDate.getMonth();

    let totals = { monthWritten: 0, monthIssued: 0, monthPremium: 0, monthQuotes: 0 };
    
    // NOTE: runs over the FULL team (owner included) - `totals` below is mutated as a side
    // effect inside this callback (totals.monthQuotes++, etc.), and the owner's Life production
    // must keep rolling up into that macro total. Owner/admin is filtered out of the returned
    // `leaderboard` array only, right before the final return statement below.
    const perMemberLifeRows = team.map(member => {
      let mWritten = 0, mIssued = 0, mPremium = 0, mQuotes = 0;
      let ytdApps = 0, ytdPrem = 0;
      
      filteredPolicies.forEach(pol => {
        const parentLine = getParentLine(pol.product_line);
        if (pol.user_id !== member.id || parentLine !== 'Life') return;
        // Two distinct dates on purpose: mQuotes/monthQuotes counts every Life app that entered the
        // pipeline this month regardless of status (a "was this quoted this month" question, so it
        // must key off the quote date - written_at, unaffected by a later bind), while
        // mWritten/mIssued/ytdApps below ask "was this actually bound/issued this month/year"
        // (bound_at - the real bind date). Blending these into one date, as before, made a policy
        // quoted in one month but bound the next miscount as written+issued in its ORIGINAL quote
        // month instead of the month it was actually bound.
        const quoteDate = new Date(pol.written_at || pol.logged_at);
        const boundDate = new Date(pol.bound_at || pol.written_at || pol.logged_at);
        
        if (quoteDate.getFullYear() === targetYear && quoteDate.getMonth() === targetMonthNum) {
          mQuotes++; totals.monthQuotes++;
        }
        if (boundDate.getFullYear() === targetYear && boundDate.getMonth() === targetMonthNum) {
          if (pol.status === 'issued') { mIssued++; totals.monthIssued++; mWritten++; totals.monthWritten++; mPremium += Number(pol.premium_amount); totals.monthPremium += Number(pol.premium_amount); } 
          else if (pol.status === 'bound') { mWritten++; totals.monthWritten++; mPremium += Number(pol.premium_amount); totals.monthPremium += Number(pol.premium_amount); }
        }

        if (boundDate.getFullYear() === targetYear && (pol.status === 'bound' || pol.status === 'issued')) {
            ytdApps++;
            ytdPrem += Number(pol.premium_amount);
        }
      });

      // Fold in this member's onboarding "starting YTD" Life baseline (profiles.starting_ytd_life_*)
      // so the Life Module's Annual Progress bars don't start at zero for an agency that hasn't
      // logged real Life policies yet — mirrors the same blend used everywhere else.
      const lifeBaseline = memberYtdBaseline(member, targetYear);
      ytdApps += lifeBaseline.lifeApps;
      ytdPrem += lifeBaseline.lifePremium;

      return { ...member, lifeWritten: mWritten, lifeIssued: mIssued, lifePremium: mPremium, lifeQuotes: mQuotes, closeRate: mQuotes > 0 ? ((mWritten / mQuotes) * 100).toFixed(1) : "0.0", ytdApps, ytdPrem };
    });

    // The aggregate feed has no row ids or client identifiers, so a granted non-manager works only
    // their own pending Life apps, from the Scoreboard pipeline.
    const pendingSource = agencyScope === 'full'
      ? filteredPolicies
      : pipeline.filter((p: any) => p.user_id === profile.id && (globalOfficeFilter === 'all' || p.office_id === globalOfficeFilter));
    const pendingPipeline = pendingSource.filter((p: any) => {
       const parentLine = getParentLine(p.product_line);
       // "Not Taken/Declined" is a terminal outcome, not a pending one - exclude it alongside issued.
       return parentLine === 'Life' && p.status !== 'issued' && p.status !== 'not_taken';
    });
    // Owner/admin excluded here (not from perMemberLifeRows/totals above) - see the note at the
    // top of this memo. Their Life production already counted toward every `totals` figure above.
    const lifeLeaderboard = perMemberLifeRows.filter(row => !isOwnerLevelRole(row.role));

    return { totals, leaderboard: lifeLeaderboard.sort((a, b) => b.lifePremium - a.lifePremium), pendingPipeline };
  }, [filteredPolicies, team, profile, overviewMonth, agencySettings, canViewLifeModule, agencyScope, pipeline, globalOfficeFilter]);

  // NOTE: the old ytdOverviewData/revenueOverviewData useMemos (YTD Projections
  // + Revenue & VC math) that used to live here have moved into the owner-only
  // "Agent Dashboard" tab's own component, components/AgentDashboardTab.tsx —
  // see that file's header comment. They're intentionally not recomputed in
  // this giant shared component anymore now that nothing here renders them.

  // Custom Corporate Targets — enrich the raw builder rows with live progress, then split
  // by display_location so the Scoreboard only ever sees the team-visible set and the
  // Revenue tab only ever sees the owner-only set (routing lives in the DB column itself).
  const enrichedCustomTargets = useMemo(() => {
    const linesDict = agencySettings?.custom_product_lines || DEFAULT_PRODUCT_LINES;
    return enrichCustomTargets(customTargets, customTargetActivities, customTargetPolicies, linesDict, offices);
  }, [customTargets, customTargetActivities, customTargetPolicies, agencySettings, offices]);

  const scoreboardCustomTargets = useMemo(
    () => enrichedCustomTargets.filter(t => t.display_location === 'scoreboard'),
    [enrichedCustomTargets]
  );

  if (loading) return <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-slate-800/50 text-gray-500 dark:text-slate-400">Loading Centravity HQ...</div>;

  // Signed in, but fetchProfile hit a real Supabase error (network/RLS/etc) — NOT a
  // missing-row case, since that's now handled by the onboarding gatekeeper redirect
  // above. Showing the generic login form here would be misleading — the user IS
  // authenticated, we just couldn't load their row. Surface that distinctly with a retry.
  if (session && !profile && profileLoadError) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-slate-800/50 flex flex-col items-center justify-center px-4 text-center">
        <AlertCircle className="text-amber-500 mb-4" size={48} />
        <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100 mb-2">We couldn't load your account</h2>
        <p className="text-sm text-gray-500 dark:text-slate-400 max-w-sm mb-6">{profileLoadError}</p>
        <div className="flex gap-3">
          <button
            onClick={() => { setLoading(true); fetchProfile(session.user?.id, { force: true }); }}
            className="px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 transition"
          >
            Try Again
          </button>
          <button
            onClick={async () => { await supabase.auth.signOut(signOutOptions()); }}
            className="px-4 py-2 rounded-lg border border-gray-200 dark:border-slate-800 text-gray-600 dark:text-slate-400 text-sm font-semibold hover:bg-gray-50 dark:hover:bg-slate-800 transition"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  if (!session || !profile) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-slate-800/50 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
        <GlobalStyles />
        {toastMessage && (
          // z-[200]: must always render above every modal backdrop in the app (the highest of
          // which is z-[60] in SettingsTab) so an error toast fired while a modal is open (e.g. a
          // failed bind submitted from the Log Activity modal) is never hidden behind it.
          <div className={`fixed top-4 right-4 z-[200] flex items-center gap-2 px-4 py-3 rounded-lg shadow-lg text-white max-w-md ${toastMessage.type === 'success' ? 'bg-green-600' : 'bg-red-600'} transition-all animate-in slide-in-from-top-2`}>
            {toastMessage.type === 'success' ? <CheckCircle2 size={20} className="shrink-0" /> : <AlertCircle size={20} className="shrink-0" />}
            <span className="font-medium">{toastMessage.msg}</span>
            <button type="button" onClick={() => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); setToastMessage(null); }} className="ml-1 shrink-0 opacity-80 hover:opacity-100" aria-label="Dismiss">
              <X size={16} />
            </button>
          </div>
        )}
        
        <div className="sm:mx-auto sm:w-full sm:max-w-md">
          <div className="flex justify-center mb-6">
            <ShieldCheck className="text-blue-600" size={48} />
          </div>
          <h2 className="mt-6 text-center text-3xl font-extrabold text-gray-900 dark:text-slate-100">
            {authMode === 'login' ? 'Sign in to Centravity' : 
             authMode === 'register_owner' ? 'Register New Agency' : 
             authMode === 'forgot_password' ? 'Reset Password' :
             authMode === 'reset_password' ? 'Set New Password' :
             'Join Existing Agency'}
          </h2>
          <p className="mt-2 text-center text-sm text-gray-600 dark:text-slate-400">
            {authMode === 'login' ? (
              <>Don't have an account? <button onClick={() => setAuthMode('register_owner')} className="font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-400">Register as Agency Owner</button> or <button onClick={() => setAuthMode('register_producer')} className="font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-400">Join as Producer</button></>
            ) : authMode === 'forgot_password' ? (
              <>Remembered it? <button onClick={() => setAuthMode('login')} className="font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-400">Back to Sign In</button></>
            ) : authMode === 'reset_password' ? (
              "Please enter your new password below."
            ) : (
              <>Already have an account? <button onClick={() => setAuthMode('login')} className="font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-400">Sign in</button></>
            )}
          </p>
        </div>

        <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
          <div className="bg-white dark:bg-slate-900 py-8 px-4 shadow sm:rounded-lg sm:px-10">
            {authError && <div className="mb-4 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-red-600 dark:text-red-400 px-4 py-3 rounded-lg text-sm">{authError}</div>}
            
            <form onSubmit={
              authMode === 'forgot_password' ? handleForgotPassword :
              authMode === 'reset_password' ? handleUpdatePassword :
              handleAuth
            } className="space-y-6">
              
              {(authMode === 'register_owner' || authMode === 'register_producer') && (
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">First Name</label>
                    <input type="text" required value={firstName} onChange={e => setFirstName(e.target.value)} className="mt-1 block w-full border border-gray-300 dark:border-slate-600 rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:focus:border-blue-500 sm:text-sm dark:text-slate-100" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">Last Name</label>
                    <input type="text" required value={lastName} onChange={e => setLastName(e.target.value)} className="mt-1 block w-full border border-gray-300 dark:border-slate-600 rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:focus:border-blue-500 sm:text-sm dark:text-slate-100" />
                  </div>
                </div>
              )}

              {authMode === 'register_owner' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">Agency Name</label>
                  <input type="text" required value={agencyName} onChange={e => setAgencyName(e.target.value)} className="mt-1 block w-full border border-gray-300 dark:border-slate-600 rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:focus:border-blue-500 sm:text-sm dark:text-slate-100" />
                </div>
              )}

              {authMode === 'register_producer' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">Agency Invite Code (Required)</label>
                  <input type="text" required value={inviteCode} onChange={e => setInviteCode(e.target.value)} className="mt-1 block w-full border border-gray-300 dark:border-slate-600 rounded-md shadow-sm py-2 px-3 focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:focus:border-blue-500 sm:text-sm font-mono text-center dark:text-slate-100" placeholder="e.g. f47ac10b-58cc-4372-a567-0e02b2c3d479" />
                  <p className="mt-2 text-xs text-gray-500 dark:text-slate-400 text-center">Get this UUID from your Agency Owner.</p>
                </div>
              )}

              {authMode !== 'reset_password' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">Email address</label>
                  <div className="mt-1">
                    <input type="email" required value={email} onChange={e => setEmail(e.target.value)} className="appearance-none block w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:focus:border-blue-500 sm:text-sm dark:text-slate-100" />
                  </div>
                </div>
              )}

              {authMode !== 'forgot_password' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-slate-300">
                    {authMode === 'reset_password' ? 'New Password' : 'Password'}
                  </label>
                  <div className="mt-1">
                    <input type="password" required value={password} onChange={e => setPassword(e.target.value)} className="appearance-none block w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-md shadow-sm placeholder-gray-400 focus:outline-none focus:ring-blue-500 focus:border-blue-500 dark:focus:border-blue-500 sm:text-sm dark:text-slate-100" />
                  </div>
                </div>
              )}

              {authMode === 'login' && (
                <div className="flex items-center justify-between mt-2">
                   <div className="text-sm">
                      <button type="button" onClick={() => setAuthMode('forgot_password')} className="font-medium text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-500">
                        Forgot your password?
                      </button>
                   </div>
                </div>
              )}

              <div>
                <button type="submit" disabled={isLoggingIn} className="w-full flex justify-center py-2 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50">
                  {isLoggingIn ? 'Processing...' : 
                   authMode === 'login' ? 'Sign in' : 
                   authMode === 'forgot_password' ? 'Send Recovery Email' :
                   authMode === 'reset_password' ? 'Update Password' :
                   'Register Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    // No longer the page's own top-level wrapper — app/dashboard/layout.tsx's
    // shell (sidebar + top header) now owns that; this is just the content
    // pane nested inside it, so `min-h-full` (not `min-h-screen`) and no
    // flex-row (the sidebar that used to sit beside `<main>` here moved out
    // to the shell too).
    <div className="min-h-full bg-gray-50 dark:bg-slate-950">
      <GlobalStyles />
      
      {/* GLOBAL BIND CELEBRATION */}
      {bindCelebration && (
        <div className="fixed inset-0 pointer-events-none z-[100] flex items-start justify-center pt-8">
          <div className="bg-white dark:bg-slate-900 px-8 py-6 rounded-3xl shadow-2xl border-[3px] border-emerald-500 animate-in slide-in-from-top-10 zoom-in-95 duration-500 flex items-center gap-5">
            <div className="h-16 w-16 bg-emerald-100 dark:bg-emerald-500/15 rounded-full flex items-center justify-center animate-bounce">
              <Sparkles className="text-emerald-600 w-8 h-8" />
            </div>
            <div>
              <h3 className="text-2xl font-black text-gray-900 dark:text-slate-100 tracking-tight uppercase">Policy Bound! 🔥</h3>
              <p className="text-gray-600 dark:text-slate-400 font-medium text-lg mt-1">
                <strong className="text-emerald-600">{bindCelebration.name}</strong> just crushed a new <strong className="text-gray-900 dark:text-slate-100">{bindCelebration.line}</strong> policy!
              </p>
            </div>
          </div>
        </div>
      )}

      {/* COMPACT-VIEW QUICK ACTIONS DOCK — see components/dashboard/QuickActionsBar.tsx
          for why lg:hidden (not md:hidden) and why service reps get different
          labels/activity types wired to the last two buttons. */}
      {profile && !isBookkeeper && (
        <QuickActionsBar
          isService={profile.role === 'service'}
          onLogInboundCall={logInboundCall}
          onLogOutboundCall={() => logTouchpoint('call')}
          onLogOutboundText={() => logTouchpoint('text')}
          onLogContact={logContact}
          onOpenQuoteModal={() => openLogModal(profile.role === 'service' ? 'complex_res' : 'quote')}
          onOpenBoundModal={() => openLogModal(profile.role === 'service' ? 'cross_sell' : 'bound')}
        />
      )}

      {toastMessage && (
        // z-[200]: see the matching comment on the other toastMessage render above - must beat
        // every modal backdrop (max z-[60] today) so errors are never hidden behind an open modal.
        <div className={`fixed top-4 right-4 z-[200] flex items-center gap-2 px-4 py-3 rounded-lg shadow-lg text-white max-w-md ${toastMessage.type === 'success' ? 'bg-green-600' : 'bg-red-600'} transition-all animate-in slide-in-from-top-2`}>
          {toastMessage.type === 'success' ? <CheckCircle2 size={20} className="shrink-0" /> : <AlertCircle size={20} className="shrink-0" />}
          <span className="font-medium">{toastMessage.msg}</span>
          <button type="button" onClick={() => { if (toastTimerRef.current) clearTimeout(toastTimerRef.current); setToastMessage(null); }} className="ml-1 shrink-0 opacity-80 hover:opacity-100" aria-label="Dismiss">
            <X size={16} />
          </button>
        </div>
      )}

      <main className="flex-1 p-6 md:p-10">
        {/* DYNAMIC RBAC LOCATION SELECTOR — used to live at the top of the
            sidebar, but that's now app/dashboard/layout.tsx's persistent
            shell, which doesn't have access to (or need to duplicate) the
            `offices` list this page already fetches. Living here instead
            keeps it exactly as functional, just relocated to the top of the
            content it actually filters. */}
        {(canViewAgencyDash || canViewTeamComm) && offices.length > 0 && (
          <div className="mb-6 max-w-xs">
            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2 block">Global Location View</label>
            <select 
              value={globalOfficeFilter} 
              onChange={e => {
                setGlobalOfficeFilter(e.target.value);
                setSelectedOffice(e.target.value); 
              }}
              className="w-full p-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 rounded-xl text-sm font-bold text-gray-800 dark:text-slate-200 outline-none focus:ring-2 focus:ring-blue-600 shadow-sm"
            >
              <option value="all">🌍 All Locations</option>
              {offices.map((o: any) => <option key={o.id} value={o.id}>📍 {o.name}</option>)}
            </select>
          </div>
        )}

        {activeTab === 'dashboard' && !isBookkeeper && <DashboardTab
          profile={profile} team={team} archivedTeam={archivedTeam} stats={stats} chartData={chartData} pipeline={pipeline} commissionData={commissionData} teamCommissions={teamCommissions}
          dailyQuoteRate={stats.todayTouches > 0 ? ((stats.todayQuotes / stats.todayTouches) * 100).toFixed(1) : "0.0"} 
          dailyCloseRate={stats.todayQuotes > 0 ? ((stats.todayBound / stats.todayQuotes) * 100).toFixed(1) : "0.0"} 
          monthQuoteRate={stats.monthTouches > 0 ? ((stats.monthQuotes / stats.monthTouches) * 100).toFixed(1) : "0.0"} 
          monthCloseRate={stats.monthQuotes > 0 ? ((stats.monthBound / stats.monthQuotes) * 100).toFixed(1) : "0.0"} 
          whatIfCommission={whatIfCommission} setWhatIfCommission={setWhatIfCommission} 
          reqTouches={personalWhatIf.reqTouches} 
          reqQuotes={personalWhatIf.reqQuotes} 
          reqApps={personalWhatIf.reqApps} 
          whatIfLoading={personalWhatIf.isLoading} 
          logTouchpoint={logTouchpoint} logInboundCall={logInboundCall} logContact={logContact} openLogModal={openLogModal} openBackdateModal={openBackdateModal} openPivotModal={openPivotModal} openReviewModal={openReviewModal} openIpsApptModal={ipsLicensing.enabled ? openIpsApptModal : undefined} 
          fetchDashboardData={(pId: any, aId: any) => fetchDashboardData(pId, aId, agencySettings)} 
          fetchPipeline={fetchPipeline} updatePolicyStatus={updatePolicyStatus} 
          selectedProducer={selectedProducer} setSelectedProducer={setSelectedProducer} 
          agencySettings={agencySettings} agencyStats={agencyStats}
          offices={offices} selectedOffice={selectedOffice} setSelectedOffice={setSelectedOffice} 
          customTargets={scoreboardCustomTargets}
          onSendToSparring={sendNotSoldDealToSparring}
          peerCreditOptions={peerCreditOptions} logForUserId={logForUserId} setLogForUserId={setLogForUserId}
        />}

        {activeTab === 'gameplan' && !isBookkeeper && profile && <GameplanTab
          profile={profile} team={team} agencySettings={agencySettings} offices={offices} officeId={globalOfficeFilter}
          canViewTeamComm={canViewTeamComm} canManageSettings={canManageSettings} excludeVul={ipsLicensing.vulSplit}
          onSaveTargets={saveProducerGoals} showToast={showToast}
          onStartSpar={(seed) => { setPendingSparringSeed(seed); setActiveTab('coaching'); }}
        />}

        {activeTab === 'agent' && isStrictOwner && <AgentDashboardTab globalOfficeId={globalOfficeFilter} />}

        {activeTab === 'performance' && !isBookkeeper && <MyPerformanceTab 
          profile={profile} stats={stats} chartData={chartData} agencySettings={agencySettings} 
          team={team} selectedProducer={selectedProducer} setSelectedProducer={setSelectedProducer} 
          offices={offices} selectedOffice={selectedOffice} setSelectedOffice={setSelectedOffice}
          teamRankPolicies={agencyScope ? agencyPolicies : null} rankYear={Number(overviewMonth.slice(0, 4))}
          teamRankLoading={!agencyOverviewLoaded}
        />}

        {activeTab === 'ips' && canViewIps && !isBookkeeper && <IpsProductionTab
          profile={profile} team={team} offices={offices}
          initialOfficeId={globalOfficeFilter} showToast={showToast} agencySettings={agencySettings}
        />}

        {activeTab === 'commission' && <CommissionTab profile={profile} stats={stats} commissionData={commissionData} manualBonuses={manualBonuses} addManualBonus={addManualBonus} deleteManualBonus={deleteManualBonus} commissionMonth={commissionMonth} setCommissionMonth={setCommissionMonth} team={team} selectedProducer={selectedProducer} setSelectedProducer={setSelectedProducer} teamCommissions={teamCommissions} commissionPolicies={plCommissionPolicies} agencySettings={agencySettings} officeId={commissionOfficeId} officeLabel={commissionOfficeLabel} offices={offices} updatePolicyStatus={updatePolicyStatus} canManagePolicies={canManageAgencyRows(profile, agencySettings)} />}
        
        {activeTab === 'ledger' && !isBookkeeper && <LedgerTab profile={profile} team={team} offices={offices} agencySettings={agencySettings} ledgerOfficeId={selectedOffice !== 'all' ? selectedOffice : globalOfficeFilter} showToast={showToast} ledgerActivities={ledgerActivities} ledgerPolicies={ledgerPolicies} ledgerDateFilter={ledgerDateFilter} setLedgerDateFilter={setLedgerDateFilter} ledgerCustomStart={ledgerCustomStart} setLedgerCustomStart={setLedgerCustomStart} ledgerCustomEnd={ledgerCustomEnd} setLedgerCustomEnd={setLedgerCustomEnd} ledgerProducerFilter={ledgerProducerFilter} setLedgerProducerFilter={setLedgerProducerFilter} ledgerLoading={ledgerLoading} fetchLedgerData={fetchLedgerData} deleteActivity={deleteActivity} deletePolicy={deletePolicy} deleteActivitiesBulk={deleteActivitiesBulk} deletePoliciesBulk={deletePoliciesBulk} updateLedgerActivity={updateLedgerActivity} updateLedgerPolicy={updateLedgerPolicy} />}

        {activeTab === 'reports' && canViewReports && !isBookkeeper && <ReportsTab team={team} profile={profile} agencySettings={agencySettings} officeFilter={globalOfficeFilter} officeLabel={globalOfficeLabel} />}

        {activeTab === 'coaching' && !isBookkeeper && <CoachingTab profile={profile} team={team} offices={offices} agencySettings={agencySettings} pipeline={pipeline} showToast={showToast} pendingSparringSeed={pendingSparringSeed} onSparringSeedConsumed={() => setPendingSparringSeed(null)} canEditGoals={canManageSettings} onSaveProducerGoals={saveProducerGoals} conversionMetricsData={conversionMetricsData} />}
        
        {activeTab === 'weekly' && canViewWeeklyRank && !isBookkeeper && weeklyOverviewData && <WeeklyRankTab 
          weeklyOverviewData={weeklyOverviewData} 
          selectedWeekStart={selectedWeekStart} 
          setSelectedWeekStart={setSelectedWeekStart} 
          profile={profile} 
          agencySettings={agencySettings} 
          officeLabel={globalOfficeLabel}
          exportReady={reportDataReady}
        />}
        {activeTab === 'agency' && canViewAgencyMtd && !isBookkeeper && !agencyOverviewData && !compPlansLoaded && (
          // RACE-CONDITION GUARD: agencyOverviewData intentionally returns null until compPlans has
          // settled (see its own guard for the full rationale) - show an explicit loading state here
          // instead of a blank tab while that fetch finishes (typically well under a second).
          <div className="p-10 text-center text-sm font-bold text-gray-400 animate-pulse">Syncing comp plan data…</div>
        )}
        {activeTab === 'agency' && canViewAgencyMtd && !isBookkeeper && agencyOverviewData && <AgencyOverviewTab agencyOverviewData={agencyOverviewData} expandedProducerId={expandedProducerId} setExpandedProducerId={setExpandedProducerId} whatIfCommission={whatIfCommission} setWhatIfCommission={setWhatIfCommission} generateCoachingInsight={generateCoachingInsight} isGeneratingAi={isGeneratingAi} aiInsights={aiInsights} overviewMonth={overviewMonth} setOverviewMonth={setOverviewMonth} fetchAgencyOverview={fetchAgencyOverview} profile={profile} agencySettings={agencySettings} dateFilterMode={dateFilterMode} setDateFilterMode={setDateFilterMode} officeLabel={globalOfficeLabel} exportReady={reportDataReady} />}
        {activeTab === 'life' && canViewLifeModule && !isBookkeeper && lifeOverviewData && <LifeTab lifeOverviewData={lifeOverviewData} team={team} updatePolicyStatus={updatePolicyStatus} overviewMonth={overviewMonth} setOverviewMonth={setOverviewMonth} fetchAgencyOverview={fetchAgencyOverview} profile={profile} />}
        
        {activeTab === 'settings' && canManageSettings && !isBookkeeper && (
          <SettingsTab 
            profile={profile} team={team} setTeam={setTeam} offices={offices} compPlans={compPlans} 
            handleAddLocation={handleAddLocation} handleUpdateLocation={handleUpdateLocation} handleDeleteLocation={handleDeleteLocation} 
            handleSaveCompPlan={handleSaveCompPlan} handleDeleteCompPlan={handleDeleteCompPlan} 
            agencySettings={agencySettings} setAgencySettings={setAgencySettings} handleSaveTeamTargets={handleSaveTeamTargets} 
            handleUpdateRole={handleUpdateRole} showToast={showToast} 
            handleSaveOfficeGoals={handleSaveOfficeGoals}
            archivedTeam={archivedTeam} handleArchiveTeamMember={handleArchiveTeamMember} handleReactivateTeamMember={handleReactivateTeamMember}
            teamInvites={teamInvites} fetchTeamInvites={fetchTeamInvites} handleRevokeInvite={handleRevokeInvite}
            customTargets={customTargets} handleSaveCustomTarget={handleSaveCustomTarget} handleDeleteCustomTarget={handleDeleteCustomTarget}
            conversionMetricsData={conversionMetricsData}
            
            bulkProducerId={bulkProducerId} setBulkProducerId={setBulkProducerId}
            bulkMonth={bulkMonth} setBulkMonth={setBulkMonth}
            bulkTouches={bulkTouches} setBulkTouches={setBulkTouches}
            bulkData={bulkData} setBulkData={setBulkData}
            isImporting={isImporting} submitHistoricalData={submitHistoricalData} 
            bulkOfficeId={bulkOfficeId} setBulkOfficeId={setBulkOfficeId}
            handleCsvUpload={handleCsvUpload}
            onHistoricalDataSaved={refreshAfterHistoricalEdit}
            onPlanDeployed={refreshAfterPlanDeploy}
            setOffices={setOffices}
            onIpsSettingsSaved={() => refreshShellUser?.()}
          />
        )}
        {activeTab === 'training' && !isBookkeeper && <TrainingTab profile={profile} />}
        {activeTab === 'feedback' && !isBookkeeper && <FeedbackTab profile={profile} showToast={showToast} />}
        {activeTab === 'profile' && profile && (
          <MyProfileTab
            profile={profile}
            onProfileSaved={(updated: Partial<Profile>) => {
              setProfile((prev) => (prev ? { ...prev, ...updated } : prev));
              refreshShellUser?.();
            }}
            showToast={showToast}
          />
        )}
      </main>

      {/* MODALS */}
      {isLoggingModalOpen && profile && (
        <LogActivityModal
          isOpen={isLoggingModalOpen}
          loggingType={loggingType}
          initialDate={logModalInitialDate}
          profile={profile}
          agencySettings={agencySettings}
          offices={offices}
          quotedPipeline={pipeline.filter(p => p.status === 'quoted')}
          onClose={() => setIsLoggingModalOpen(false)}
          onSuccess={handleLogActivitySuccess}
          onError={(msg) => showToast(msg, 'error')}
          creditOptions={peerCreditOptions}
          defaultCreditToId={logForUserId || profile.id}
          onBound={({ creditUserId, policyIds }) => showBindEstimate(creditUserId, policyIds)}
        />
      )}

      {bindEstimate && <BindCommissionPopup result={bindEstimate} onClose={() => setBindEstimate(null)} />}

      {isPivotModalOpen && profile && (
        <PivotModal
          isOpen={isPivotModalOpen}
          profile={profile}
          agencySettings={agencySettings}
          creditOptions={peerCreditOptions}
          defaultCreditToId={logForUserId || profile.id}
          onClose={() => setIsPivotModalOpen(false)}
          onSuccess={handlePivotReviewSuccess}
          onError={(msg) => showToast(msg, 'error')}
        />
      )}

      {isReviewModalOpen && profile && (
        <AskForReviewModal
          isOpen={isReviewModalOpen}
          profile={profile}
          onClose={() => setIsReviewModalOpen(false)}
          onSuccess={handlePivotReviewSuccess}
          onError={(msg) => showToast(msg, 'error')}
        />
      )}

      {isIpsApptModalOpen && profile && ipsLicensing.enabled && (
        <ScheduledIpsApptModal
          isOpen={isIpsApptModalOpen}
          profile={profile}
          creditOptions={ipsApptCreditOptions}
          activeOfficeId={selectedOffice !== 'all' ? selectedOffice : globalOfficeFilter}
          onClose={() => setIsIpsApptModalOpen(false)}
          onSuccess={handleIpsApptSuccess}
          onError={(msg) => showToast(msg, 'error')}
        />
      )}

      {isBackdateModalOpen && (
        <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-sm w-full p-6 animate-in zoom-in-95 duration-200">
            <h2 className="text-xl font-bold text-gray-900 dark:text-slate-100 mb-1 flex items-center gap-2"><CalendarDays className="text-blue-600" size={22}/> Log Past Data</h2>
            <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">
              {profile?.role === 'service'
                ? 'Forgot to log a complex resolution or a cross-sell? Pick the date, then choose which one below — it opens the full form pre-dated.'
                : 'Forgot to log a quote or a bound app? Pick the date, then choose which one below — it opens the full form pre-dated.'}
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Date</label>
                <input type="date" required max={todayDateStr()} value={backdateDate} onChange={e => setBackdateDate(e.target.value)} className="w-full p-2.5 bg-gray-50 dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-blue-600 text-sm font-bold dark:text-slate-100" />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">What are you logging?</label>
                {/* Mirrors DashboardTab.tsx's "Log Activity" menu, which relabels the same two
                    slots to Complex Resolution/Cross-Sell for Service - producers/managers keep
                    Quote/Bound. Without this, a Service rep backdating an entry only ever saw
                    "Quote"/"Bound (App)", neither of which is a thing Service logs. */}
                <div className="flex gap-3">
                  {profile?.role === 'service' ? (
                    <>
                      <button type="button" onClick={() => startBackdatedEntry('complex_res')} className="flex-1 flex flex-col items-center gap-1.5 py-3.5 rounded-lg border-2 border-purple-200 dark:border-purple-500/30 hover:border-purple-500 dark:hover:border-purple-500 hover:bg-purple-50 dark:hover:bg-purple-500/20 text-purple-700 dark:text-purple-300 font-bold text-sm transition-all">
                        <RefreshCw size={18}/> Complex Resolution
                      </button>
                      <button type="button" onClick={() => startBackdatedEntry('cross_sell')} className="flex-1 flex flex-col items-center gap-1.5 py-3.5 rounded-lg border-2 border-emerald-200 dark:border-emerald-500/30 hover:border-emerald-500 dark:hover:border-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold text-sm transition-all">
                        <Users size={18}/> Cross-Sell
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => startBackdatedEntry('quote')} className="flex-1 flex flex-col items-center gap-1.5 py-3.5 rounded-lg border-2 border-purple-200 dark:border-purple-500/30 hover:border-purple-500 dark:hover:border-purple-500 hover:bg-purple-50 dark:hover:bg-purple-500/20 text-purple-700 dark:text-purple-300 font-bold text-sm transition-all">
                        <FileText size={18}/> Quote
                      </button>
                      <button type="button" onClick={() => startBackdatedEntry('bound')} className="flex-1 flex flex-col items-center gap-1.5 py-3.5 rounded-lg border-2 border-emerald-200 dark:border-emerald-500/30 hover:border-emerald-500 dark:hover:border-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold text-sm transition-all">
                        <ShieldCheck size={18}/> Bound (App)
                      </button>
                    </>
                  )}
                </div>
              </div>

              <p className="text-xs text-gray-400">
                {profile?.role === 'service'
                  ? <>Opens the full Complex Resolution / Cross-Sell form, pre-dated to {new Date(`${backdateDate}T00:00:00`).toLocaleDateString()} — it routes to the activities table with that backdated timestamp.</>
                  : <>Opens the full Quote / Bound form, pre-dated to {new Date(`${backdateDate}T00:00:00`).toLocaleDateString()} — product line, premium, and payment cycle all apply as normal, and it routes to the activities table with that backdated timestamp.</>}
              </p>

              <div className="pt-2">
                <button type="button" onClick={() => setIsBackdateModalOpen(false)} className="w-full py-3 px-4 bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors">Cancel</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}