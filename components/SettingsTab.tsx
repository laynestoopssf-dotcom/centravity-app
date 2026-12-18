import React, { useState, useEffect, useMemo } from 'react';
import { Save, Plus, Trash2, MapPin, Users, Briefcase, TrendingUp, DollarSign, DownloadCloud, X, Copy, Trophy, Plane, Compass, AlertCircle, RefreshCw, Target, Tag, Shield, CheckCircle2, XCircle, Globe, Bell, Sparkles, UploadCloud, FileSpreadsheet, Archive, ArchiveRestore, Percent, HeartPulse, CreditCard, ToggleLeft, CalendarRange, UserPlus, Mail, Send, Ban, Loader2 } from 'lucide-react';
import { supabase } from '../utils/supabase';
import { isOwnerLevelRole, canEditHistoricalData, canManageCompPlans } from '../utils/roles';
import { peerLoggingAvailable } from '../utils/peerLogging';
import { DEFAULT_COMMISSION_RATES, resolveCommissionRates, type LifeSubType, type HealthSubType } from '../utils/commissionRates';
import StartTrialPanel from './billing/StartTrialPanel';
import Beta1ConvertPanel from './billing/Beta1ConvertPanel';
import ManageBillingButton from './billing/ManageBillingButton';
import SetUpBillingButton from './billing/SetUpBillingButton';
import CohortControlCard from './settings/CohortControlCard';
import { COHORT_LABELS, LIVE_SUBSCRIPTION_STATUSES, billingCta, type CohortTier } from '../utils/billingPlans';
import { createTeamInvite, resendTeamInviteEmail } from '../app/actions/teamInvites';
import type { TeamInviteRole } from '../app/actions/teamInvites.types';
import { CUSTOM_TARGET_METRICS, CUSTOM_TARGET_PERIODS, getMetricDef, type CustomTargetRow } from '../utils/customTargets';
import InfoTooltip from './ui/InfoTooltip';
import AnnualPlanEditor from './settings/AnnualPlanEditor';
import Aec2ConfigEditor from './aec/Aec2ConfigEditor';
import { AEC2_START_YEAR, isAec2Year, normalizeAec2Config, validateAec2Config } from '../utils/aec2Math';
import { consumeSettingsSection, peekSettingsSection, SETTINGS_SECTION_EVENT } from '../utils/settingsDeepLink';
import FormattedNumberInput from './ui/FormattedNumberInput';
import ProfileAvatar from './ui/ProfileAvatar';
import HistoricalYtdEditor from './dashboard/HistoricalYtdEditor';
import { sanitizeProductionDays, deriveProducerGoals, goalFieldsFromReverseGoals, DAILY_WEEKLY_GOAL_FIELDS, type DerivedProducerGoals } from '../utils/goalMath';
import { GoalModeHeader, ProducerGoalColumns } from './goals/ProducerGoalControls';
import { formatConversionPct } from '../utils/ratioMath';
import { setProfileIarAuthorized, setProfileRegisteredRep } from '../utils/ipsApi';
import { resolveIpsLicensing } from '../utils/ipsCommissionMath';
import IpsSecuritiesSettings from './settings/IpsSecuritiesSettings';

// Mirrors Stripe's own Subscription.status enum (see
// app/actions/stripeAdmin.ts / app/api/stripe/webhook/route.ts, which write
// this column verbatim from the Subscription object) so this never drifts
// into a second, locally-invented status vocabulary.
const SUBSCRIPTION_STATUS_BADGES: Record<string, { label: string; className: string }> = {
  active: { label: 'Active', className: 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
  trialing: { label: 'Trialing', className: 'bg-blue-100 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300' },
  past_due: { label: 'Past Due', className: 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  incomplete: { label: 'Incomplete', className: 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  incomplete_expired: { label: 'Incomplete (Expired)', className: 'bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300' },
  unpaid: { label: 'Unpaid', className: 'bg-red-100 dark:bg-red-500/15 text-red-700 dark:text-red-300' },
  paused: { label: 'Paused', className: 'bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300' },
  canceled: { label: 'Canceled', className: 'bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300' },
};

function SubscriptionStatusBadge({ status }: { status: string | null | undefined }) {
  const entry = (status && SUBSCRIPTION_STATUS_BADGES[status]) || {
    label: 'No Active Subscription',
    className: 'bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-slate-300',
  };
  return (
    <span className={`inline-flex items-center px-3 py-1.5 rounded-full text-xs font-bold ${entry.className}`}>
      {entry.label}
    </span>
  );
}

const LIFE_SUBTYPE_LABELS: Record<LifeSubType, string> = {
  term: 'Term',
  traditional_ordinary: 'Traditional Ordinary',
  single_premium: 'Single Premium',
};

const HEALTH_SUBTYPE_LABELS: Record<HealthSubType, string> = {
  medicare_supplement: 'Medicare Supplement',
  long_term_care_and_disability: 'Long-Term Care & Disability',
  hospital_income: 'Hospital Income',
};

const AVAILABLE_PERMISSIONS = [
  { id: 'view_agency_dash', label: 'View Agency Scoreboard', desc: 'Allows access to macro team stats and global pacing.' },
  { id: 'view_weekly_rank', label: 'View Weekly Rank', desc: 'Allows access to the Week-to-Date (WTD) Leaderboards.' },
  { id: 'view_agency_mtd', label: 'View Agency Month-to-Date (MTD)', desc: 'Allows access to the Agency Overview and AI Coaching.' },
  { id: 'view_life_module', label: 'View Life Module', desc: 'Allows access to the Life-specific pipeline and leaderboards.' },
  { id: 'view_team_comm', label: 'View Team Commissions', desc: 'Allows access to the Agency Payroll overview.' },
  { id: 'view_reports', label: 'View Reports', desc: 'Allows access to Agency Reports, historical analytics, and PDF exports.' },
  { id: 'edit_historical', label: 'Manage Historical Data', desc: 'Can view/correct onboarding-seeded YTD data and bulk import past activities and policies.' },
  { id: 'delete_records', label: 'Delete Ledger Records', desc: 'Can permanently delete logged policies and activities.' },
  { id: 'manage_settings', label: 'Manage Agency Settings', desc: 'Can create comp plans, locations, and edit agency targets.' },
  // Everyone gets Missed Opportunities (formerly Deal Autopsies) + the Sparring Ring in the Coaching tab (self-serve, no
  // permission gate needed) - this specifically controls the manager-only half: running
  // 1-on-1s against ANY producer in the agency (picker, live snapshot, logging notes/
  // commitments to coaching_sessions). Defaults to Owner/Admin/Manager, same as every other
  // manager-level default below, so an "Office Manager" gets full parity with the Owner here
  // out of the box - see components/CoachingTab.tsx.
  { id: 'manage_coaching', label: 'Run 1-on-1 Coaching Sessions', desc: 'Access to the manager-only 1-on-1 Snapshot engine for every producer in the agency.' }
];
// NOTE: 'view_ytd_projections'/'view_revenue_vc' used to live in the list above,
// gating the old standalone YTD Projections / Revenue & VC tabs. Those tabs are
// retired in favor of the merged, owner-only "Agent Dashboard" tab
// (components/AgentDashboardTab.tsx), which is gated by a hardcoded
// `role === 'owner'` check instead — not a custom_roles-configurable
// permission — so there's nothing left for these two toggles to control. Any
// pre-existing agency's custom_roles JSON may still carry these keys;
// they're simply inert now.

const DEFAULT_ROLES = [
  { id: 'owner', name: 'Owner', isSystem: true, permissions: { view_agency_dash: true, view_weekly_rank: true, view_agency_mtd: true, view_life_module: true, view_team_comm: true, view_reports: true, edit_historical: true, delete_records: true, manage_settings: true, manage_coaching: true } },
  // Mirrors 'owner' by default — see isOwnerLevelRole() in utils/roles.ts, the
  // single source of truth every permission check falls back to when (as
  // here) no custom_roles entry overrides it. Kept isSystem so its name can't
  // be edited/deleted, exactly like 'owner', but its permissions below can
  // still be dialed down by an agency owner from the Roles & Permissions
  // screen just like 'manager' can. Billing is the one deliberate exception —
  // it's never granted here or anywhere else regardless of these toggles
  // (see the EXCEPTION note in utils/roles.ts).
  { id: 'admin', name: 'Admin', isSystem: true, permissions: { view_agency_dash: true, view_weekly_rank: true, view_agency_mtd: true, view_life_module: true, view_team_comm: true, view_reports: true, edit_historical: true, delete_records: true, manage_settings: true, manage_coaching: true } },
  // "Office Manager" in plain agency-owner language — this id's display name
  // is freely renamable from the Roles & Permissions screen (isSystem only
  // blocks deleting it), and manage_coaching defaults to true here so an
  // Office Manager gets full read/write on the 1-on-1 Snapshot engine
  // alongside the Owner out of the box, matching coaching_sessions/
  // deal_autopsies' own RLS (see the migration's role in (...) lists), not
  // scoped down to just their own office the way policies/activities SELECT
  // is for this role elsewhere.
  { id: 'manager', name: 'Manager', isSystem: true, permissions: { view_agency_dash: true, view_weekly_rank: true, view_agency_mtd: true, view_life_module: true, view_team_comm: true, view_reports: true, edit_historical: true, delete_records: false, manage_settings: false, manage_coaching: true } },
  { id: 'producer', name: 'Producer', isSystem: true, permissions: { view_agency_dash: false, view_weekly_rank: false, view_agency_mtd: false, view_life_module: false, view_team_comm: false, view_reports: false, edit_historical: false, delete_records: false, manage_settings: false, manage_coaching: false } },
  { id: 'service', name: 'Service', isSystem: true, permissions: { view_agency_dash: false, view_weekly_rank: false, view_agency_mtd: false, view_life_module: false, view_team_comm: false, view_reports: false, edit_historical: false, delete_records: false, manage_settings: false, manage_coaching: false } },
  // Highly-restricted, payroll-only role - view_team_comm: true is the ONE permission this
  // role needs (the Agency Payroll overview inside the Commission tab), everything else stays
  // false. The whole rest of the nav (Scoreboard, Pipeline, Ledger, Reports, Coaching,
  // Settings, Retention) is hidden outright for 'bookkeeper' regardless of these toggles - see
  // isBookkeeper in components/dashboard/DashboardSidebar.tsx and app/dashboard/layout.tsx,
  // not a custom_roles-configurable permission like the rest of this list.
  { id: 'bookkeeper', name: 'Bookkeeper', isSystem: true, permissions: { view_agency_dash: false, view_weekly_rank: false, view_agency_mtd: false, view_life_module: false, view_team_comm: true, view_reports: false, edit_historical: false, delete_records: false, manage_settings: false, manage_coaching: false } }
];

// `date` inputs need a plain local "YYYY-MM-DD" string. Reading that back out of a stored
// ISO timestamp via `.toISOString().slice(0, 10)` extracts the UTC calendar date instead of
// the local one - for any timezone behind UTC (e.g. all US zones), a local end-of-day
// timestamp (23:59:59) rolls into the *next* UTC day, so the input would silently redisplay
// one day later than what was typed. Mirrors the todayDateStr() local-component fix already
// applied to activity logging for the same reason - see app/dashboard/page.tsx.
const toDateInputValue = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const DEFAULT_LINES = [
  { name: 'Auto', parent: 'Auto' },
  { name: 'Fire', parent: 'Fire' },
  { name: 'Commercial', parent: 'Commercial' },
  { name: 'Life', parent: 'Life' },
  { name: 'Health', parent: 'Health' },
  { name: 'Medicare Supplemental', parent: 'Health' },
];

export default function SettingsTab({ 
  profile, team, setTeam, offices, compPlans, 
  handleAddLocation, handleUpdateLocation, handleDeleteLocation, 
  handleSaveCompPlan, handleDeleteCompPlan, 
  agencySettings, setAgencySettings, handleSaveTeamTargets, handleUpdateRole, showToast,
  handleSaveOfficeGoals, 
  customTargets, handleSaveCustomTarget, handleDeleteCustomTarget,
  conversionMetricsData,
  
  bulkProducerId, setBulkProducerId, bulkMonth, setBulkMonth,
  bulkTouches, setBulkTouches, bulkData, setBulkData,
  isImporting, submitHistoricalData, bulkOfficeId, setBulkOfficeId, handleCsvUpload,
  onHistoricalDataSaved,
  onPlanDeployed,
  archivedTeam, handleArchiveTeamMember, handleReactivateTeamMember,
  teamInvites, fetchTeamInvites, handleRevokeInvite,
  // Lets a caller deep-link straight into a section (e.g. the dashboard
  // shell's "Team" sidebar item jumping straight to Team Management instead
  // of the default Agency section) — only read once, as this component's
  // own useState initial value, so normal in-page section switching still
  // behaves exactly as before. Callers that want a fresh deep-link to
  // actually take effect on a component that's already mounted must change
  // `key` alongside it (see app/dashboard/page.tsx).
  initialSection,
  setOffices,
  onIpsSettingsSaved,
}: any) {
  
  const [newLocationName, setNewLocationName] = useState("");
  const [newProductLine, setNewProductLine] = useState(""); 
  const [newProductParent, setNewProductParent] = useState("Auto"); 
  const [editingPlan, setEditingPlan] = useState<any>(null);
  const [activeSettingsSection, setActiveSettingsSection] = useState<'agency' | 'team' | 'locations' | 'compplans' | 'historical' | 'promotions' | 'roles' | 'commission_rates' | 'conversion_metrics' | 'billing' | 'corporate_targets' | 'annual_plan' | 'ips' | 'platform'>(
    // A one-shot request from outside (the Annual Plan banner) wins over `initialSection`.
    () => (peekSettingsSection() as any) || initialSection || 'agency'
  );
  useEffect(() => {
    consumeSettingsSection(); // the initializer above only peeked; clear it now that it has been applied
    const onRequest = () => {
      const s = consumeSettingsSection();
      if (s) setActiveSettingsSection(s as any);
    };
    window.addEventListener(SETTINGS_SECTION_EVENT, onRequest);
    return () => window.removeEventListener(SETTINGS_SECTION_EVENT, onRequest);
  }, []);
  const [editingCustomTarget, setEditingCustomTarget] = useState<Partial<CustomTargetRow> | null>(null);
  const [customTargetPendingDelete, setCustomTargetPendingDelete] = useState<CustomTargetRow | null>(null);
  // Owner-only mirror of app/actions/stripeAdmin.ts's resolveBillingContext
  // check — this is a UI convenience (hides a button a manager could never
  // successfully use), not the actual security boundary, which is enforced
  // server-side regardless of what this renders.
  const canManageBilling = profile?.role === 'owner';
  // Same rules as user_can_edit_historical() / user_can_manage_comp_plans() in Postgres.
  const canEditHistorical = canEditHistoricalData(profile, agencySettings);
  const canEditCompPlans = canManageCompPlans(profile, agencySettings);

  // Platform Admin (Beta 2.0 cohort controls) is shown to super-admins only; every RPC behind it re-checks.
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false);
  useEffect(() => {
    let active = true;
    supabase.rpc('is_godmode_admin').then(({ data }) => {
      if (active) setIsPlatformAdmin(data === true);
    });
    return () => {
      active = false;
    };
  }, []);
  const [importMode, setImportMode] = useState<'ytd' | 'matrix' | 'csv'>('ytd');
  const [csvFile, setCsvFile] = useState<File | null>(null);

  const [expandedLocationId, setExpandedLocationId] = useState<string | null>(null);
  const [localOfficeData, setLocalOfficeData] = useState<any>({});

  // Team Management tile grid + "Edit Team Member" modal (Category 3: Tile Layout refactor)
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [showArchivedTeam, setShowArchivedTeam] = useState(false);
  const [memberPendingArchive, setMemberPendingArchive] = useState<any>(null);

  // Invite Team Member modal (Settings -> Team -> "Invite Team Member") — see
  // app/actions/teamInvites.ts for the create/send flow this drives.
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteForm, setInviteForm] = useState<{ firstName: string; lastName: string; email: string; role: TeamInviteRole; officeId: string }>({
    firstName: '', lastName: '', email: '', role: 'producer', officeId: '',
  });
  const [inviteFormError, setInviteFormError] = useState('');
  const [isSendingInvite, setIsSendingInvite] = useState(false);
  const [resendingInviteId, setResendingInviteId] = useState<string | null>(null);

  const ROLE_LABELS: Record<string, string> = { owner: 'Owner', admin: 'Admin', manager: 'Manager', producer: 'Producer', service: 'Service & Retention', bookkeeper: 'Bookkeeper' };
  const ROLE_BADGE_CLASSES: Record<string, string> = {
    owner: 'bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300',
    admin: 'bg-fuchsia-100 dark:bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300',
    manager: 'bg-indigo-100 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
    producer: 'bg-blue-100 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300',
    service: 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    bookkeeper: 'bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300',
  };

  // Role Builder State
  const [editingRole, setEditingRole] = useState<any>(null);
  // agencySettings.custom_roles is a per-agency snapshot written by
  // saveRolesToDatabase below — once an agency has saved ANY role edit, this
  // column is no longer null, so the `|| DEFAULT_ROLES` fallback stops
  // applying to it entirely (not just to the roles that were actually
  // customized). That means a brand-new built-in role added to DEFAULT_ROLES
  // later (like 'admin' here) would silently vanish from this screen for
  // every agency that had already saved custom_roles before that role
  // existed. Backfilling it client-side — appending any DEFAULT_ROLES entry
  // whose id isn't already present in the saved array — keeps this screen
  // (and the "System Role" dropdown below, which reads the same `roles`)
  // showing every built-in role for every agency, old or new, while still
  // leaving an agency's own saved customizations (including a previously
  // saved 'admin' override) untouched and authoritative.
  const savedRoles: any[] | undefined = agencySettings?.custom_roles;
  const roles = savedRoles && savedRoles.length > 0
    ? [...savedRoles, ...DEFAULT_ROLES.filter((d) => !savedRoles.some((r) => r.id === d.id))]
    : DEFAULT_ROLES;

  // Commission Rate Engine (Life/Health carrier tables — decoupled from P&C VC).
  // Local draft state so the financial controller can edit freely and only commit
  // on "Save Commission Rates" — mirrors the roles editor's save-on-demand pattern
  // rather than riding the broader unsaved "Save All Global Settings" flow, since
  // these are sensitive $ rates that shouldn't get persisted as a side effect of
  // saving some unrelated field elsewhere on this page.
  const [commissionRatesDraft, setCommissionRatesDraft] = useState(DEFAULT_COMMISSION_RATES);
  const [isSavingCommissionRates, setIsSavingCommissionRates] = useState(false);

  // Conversion Metrics (Executive Cockpit's "Activity Pacing Engine" — see
  // app/dashboard/cockpit/page.tsx). A global agency close rate plus optional
  // per-producer overrides, so the Cockpit can reverse apps → quotes → daily
  // pace using each producer's own historical conversion instead of one
  // agency-wide assumption. Same local-draft/save-on-demand pattern as the
  // commission rate engine above.
  const [globalCloseRateDraft, setGlobalCloseRateDraft] = useState<number>(20);
  // Raw text mirror of globalCloseRateDraft so the input can be freely typed/cleared
  // without immediately committing an invalid (empty or 0) value — see the onBlur
  // safeguard below, which is what actually reconciles this back into the number.
  const [globalCloseRateInput, setGlobalCloseRateInput] = useState<string>('20');
  const [individualCloseRatesDraft, setIndividualCloseRatesDraft] = useState<Record<string, number | ''>>({});
  const [isSavingConversionMetrics, setIsSavingConversionMetrics] = useState(false);

  useEffect(() => {
    const mapped: any = {};
    offices.forEach((o: any) => mapped[o.id] = { ...o });
    setLocalOfficeData(mapped);
  }, [offices]);

  useEffect(() => {
    setCommissionRatesDraft(resolveCommissionRates(agencySettings?.commission_rates));
  }, [agencySettings?.commission_rates]);

  useEffect(() => {
    const rate = agencySettings?.global_close_rate ?? 20;
    setGlobalCloseRateDraft(rate);
    setGlobalCloseRateInput(String(rate));
  }, [agencySettings?.global_close_rate]);

  useEffect(() => {
    const mapped: Record<string, number | ''> = {};
    team.forEach((m: any) => { mapped[m.id] = m.close_rate ?? ''; });
    setIndividualCloseRatesDraft(mapped);
  }, [team]);

  const updateLifeRate = (subType: LifeSubType, field: 'year1' | 'year2_to_5' | 'year6_plus', pct: number) => {
    setCommissionRatesDraft(prev => ({
      ...prev,
      life: { ...prev.life, [subType]: { ...prev.life[subType], [field]: pct / 100 } },
    }));
  };

  const updateHealthRate = (subType: HealthSubType, field: 'first_year' | 'servicing', pct: number) => {
    setCommissionRatesDraft(prev => ({
      ...prev,
      health: { ...prev.health, [subType]: { ...prev.health[subType], [field]: pct / 100 } },
    }));
  };

  const saveCommissionRates = async () => {
    if (!agencySettings?.id) return;
    setIsSavingCommissionRates(true);
    try {
      const { error } = await supabase
        .from('agencies')
        .update({ commission_rates: commissionRatesDraft })
        .eq('id', agencySettings.id);
      if (error) throw error;
      setAgencySettings({ ...agencySettings, commission_rates: commissionRatesDraft });
      showToast('Commission rates updated successfully!', 'success');
    } catch (err: any) {
      showToast('Failed to save commission rates: ' + err.message, 'error');
    } finally {
      setIsSavingCommissionRates(false);
    }
  };

  const updateIndividualCloseRate = (memberId: string, value: string) => {
    setIndividualCloseRatesDraft(prev => ({ ...prev, [memberId]: value === '' ? '' : Number(value) }));
  };

  const saveConversionMetrics = async () => {
    if (!agencySettings?.id) return;
    // Belt-and-suspenders: never let a literal 0 (or blank) global close rate
    // reach the database, since the Cockpit divides required-apps by this rate.
    const safeGlobalCloseRate = Number.isFinite(globalCloseRateDraft) && globalCloseRateDraft > 0
      ? globalCloseRateDraft
      : (agencySettings?.global_close_rate ?? 20);
    if (safeGlobalCloseRate !== globalCloseRateDraft) {
      setGlobalCloseRateDraft(safeGlobalCloseRate);
      setGlobalCloseRateInput(String(safeGlobalCloseRate));
      showToast('Global close rate must be greater than 0% — kept the previous value.', 'error');
    }
    setIsSavingConversionMetrics(true);
    try {
      const { error: agencyErr } = await supabase
        .from('agencies')
        .update({ global_close_rate: safeGlobalCloseRate })
        .eq('id', agencySettings.id);
      if (agencyErr) throw agencyErr;

      const updates = team.map((m: any) => {
        const draft = individualCloseRatesDraft[m.id];
        const closeRate = draft === '' || draft === undefined ? null : Number(draft);
        return supabase.from('profiles').update({ close_rate: closeRate }).eq('id', m.id);
      });
      const results = await Promise.all(updates);
      const failed = results.find(r => r.error);
      if (failed?.error) throw failed.error;

      setAgencySettings({ ...agencySettings, global_close_rate: safeGlobalCloseRate });
      setTeam((prev: any[]) => prev.map(m => ({ ...m, close_rate: individualCloseRatesDraft[m.id] === '' ? null : Number(individualCloseRatesDraft[m.id]) })));
      showToast('Conversion metrics updated successfully!', 'success');
    } catch (err: any) {
      showToast('Failed to save conversion metrics: ' + err.message, 'error');
    } finally {
      setIsSavingConversionMetrics(false);
    }
  };

  const updateLocalOffice = (id: string, field: string, val: any) => { setLocalOfficeData((prev: any) => ({ ...prev, [id]: { ...prev[id], [field]: val }})); };

  // Guards against saving an inverted VC min/max range (which would make every
  // gain "out of range" and silently zero out that line's variable comp).
  const VC_MIN_MAX_PAIRS: Array<{ min: string; max: string; label: string }> = [
    { min: 'vc_min_auto_gain', max: 'vc_max_auto_gain', label: 'Auto Gain Limits' },
    { min: 'vc_min_fire_gain', max: 'vc_max_fire_gain', label: 'Fire Gain Limits' },
    { min: 'vc_min_fs_comm', max: 'vc_max_fs_comm', label: 'FS Comm Limits' },
  ];
  const currentCalendarYear = new Date().getFullYear();
  const aec2Live = isAec2Year(currentCalendarYear);
  const handleSaveBranchClick = (officeId: string) => {
    const draft = localOfficeData[officeId] || {};
    if (aec2Live) {
      const config = normalizeAec2Config(draft.aec_v2_config);
      const problem = validateAec2Config(config);
      if (problem) {
        showToast(problem, 'error');
        return;
      }
      handleSaveOfficeGoals && handleSaveOfficeGoals(officeId, { ...draft, aec_v2_config: config });
      return;
    }
    for (const pair of VC_MIN_MAX_PAIRS) {
      const min = Number(draft[pair.min] ?? 0);
      const max = Number(draft[pair.max] ?? 0);
      if (min >= max) {
        showToast(`${pair.label}: Min (${min}) must be less than Max (${max}).`, 'error');
        return;
      }
    }
    handleSaveOfficeGoals && handleSaveOfficeGoals(officeId, draft);
  };
  const updateRule = (category: string, field: string, value: any) => { setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, [category]: { ...(prev.rules[category] || {}), [field]: value } } })); };
  const addAccelerator = () => { setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, accelerators: [...(prev.rules.accelerators || []), { metric: 'total_premium', threshold: 0, reward_type: 'rate_bump', target_line: 'pnc_base', bump_percent: 1, bonus_amount: 0 }] } })); };
  const updateAccelerator = (index: number, field: string, value: any) => { const updated = [...(editingPlan.rules.accelerators || [])]; updated[index] = { ...updated[index], [field]: value }; setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, accelerators: updated } })); };
  const removeAccelerator = (index: number) => { const updated = [...(editingPlan.rules.accelerators || [])]; updated.splice(index, 1); setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, accelerators: updated } })); };
  const addCustomBonus = () => { setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, custom_bonuses: [...(prev.rules.custom_bonuses || []), { name: "", amount: 0, payout_type: "flat" }] } })); };
  const updateCustomBonus = (index: number, field: string, value: any) => { const updated = [...(editingPlan.rules.custom_bonuses || [])]; updated[index] = { ...updated[index], [field]: value }; setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, custom_bonuses: updated } })); };
  const removeCustomBonus = (index: number) => { const updated = [...(editingPlan.rules.custom_bonuses || [])]; updated.splice(index, 1); setEditingPlan((prev: any) => ({ ...prev, rules: { ...prev.rules, custom_bonuses: updated } })); };
  const updateTeamMember = (id: string, field: string, value: any) => { setTeam((prev: any[]) => prev.map(m => m.id === id ? { ...m, [field]: value } : m)); };

  // Registered Rep (IPS Access) saves immediately through its own owner/admin-checked RPC rather than the batch
  // "Save" below: profiles' team-update RLS doesn't cover admins, and the DB rejects anyone else changing it.
  const canEditRegisteredRep = isOwnerLevelRole(profile?.role);
  const [registeredRepSavingId, setRegisteredRepSavingId] = useState<string | null>(null);
  const toggleRegisteredRep = async (member: { id: string; first_name?: string | null }, value: boolean) => {
    setRegisteredRepSavingId(member.id);
    try {
      await setProfileRegisteredRep(member.id, value);
      setTeam((prev: { id: string }[]) => prev.map(m => m.id === member.id ? { ...m, is_registered_rep: value, ...(value ? {} : { is_iar_authorized: false }) } : m));
      showToast(`${member.first_name} ${value ? 'now has' : 'no longer has'} IPS Production access.`, 'success');
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Could not update Registered Rep status.', 'error');
    } finally {
      setRegisteredRepSavingId(null);
    }
  };

  // IAR authorization (advisory accounts + the advisory / trail payout buckets): same owner/admin RPC pattern.
  const ipsLicensing = resolveIpsLicensing(agencySettings);
  const [iarSavingId, setIarSavingId] = useState<string | null>(null);
  const toggleIarAuthorized = async (member: { id: string; first_name?: string | null }, value: boolean) => {
    setIarSavingId(member.id);
    try {
      await setProfileIarAuthorized(member.id, value);
      setTeam((prev: { id: string }[]) => prev.map(m => m.id === member.id ? { ...m, is_iar_authorized: value } : m));
      showToast(`${member.first_name} ${value ? 'is now' : 'is no longer'} IAR-authorized.`, 'success');
    } catch (err) {
      showToast((err instanceof Error && err.message) || 'Could not update IAR authorization.', 'error');
    } finally {
      setIarSavingId(null);
    }
  };

  // ---- Reverse goal math (Team Management) --------------------------------------------------
  // Non-service producers have ONE editable goal - Monthly App Target - and every other activity
  // goal flows backward from it (see utils/goalMath.ts for the full chain and the fallback rules for
  // missing/zero conversion ratios):
  //   Weekly Apps = Monthly / 4 -> Weekly Quotes = Apps / (Quote->App) -> Weekly Touches = Quotes /
  //   (Touch->Quote) -> Daily X = Weekly X / (global Production Days per Week). Contacts are NOT
  //   part of this chain (see utils/goalMath.ts).
  // Service-role members keep the original free-form goal inputs (their "Complex Res."/"Cross-Sells"
  // aren't quote->app funnel metrics).
  // Memoised on the inputs that matter, so changing a Monthly Target or the global Production Days
  // re-derives instantly. The effect below mirrors the result into `team` so the normal "Save"
  // path (handleSaveTeamTargets diffs `team` against its DB baseline) persists exactly what's shown.
  const productionDays = sanitizeProductionDays(agencySettings?.production_days_per_week);
  const derivedGoalsById = useMemo(() => {
    const out: Record<string, DerivedProducerGoals> = {};
    (team || []).forEach((m: any) => {
      if (m.role === 'service') return;
      const draftOverride = individualCloseRatesDraft[m.id];
      out[m.id] = deriveProducerGoals({
        monthlyAppTarget: Number(m.monthly_target_bound) || 0,
        manualCloseRatePct: draftOverride !== undefined ? draftOverride : m.close_rate,
        stats: conversionMetricsData?.memberRates?.[m.id],
        agencyCloseRatePct: globalCloseRateDraft,
        productionDays,
      });
    });
    return out;
  }, [team, conversionMetricsData, individualCloseRatesDraft, globalCloseRateDraft, productionDays]);

  useEffect(() => {
    setTeam((prev: any[]) => {
      let changed = false;
      const next = prev.map((m: any) => {
        const d = derivedGoalsById[m.id];
        // Manual Override producers are hands-off: the reverse math must never touch what the owner typed.
        if (m.is_manual_goals) return m;
        // No Monthly App Target yet -> nothing to derive from; leave whatever is stored untouched.
        if (!d || !(Number(m.monthly_target_bound) > 0)) return m;
        const fields = goalFieldsFromReverseGoals(d.goals);
        if (DAILY_WEEKLY_GOAL_FIELDS.every((f) => m[f] === fields[f])) return m;
        changed = true;
        return { ...m, ...fields };
      });
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derivedGoalsById]);

  // SERVICE-ROLE members only (everyone else uses the reverse goal math above).
  // Daily-goal inputs (Team Management edit panel) auto-populate their Weekly (x5) and, for
  // Apps only, Monthly (x20) counterparts on every keystroke — a "Daily: 4" entry instantly
  // suggests "Weekly: 20" / "Monthly: 80" instead of an owner hand-computing them. Weekly and
  // Monthly stay on their own plain updateTeamMember onChange handlers below, so typing into
  // either afterward freely overrides the suggestion — this only ever writes a fresh guess
  // when the Daily field itself changes. Touches/Quotes have no monthly_target_* column (see
  // the Life/Annual note further down this file), so only the Apps (bound) field cascades to
  // monthly.
  const DAILY_TO_WEEKLY_MULTIPLIER = 5;
  const DAILY_TO_MONTHLY_MULTIPLIER = 20;
  const updateDailyTargetWithCascade = (
    id: string,
    field: 'daily_target_touchpoints' | 'daily_target_quotes' | 'daily_target_bound',
    value: number
  ) => {
    setTeam((prev: any[]) => prev.map(m => {
      if (m.id !== id) return m;
      const next = { ...m, [field]: value };
      if (field === 'daily_target_touchpoints') next.weekly_target_touchpoints = value * DAILY_TO_WEEKLY_MULTIPLIER;
      if (field === 'daily_target_quotes') next.weekly_target_quotes = value * DAILY_TO_WEEKLY_MULTIPLIER;
      if (field === 'daily_target_bound') {
        next.weekly_target_bound = value * DAILY_TO_WEEKLY_MULTIPLIER;
        next.monthly_target_bound = value * DAILY_TO_MONTHLY_MULTIPLIER;
      }
      return next;
    }));
  };
  
  const updateBulkData = (line: string, field: string, value: string) => {
    setBulkData((prev: any) => ({ ...prev, [line]: { ...(prev[line] || { quotes: "", bound: "", issued: "", prem: "" }), [field]: value } }));
  };

  // Saved on its own (not through "Save All Global Settings") so the global save keeps working on a
  // database that predates the allow_peer_activity_logging column. agencies_guard_peer_logging
  // rejects the change for anyone but the Owner/Admin.
  const [savingPeerLogging, setSavingPeerLogging] = useState(false);
  const savePeerLogging = async (enabled: boolean) => {
    if (!agencySettings?.id || savingPeerLogging) return;
    setSavingPeerLogging(true);
    try {
      const { error } = await supabase.from('agencies').update({ allow_peer_activity_logging: enabled }).eq('id', agencySettings.id);
      if (error) throw error;
      setAgencySettings({ ...agencySettings, allow_peer_activity_logging: enabled });
      showToast(enabled ? "Peer activity logging is on." : "Peer activity logging is off — only Owners and Managers can log for others.", "success");
    } catch (err: any) {
      showToast("Failed to update peer logging: " + err.message, "error");
    } finally {
      setSavingPeerLogging(false);
    }
  };

  // Saved the moment it's flipped: the Owner's own view always shows their row, so an unsaved toggle
  // looked "on" to them while every teammate still read false from the database.
  const [savingOwnerVisibility, setSavingOwnerVisibility] = useState(false);
  const saveOwnerVisibility = async (visible: boolean) => {
    if (!agencySettings?.id || savingOwnerVisibility) return;
    setSavingOwnerVisibility(true);
    try {
      const { data, error } = await supabase.from('agencies').update({ owner_visible_on_leaderboards: visible }).eq('id', agencySettings.id).select('id');
      if (error) throw error;
      if (!data?.length) throw new Error("you don't have permission to change this setting");
      setAgencySettings({ ...agencySettings, owner_visible_on_leaderboards: visible });
      showToast(visible ? "Your production is now visible to the team." : "Your production is now hidden from team leaderboards.", "success");
    } catch (err: any) {
      showToast("Failed to update owner visibility: " + err.message, "error");
    } finally {
      setSavingOwnerVisibility(false);
    }
  };

  const saveRolesToDatabase = async (updatedRoles: any[]) => {
    try {
      const { error } = await supabase.from('agencies').update({ custom_roles: updatedRoles }).eq('id', agencySettings.id);
      if (error) throw error;
      setAgencySettings({ ...agencySettings, custom_roles: updatedRoles });
      setEditingRole(null);
      showToast("Roles and Permissions updated successfully!", "success");
    } catch (err: any) { showToast("Failed to save roles: " + err.message, "error"); }
  };

  const handleAddNewRole = () => {
    const newId = `role_${Date.now()}`;
    const newRole = { id: newId, name: 'New Custom Role', isSystem: false, permissions: {} };
    setEditingRole(newRole);
  };

  const saveCurrentEditingRole = () => {
    if (!editingRole) return;
    const existingIndex = roles.findIndex((r: any) => r.id === editingRole.id);
    let updated = [...roles];
    if (existingIndex >= 0) updated[existingIndex] = editingRole;
    else updated.push(editingRole);
    saveRolesToDatabase(updated);
  };

  const deleteRole = (id: string) => {
    if (team.some((m: any) => m.role === id)) return showToast("Cannot delete a role that is actively assigned to a team member.", "error");
    if (!window.confirm("Are you sure you want to delete this custom role?")) return;
    saveRolesToDatabase(roles.filter((r: any) => r.id !== id));
  };

  const togglePermission = (permId: string) => {
    if (!editingRole) return;
    setEditingRole({ ...editingRole, permissions: { ...editingRole.permissions, [permId]: !editingRole.permissions[permId] } });
  };

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const handleSendInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteFormError('');

    const email = inviteForm.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      setInviteFormError('Please enter a valid email address.');
      return;
    }
    // Client-side pre-check against the active roster (server-side re-checks
    // against auth.users too, via find_profile_by_email — see
    // app/actions/teamInvites.ts) so a producer's own email doesn't even
    // make a round trip before failing.
    const pendingInvite = (teamInvites || []).find((inv: any) => inv.status === 'pending' && inv.email?.toLowerCase() === email);
    if (pendingInvite) {
      setInviteFormError('An invite is already pending for this email address.');
      return;
    }

    setIsSendingInvite(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token;
      if (!accessToken) {
        setInviteFormError('Your session expired — please refresh and try again.');
        return;
      }

      const result = await createTeamInvite({
        accessToken,
        email,
        firstName: inviteForm.firstName.trim(),
        lastName: inviteForm.lastName.trim(),
        role: inviteForm.role,
        officeId: inviteForm.officeId || null,
      });

      if (!result.success) {
        setInviteFormError(result.error || 'Failed to send invite.');
        return;
      }

      if (result.emailSent === false) {
        showToast('Invite created, but the email failed to send — use "Resend Email" once RESEND_API_KEY is configured.', 'error');
      } else {
        showToast(`Invite sent to ${email}!`, 'success');
      }

      setShowInviteModal(false);
      setInviteForm({ firstName: '', lastName: '', email: '', role: 'producer', officeId: '' });
      if (profile?.agency_id) fetchTeamInvites?.(profile.agency_id);
    } catch (err: any) {
      setInviteFormError(err?.message || 'Unexpected error sending invite.');
    } finally {
      setIsSendingInvite(false);
    }
  };

  const handleResendInvite = async (inviteId: string) => {
    setResendingInviteId(inviteId);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const accessToken = session?.access_token;
      if (!accessToken) {
        showToast('Your session expired — please refresh and try again.', 'error');
        return;
      }
      const result = await resendTeamInviteEmail({ accessToken, inviteId });
      if (!result.success) {
        showToast(result.error || 'Failed to resend invite.', 'error');
        return;
      }
      showToast('Invite email resent!', 'success');
    } catch (err: any) {
      showToast('Failed to resend invite: ' + err.message, 'error');
    } finally {
      setResendingInviteId(null);
    }
  };

  const downloadCsvTemplate = () => {
    const headers = "Identifier,Product Line,Premium,Payment Cycle,Status,Date\n";
    const example1 = "Lead #459,Auto,1200,monthly,bound,2026-07-14\n";
    const example2 = "File Alpha,Life,850,annual,issued,2026-07-15\n";
    const blob = new Blob([headers + example1 + example2], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = "Centravity_Policy_Import_Template.csv";
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const triggerCsvSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvFile || !bulkProducerId) return showToast("Please select a file and a producer.", "error");
    const targetProfile = team.find((t: any) => t.id === bulkProducerId) || profile;
    const targetOffice = bulkOfficeId || targetProfile?.office_id || profile?.office_id;
    
    handleCsvUpload(csvFile, bulkProducerId, targetOffice);
    setCsvFile(null);
  };

  const handleSaveGlobalParams = async () => {
    try {
       await handleSaveTeamTargets();
    } catch (err) {
       console.error(err);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300 pb-12">
      <header className="mb-8 flex justify-between items-end">
        <div>
          <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100">Agency Settings</h2>
          <p className="text-gray-500 dark:text-slate-400 mt-1">Manage global parameters, compensation, and team structure.</p>
        </div>
        <button onClick={handleSaveGlobalParams} className="bg-emerald-600 hover:bg-emerald-700 text-white px-6 py-3 rounded-xl font-bold transition-colors flex items-center gap-2 shadow-sm">
          <Save size={20} /> Save All Global Settings
        </button>
      </header>

      {/* Settings Navigation */}
      <div className="flex flex-wrap gap-2 mb-6 p-1 bg-gray-200/50 dark:bg-slate-700 rounded-xl overflow-x-auto hide-scroll">
        <button onClick={() => setActiveSettingsSection('agency')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'agency' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Globe size={16}/> Global Settings</button>
        <button onClick={() => setActiveSettingsSection('annual_plan')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'annual_plan' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><CalendarRange size={16}/> Annual Plan</button>
        <button onClick={() => setActiveSettingsSection('team')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'team' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Users size={16}/> Team Management</button>
        <button onClick={() => setActiveSettingsSection('roles')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'roles' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Shield size={16}/> Roles & Permissions</button>
        {canEditCompPlans && <button onClick={() => setActiveSettingsSection('compplans')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'compplans' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><DollarSign size={16}/> Compensation Plans</button>}
        <button onClick={() => setActiveSettingsSection('commission_rates')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'commission_rates' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Percent size={16}/> Life/Health Commission Rates</button>
        <button onClick={() => setActiveSettingsSection('conversion_metrics')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'conversion_metrics' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Target size={16}/> Conversion Metrics</button>
        <button onClick={() => setActiveSettingsSection('promotions')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'promotions' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Trophy size={16}/> Corporate Promotions</button>
        <button onClick={() => setActiveSettingsSection('corporate_targets')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'corporate_targets' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><ToggleLeft size={16}/> Corporate Targets</button>
        <button onClick={() => setActiveSettingsSection('ips')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'ips' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Briefcase size={16}/> IPS &amp; Securities</button>
        <button onClick={() => setActiveSettingsSection('locations')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'locations' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><MapPin size={16}/> Office Locations</button>
        {canEditHistorical && <button onClick={() => setActiveSettingsSection('historical')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'historical' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><DownloadCloud size={16}/> Manage Historical Data</button>}
        {isPlatformAdmin && (
          <button onClick={() => setActiveSettingsSection('platform')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'platform' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><Sparkles size={16}/> Platform Admin</button>
        )}
        {canManageBilling && (
          <button onClick={() => setActiveSettingsSection('billing')} className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-bold transition-all whitespace-nowrap ${activeSettingsSection === 'billing' ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm' : 'text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100'}`}><CreditCard size={16}/> Billing</button>
        )}
      </div>

      {/* --- SECTION: AGENCY GLOBALS --- */}
      {activeSettingsSection === 'agency' && agencySettings && (
        <div className="space-y-6">
          
          {/* 1. BRANDING & DISPLAY */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
               <div className="p-2 bg-purple-100 dark:bg-purple-500/15 text-purple-600 dark:text-purple-300 rounded-lg"><Target size={20}/></div>
               <div><h3 className="font-bold text-gray-900 dark:text-slate-100">Branding & Display</h3><p className="text-xs text-gray-500 dark:text-slate-400">Universal visual settings across all branches</p></div>
            </div>
            <div className="p-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Global Scoreboard Title</label>
                   <input 
                     type="text" 
                     placeholder="e.g. Stoops Insurance Scoreboard"
                     value={agencySettings.scoreboard_name || ''} 
                     onChange={e => setAgencySettings({...agencySettings, scoreboard_name: e.target.value})} 
                     className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-purple-500 font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" 
                   />
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">Displayed when users view the "All Locations" scoreboard.</p>
                 </div>
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Primary Timezone</label>
                   <select 
                     value={agencySettings.timezone || 'America/Los_Angeles'} 
                     onChange={e => setAgencySettings({...agencySettings, timezone: e.target.value})} 
                     className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-purple-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                   >
                     <option value="America/New_York">Eastern Time (ET)</option>
                     <option value="America/Chicago">Central Time (CT)</option>
                     <option value="America/Denver">Mountain Time (MT)</option>
                     <option value="America/Los_Angeles">Pacific Time (PT)</option>
                     <option value="America/Anchorage">Alaska Time (AKT)</option>
                   </select>
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">Dictates when daily streaks and metric counts reset to zero.</p>
                 </div>
              </div>

              <div className="mt-6 pt-6 border-t border-gray-100 dark:border-slate-800 flex items-center gap-3">
                <input 
                  type="checkbox" 
                  id="stealth-mode" 
                  checked={agencySettings.stealth_mode_active || false} 
                  onChange={e => setAgencySettings({...agencySettings, stealth_mode_active: e.target.checked})}
                  className="w-5 h-5 text-purple-600 dark:text-purple-400 rounded cursor-pointer"
                />
                <div>
                  <label htmlFor="stealth-mode" className="font-bold text-gray-900 dark:text-slate-100 cursor-pointer">Enable Leaderboard Stealth Mode</label>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">Hides producer names (e.g., "Agent A", "Agent B") on the Weekly Rank tab to foster anonymous competition.</p>
                </div>
              </div>

              {peerLoggingAvailable(agencySettings) && (
                <div className="mt-6 pt-6 border-t border-gray-100 dark:border-slate-800 flex items-center gap-3">
                  <input
                    type="checkbox"
                    id="allow-peer-logging"
                    checked={agencySettings.allow_peer_activity_logging !== false}
                    disabled={!isOwnerLevelRole(profile?.role) || savingPeerLogging}
                    onChange={e => savePeerLogging(e.target.checked)}
                    className="w-5 h-5 text-emerald-600 dark:text-emerald-400 rounded cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  <div>
                    <label htmlFor="allow-peer-logging" className="font-bold text-gray-900 dark:text-slate-100 cursor-pointer">Allow Peer Activity Logging</label>
                    <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                      Lets any active teammate credit Touches, Convos, Pivots, Quotes and Bound apps to another teammate (or the Owner) in this agency. Every entry records who logged it. When off, only Owners and Managers can log for someone else.
                      {!isOwnerLevelRole(profile?.role) && " Only the Owner can change this."}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 2. NOTIFICATIONS & AUTOMATION */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
               <div className="p-2 bg-blue-100 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 rounded-lg"><Bell size={20}/></div>
               <div><h3 className="font-bold text-gray-900 dark:text-slate-100">Notifications & Automation</h3><p className="text-xs text-gray-500 dark:text-slate-400">Configure email reports and database cleanup schedules</p></div>
            </div>
            <div className="p-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">End-of-Day Report Time</label>
                   <select 
                     value={agencySettings.daily_report_time || '18:00'} 
                     onChange={e => setAgencySettings({...agencySettings, daily_report_time: e.target.value})} 
                     className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                   >
                     <option value="17:00">5:00 PM</option>
                     <option value="18:00">6:00 PM</option>
                     <option value="19:00">7:00 PM</option>
                     <option value="20:00">8:00 PM</option>
                   </select>
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">When the automated daily production brief email fires to you (the agency owner), summarizing the whole team's activity for the day.</p>
                 </div>
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Auto-Archive Stale Quotes</label>
                   <select 
                     value={agencySettings.pipeline_auto_archive_days ?? 30} 
                     onChange={e => setAgencySettings({...agencySettings, pipeline_auto_archive_days: Number(e.target.value)})} 
                     className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                   >
                     <option value={14}>After 14 Days</option>
                     <option value={30}>After 30 Days</option>
                     <option value={60}>After 60 Days</option>
                     <option value={0}>Never Auto-Archive</option>
                   </select>
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">Silently moves old, unbound quotes out of the active pipeline.</p>
                 </div>
              </div>
            </div>
          </div>

          {/* 3. GAMIFICATION CONTROLS */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
               <div className="p-2 bg-amber-100 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 rounded-lg"><Sparkles size={20}/></div>
               <div><h3 className="font-bold text-gray-900 dark:text-slate-100">Gamification Controls</h3><p className="text-xs text-gray-500 dark:text-slate-400">Tune the physics of your leaderboards and celebrations</p></div>
            </div>
            <div className="p-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Confetti Threshold ($)</label>
                   <FormattedNumberInput
                     value={agencySettings.celebration_threshold || 0}
                     onChange={v => setAgencySettings({...agencySettings, celebration_threshold: v === '' ? 0 : v})}
                     className="w-full p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-amber-500 font-bold text-gray-900 dark:text-slate-100"
                   />
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">Minimum premium required to trigger the "Policy Bound" floor celebration popup.</p>
                 </div>
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Default Leaderboard Metric</label>
                   <select 
                     value={agencySettings.default_leaderboard_metric || 'total_premium'} 
                     onChange={e => setAgencySettings({...agencySettings, default_leaderboard_metric: e.target.value})} 
                     className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-amber-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                   >
                     <option value="total_premium">Total Premium</option>
                     <option value="total_apps">Total Apps</option>
                     <option value="life_apps">Life Apps</option>
                     <option value="quotes">Total Quotes</option>
                   </select>
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">Dictates who claims 1st Place on the Weekly Rank and MTD Agency tabs.</p>
                 </div>
                 <div>
                   <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Production Days / Week</label>
                   <input 
                     type="number" 
                     value={agencySettings.production_days_per_week || 5} 
                     onChange={e => setAgencySettings({...agencySettings, production_days_per_week: Number(e.target.value)})} 
                     className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-amber-500 font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" 
                   />
                   <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-1">Calculates pacing requirements for end-of-month goals.</p>
                 </div>
              </div>

              <div className="bg-amber-50/50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 p-4 rounded-xl flex items-start gap-3">
                 <input type="checkbox" id="holiday-mode" className="w-5 h-5 text-amber-600 rounded cursor-pointer border-gray-300 dark:border-slate-600 mt-0.5" />
                 <div>
                    <label htmlFor="holiday-mode" className="font-bold text-gray-900 dark:text-slate-100 cursor-pointer">Enable Agency-Wide Holiday Mode</label>
                    <p className="text-xs text-amber-800 dark:text-amber-300 mt-1 font-medium">Freezes all daily activity targets and prevents streaks from resetting to zero. Perfect for Thanksgiving, Christmas, and long weekends.</p>
                 </div>
              </div>
            </div>
          </div>

          {/* 4. DYNAMIC PRODUCT LINE MANAGER WITH JSON MAPPING */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
               <div className="p-2 bg-pink-100 dark:bg-pink-500/15 text-pink-600 dark:text-pink-400 rounded-lg"><Tag size={20}/></div>
               <div><h3 className="font-bold text-gray-900 dark:text-slate-100">Custom Product Lines</h3><p className="text-xs text-gray-500 dark:text-slate-400">Map custom business lines to core categories for accurate commission & YTD roll-ups</p></div>
            </div>
            <div className="p-6">
              <div className="flex flex-wrap gap-3 mb-6">
                {(agencySettings.custom_product_lines || DEFAULT_LINES).map((lineObj: any, idx: number) => {
                  const isCore = ['Auto', 'Fire', 'Commercial', 'Life', 'Health'].includes(lineObj.name);
                  return (
                    <div key={idx} className={`flex items-center gap-2 px-3 py-1.5 rounded-lg font-bold text-sm border ${isCore ? 'bg-gray-100 dark:bg-slate-700 border-gray-200 dark:border-slate-800 text-gray-500 dark:text-slate-300' : 'bg-pink-50 dark:bg-pink-500/10 border-pink-200 dark:border-pink-500/30 text-pink-800 dark:text-pink-300'}`}>
                      {lineObj.name} <span className="text-[10px] opacity-70 font-medium">({lineObj.parent})</span>
                      {!isCore && (
                        <button onClick={() => {
                          const updated = (agencySettings.custom_product_lines || []).filter((_: any, i: number) => i !== idx);
                          setAgencySettings({...agencySettings, custom_product_lines: updated});
                        }} className="text-pink-400 hover:text-pink-600 dark:hover:text-pink-400 ml-1"><X size={14}/></button>
                      )}
                    </div>
                  );
                })}
              </div>
              
              <div className="flex flex-col md:flex-row gap-4 max-w-2xl bg-gray-50 dark:bg-slate-800 p-4 rounded-xl border border-gray-200 dark:border-slate-800">
                <div className="flex-1">
                  <label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">New Line Name</label>
                  <input type="text" value={newProductLine} onChange={e => setNewProductLine(e.target.value)} placeholder="e.g. Pet, Farm, Bank" className="w-full p-2.5 bg-white border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-pink-500 font-bold text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                </div>
                <div className="w-48">
                  <label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Parent Category</label>
                  <select value={newProductParent} onChange={e => setNewProductParent(e.target.value)} className="w-full p-2.5 bg-white border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-pink-500 font-bold text-sm text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
                    <option value="Auto">Auto Roll-Up</option>
                    <option value="Fire">Fire Roll-Up</option>
                    <option value="Life">Life Roll-Up</option>
                    <option value="Health">Health Roll-Up</option>
                    <option value="Commercial">Commercial Roll-Up</option>
                    <option value="Standalone">Standalone (No Roll-Up)</option>
                  </select>
                </div>
                <div className="flex items-end">
                  <button onClick={() => {
                    if (newProductLine.trim()) {
                      const current = agencySettings.custom_product_lines || DEFAULT_LINES;
                      if (!current.find((c: any) => c.name === newProductLine.trim())) {
                        setAgencySettings({
                          ...agencySettings, 
                          custom_product_lines: [...current, { name: newProductLine.trim(), parent: newProductParent }]
                        });
                      }
                      setNewProductLine("");
                    }
                  }} className="bg-pink-600 hover:bg-pink-700 text-white px-6 py-2.5 rounded-lg font-bold transition-colors text-sm shadow-sm h-[42px]">Add</button>
                </div>
              </div>
              <p className="text-xs text-gray-400 dark:text-slate-400 mt-4 leading-relaxed"><strong>Note:</strong> Deleting a line here removes it from the logging dropdowns, but it will not delete existing historical data associated with that line. The "Parent Category" determines which commission base rate and YTD goal threshold this product applies to.</p>
            </div>
          </div>
        </div>
      )}

      {/* --- SECTION: ROLES & PERMISSIONS CONTROL --- */}
      {/* --- SECTION: ANNUAL PLAN (annual_business_plans) --- */}
      {activeSettingsSection === 'annual_plan' && agencySettings && (
        <AnnualPlanEditor
          agencyId={agencySettings.id}
          agencySettings={agencySettings}
          offices={offices}
          team={team}
          showToast={showToast}
          conversionMetricsData={conversionMetricsData}
          onPlanDeployed={onPlanDeployed}
        />
      )}

      {activeSettingsSection === 'roles' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in duration-200">
          <div className="lg:col-span-1 space-y-4">
            <div className="flex justify-between items-center mb-2">
              <h3 className="font-bold text-gray-900 dark:text-slate-100 text-lg">Defined Custom Roles</h3>
              <button onClick={handleAddNewRole} className="text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 p-2 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors"><Plus size={18}/></button>
            </div>
            <div className="space-y-2">
              {roles.map((r: any) => (
                <div 
                  key={r.id} 
                  onClick={() => setEditingRole(r)}
                  className={`p-4 rounded-xl border-2 cursor-pointer transition-all ${editingRole?.id === r.id ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-500/10 shadow-sm' : 'border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-blue-300 dark:hover:border-blue-500/50'}`}
                >
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-gray-900 dark:text-slate-100">{r.name}</span>
                    {r.isSystem && <span className="text-[10px] bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-slate-300 px-2 py-0.5 rounded uppercase tracking-wider font-black">System</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-2">
            {editingRole ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm p-6">
                <div className="flex flex-col sm:flex-row justify-between sm:items-end mb-6 pb-6 border-b border-gray-100 dark:border-slate-800 gap-4">
                  <div className="w-full max-w-sm">
                    <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">Role Name</label>
                    <input 
                      type="text" 
                      value={editingRole.name} 
                      onChange={e => setEditingRole({...editingRole, name: e.target.value})}
                      disabled={editingRole.isSystem}
                      className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-bold text-gray-900 disabled:opacity-60 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" 
                    />
                    {editingRole.isSystem && <p className="text-xs text-amber-600 mt-2 font-medium">System role names cannot be changed, but their permissions can be customized.</p>}
                  </div>
                  <div className="flex gap-2 justify-end">
                    {!editingRole.isSystem && (
                      <button onClick={() => deleteRole(editingRole.id)} className="p-3 text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-500/10 rounded-xl hover:bg-red-100 dark:hover:bg-red-500/25 transition-colors"><Trash2 size={20}/></button>
                    )}
                    <button onClick={saveCurrentEditingRole} className="flex items-center gap-2 bg-blue-600 text-white px-5 py-3 rounded-xl font-bold hover:bg-blue-700 transition-colors"><Save size={18}/> Save Access Configuration</button>
                  </div>
                </div>

                <div className="space-y-4">
                  <h4 className="font-bold text-gray-900 dark:text-slate-100 text-sm uppercase tracking-wider text-gray-400 dark:text-slate-400">Access Capabilities</h4>
                  {AVAILABLE_PERMISSIONS.map(perm => {
                    const hasAccess = editingRole.permissions?.[perm.id] || false;
                    return (
                      <div key={perm.id} onClick={() => togglePermission(perm.id)} className={`flex items-center justify-between p-4 rounded-xl border-2 transition-all cursor-pointer hover:border-blue-300 dark:hover:border-blue-500/50 ${hasAccess ? 'border-blue-500 bg-blue-50/30 dark:bg-blue-500/10' : 'border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900'}`}>
                        <div>
                          <p className="font-bold text-gray-900 dark:text-slate-100 text-sm">{perm.label}</p>
                          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">{perm.desc}</p>
                        </div>
                        <div className={`w-6 h-6 rounded-full flex items-center justify-center ${hasAccess ? 'bg-blue-600 text-white' : 'bg-gray-200 dark:bg-slate-700 text-gray-400 dark:text-slate-300'}`}>
                          {hasAccess ? <CheckCircle2 size={14}/> : <XCircle size={14}/>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="h-full min-h-[350px] flex flex-col items-center justify-center text-gray-400 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 border-2 border-dashed border-gray-200 dark:border-slate-800 rounded-2xl p-6 text-center">
                <Shield size={40} className="mb-3 text-gray-300 animate-pulse" />
                <p className="font-bold text-gray-500 dark:text-slate-400">Access Control Blueprint Panel</p>
                <p className="text-xs text-gray-400 dark:text-slate-400 max-w-xs mt-1">Select a title configuration profile on the left to map or inspect active security descriptors.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* --- SECTION: CORPORATE PROMOTIONS --- */}
      {activeSettingsSection === 'promotions' && agencySettings && (
        <div className="space-y-6">
          <div className="bg-[#1e293b] rounded-2xl border border-slate-700 shadow-xl overflow-hidden">
             <div className="p-6 border-b border-slate-700 flex items-center gap-3">
               <div className="text-blue-400"><Compass size={24}/></div>
               <div>
                  <h3 className="font-bold text-white text-lg flex items-center gap-1.5">
                    Roam & Promotion Qualification Benchmarks
                    {/* This header sits right at the top edge of a `overflow-hidden` dark
                        card (barely 24px of padding above it) - the tooltip's default "top"
                        placement got clipped by that overflow boundary before it could even
                        render, making the "?" look broken/invisible. "bottom" drops it down
                        into the header's own open space instead, where it can't get clipped. */}
                    <InfoTooltip text="Each tier is a Roam milestone level. A producer qualifies for a tier once their Year-to-Date Life Credits AND Total Credits both clear that tier's minimums." position="bottom" />
                  </h3>
                  <p className="text-xs text-slate-400">Set the specific targets for each tier. &quot;Min Life Credits&quot; and &quot;Total Credits&quot; power the Year-to-Date (YTD) Roam tracking engine. Every field starts blank - there are no pre-filled sample goals, so nothing counts toward qualification until you enter your own numbers here.</p>
               </div>
             </div>
             <div className="p-6">
                <div className="grid grid-cols-4 gap-4 mb-4 pb-2 border-b border-slate-700 text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                   <div>Level</div>
                   <div>Life Apps Target</div>
                   <div>Min Life Credits ($)</div>
                   <div>Total Credits Req. ($)</div>
                </div>
                <div className="space-y-4">
                   <div className="grid grid-cols-4 gap-4 items-center">
                      <div className="font-bold text-white text-sm">Level 1</div>
                      <div><input type="number" placeholder="0" value={agencySettings.roam_lvl1_apps || ''} onChange={e => setAgencySettings({...agencySettings, roam_lvl1_apps: Number(e.target.value)})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_lvl1_life_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_lvl1_life_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_lvl1_total_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_lvl1_total_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                   </div>
                   <div className="grid grid-cols-4 gap-4 items-center">
                      <div className="font-bold text-white text-sm">Level 2</div>
                      <div><input type="number" placeholder="0" value={agencySettings.roam_lvl2_apps || ''} onChange={e => setAgencySettings({...agencySettings, roam_lvl2_apps: Number(e.target.value)})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_lvl2_life_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_lvl2_life_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_lvl2_total_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_lvl2_total_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                   </div>
                   <div className="grid grid-cols-4 gap-4 items-center">
                      <div className="font-bold text-white text-sm">Level 3</div>
                      <div><input type="number" placeholder="0" value={agencySettings.roam_lvl3_apps || ''} onChange={e => setAgencySettings({...agencySettings, roam_lvl3_apps: Number(e.target.value)})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_lvl3_life_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_lvl3_life_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_lvl3_total_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_lvl3_total_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                   </div>
                   <div className="grid grid-cols-4 gap-4 items-center">
                      <div className="font-bold text-amber-400 text-sm">Exotic</div>
                      <div><input type="number" placeholder="0" value={agencySettings.roam_exotic_apps || ''} onChange={e => setAgencySettings({...agencySettings, roam_exotic_apps: Number(e.target.value)})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_exotic_life_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_exotic_life_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_exotic_total_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_exotic_total_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                   </div>
                   <div className="grid grid-cols-4 gap-4 items-center">
                      <div className="font-bold text-amber-400 text-sm">Exotic Plus</div>
                      <div><input type="number" placeholder="0" value={agencySettings.roam_exotic_plus_apps || ''} onChange={e => setAgencySettings({...agencySettings, roam_exotic_plus_apps: Number(e.target.value)})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_exotic_plus_life_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_exotic_plus_life_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                      <div><FormattedNumberInput placeholder="$0" value={agencySettings.roam_exotic_plus_total_cred || ''} onChange={v => setAgencySettings({...agencySettings, roam_exotic_plus_total_cred: v === '' ? 0 : v})} className="w-full bg-[#0f172a] border border-slate-700 rounded-lg p-2.5 text-white text-sm font-bold outline-none focus:border-blue-500" /></div>
                   </div>
                </div>
             </div>
          </div>
        </div>
      )}

      {activeSettingsSection === 'ips' && agencySettings && (
        <IpsSecuritiesSettings
          agencySettings={agencySettings}
          setAgencySettings={setAgencySettings}
          offices={offices}
          setOffices={setOffices}
          canEdit={isOwnerLevelRole(profile?.role)}
          showToast={showToast}
          onSaved={onIpsSettingsSaved}
        />
      )}

      {/* --- SECTION: CORPORATE TARGETS (OBA carrier-agnostic compliance toggles) --- */}
      {activeSettingsSection === 'corporate_targets' && agencySettings && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
              <div className="p-2 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 rounded-lg"><ToggleLeft size={20}/></div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-slate-100">Corporate Targets</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">Carrier-agnostic by default - turn on only the specific target features your agency wants to use.</p>
              </div>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between p-4 bg-cyan-50/50 dark:bg-cyan-500/10 border border-cyan-100 dark:border-cyan-500/30 rounded-xl">
                <div>
                  <h4 className="text-sm font-bold text-cyan-900 dark:text-cyan-300 flex items-center gap-1.5">
                    Enable Additional Earned Comp (AEC) Target Tracking
                    <InfoTooltip text="Additional Earned Comp is the extra 0-3% commission bump agencies can earn on top of base rates - toggling this on shows AEC widgets across the app; off hides them without losing any of your saved numbers." />
                  </h4>
                  <p className="text-xs text-cyan-700 dark:text-cyan-300 mt-0.5 max-w-xl">Shows the Additional Earned Comp widgets: the Revenue &amp; Additional Earned Comp tab&apos;s AEC Rate/Pacing Scorecard, the Cockpit&apos;s AEC Tier Sniper, and the onboarding Reveal page&apos;s AEC cards.</p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-4">
                  <input
                    type="checkbox"
                    className="sr-only peer"
                    checked={agencySettings.target_vc_active || false}
                    onChange={e => setAgencySettings({ ...agencySettings, target_vc_active: e.target.checked })}
                  />
                  <div className="w-11 h-6 bg-gray-300 dark:bg-slate-600 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white dark:peer-checked:after:border-slate-900 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white dark:after:bg-slate-900 after:border-gray-300 dark:after:border-slate-700 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-cyan-500 dark:peer-checked:bg-cyan-500"></div>
                </label>
              </div>

              <div className="flex items-center justify-between p-4 bg-amber-50/50 dark:bg-amber-500/10 border border-amber-100 dark:border-amber-500/30 rounded-xl">
                <div>
                  <h4 className="text-sm font-bold text-amber-900 dark:text-amber-300">Enable Roam Target Tracking</h4>
                  <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5 max-w-xl">Shows the Roam/Milestone widgets: the YTD Projections tab&apos;s Roam Qualifier and Annual Life Goal cards, and the Cockpit&apos;s Roam &amp; Milestone Qualifier.</p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0 ml-4">
                  <input
                    type="checkbox"
                    className="sr-only peer"
                    checked={agencySettings.target_roam_active || false}
                    onChange={e => setAgencySettings({ ...agencySettings, target_roam_active: e.target.checked })}
                  />
                  <div className="w-11 h-6 bg-gray-300 dark:bg-slate-600 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white dark:peer-checked:after:border-slate-900 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white dark:after:bg-slate-900 after:border-gray-300 dark:after:border-slate-700 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500 dark:peer-checked:bg-amber-500"></div>
                </label>
              </div>

              <p className="text-[11px] text-gray-400 dark:text-slate-400 pt-2">Both default to off. The underlying targets/benchmarks you&apos;ve set under Corporate Promotions and Office Locations are preserved either way - these switches only control whether their widgets render.</p>
            </div>
          </div>

          {/* --- CUSTOM TARGET BUILDER --- */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-indigo-100 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-200 rounded-lg"><Target size={20}/></div>
                <div>
                  <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-1.5">
                    Custom Target Builder
                    {/* Same top-of-overflow-hidden-card clipping issue as the Corporate
                        Promotions header above - "bottom" keeps it from getting cut off. */}
                    <InfoTooltip text="Build a goal from any real metric Centravity already tracks (apps, premium, quotes, touches) for any office/period, then choose whether the whole team sees it on the Scoreboard or it stays owner-only on the Revenue tab." position="bottom" />
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-slate-400">Define your own goals on top of real tracked metrics, and route each one to the team-visible Scoreboard or the owner-only Revenue tab.</p>
                </div>
              </div>
              <button
                onClick={() => setEditingCustomTarget({ name: '', metric_type: 'touchpoints', period: 'monthly', start_date: null, end_date: null, target_value: 0, office_id: null, display_location: 'scoreboard', tiers: [], feeds_into_target_id: null, active: true })}
                className="bg-indigo-600 text-white px-4 py-2 rounded-lg font-bold hover:bg-indigo-700 flex items-center gap-2 text-sm shrink-0"
              >
                <Plus size={16}/> Add Custom Target
              </button>
            </div>
            <div className="p-6 space-y-3">
              {(!customTargets || customTargets.length === 0) && (
                <p className="text-sm text-gray-400 dark:text-slate-400">No custom targets yet. Click &quot;Add Custom Target&quot; to build your first one.</p>
              )}
              {(customTargets || []).map((t: CustomTargetRow) => {
                const metricDef = getMetricDef(t.metric_type);
                const periodLabel = t.period === 'custom'
                  ? `${t.start_date ? new Date(t.start_date).toLocaleDateString() : '?'} - ${t.end_date ? new Date(t.end_date).toLocaleDateString() : '?'}`
                  : CUSTOM_TARGET_PERIODS.find(p => p.value === t.period)?.label || t.period;
                const officeName = t.office_id ? (offices.find((o: any) => o.id === t.office_id)?.name || 'Unknown Office') : 'All Locations';
                const tierCount = Array.isArray(t.tiers) ? t.tiers.length : 0;
                const feedsIntoName = t.feeds_into_target_id ? (customTargets || []).find((x: CustomTargetRow) => x.id === t.feeds_into_target_id)?.name : null;
                return (
                  <div key={t.id} className={`flex items-center justify-between p-4 border rounded-xl transition-colors ${t.active === false ? 'border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 opacity-60' : 'border-gray-200 dark:border-slate-800 hover:bg-gray-50 dark:hover:bg-slate-800'}`}>
                    <div>
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <h4 className="font-bold text-gray-900 dark:text-slate-100">{t.name}</h4>
                        <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${t.display_location === 'scoreboard' ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300'}`}>
                          {t.display_location === 'scoreboard' ? 'Scoreboard (Team)' : 'Revenue Tab (Owner)'}
                        </span>
                        {tierCount > 0 && <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300">{tierCount} Tier{tierCount === 1 ? '' : 's'}</span>}
                        {feedsIntoName && <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-cyan-100 dark:bg-cyan-500/15 text-cyan-700 dark:text-cyan-300">→ Feeds {feedsIntoName}</span>}
                        {t.active === false && <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-gray-200 dark:bg-slate-700 text-gray-500 dark:text-slate-300">Inactive</span>}
                      </div>
                      <p className="text-xs text-gray-500 dark:text-slate-400">{metricDef?.label || t.metric_type} • Target: {Number(t.target_value).toLocaleString()} • {periodLabel} • {officeName}</p>
                    </div>
                    <div className="flex gap-3 shrink-0">
                      <button onClick={() => setEditingCustomTarget(t)} className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 font-bold text-sm bg-blue-50 dark:bg-blue-500/10 px-3 py-1.5 rounded-lg">Edit</button>
                      <button onClick={() => setCustomTargetPendingDelete(t)} className="text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2 bg-red-50 dark:bg-red-500/10 rounded-lg"><Trash2 size={16}/></button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* --- MODAL: Custom Target Builder (Add/Edit) --- */}
      {editingCustomTarget && (() => {
        const availablePeriods = CUSTOM_TARGET_PERIODS.filter(p => getMetricDef(editingCustomTarget.metric_type || '')?.periods.includes(p.value));
        return (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-[60] animate-in fade-in duration-150">
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center gap-3 mb-5">
                <div className="p-2.5 bg-indigo-100 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 rounded-xl"><Target size={22}/></div>
                <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">{editingCustomTarget.id ? 'Edit Custom Target' : 'New Custom Target'}</h3>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-1">Target Name</label>
                  <input
                    type="text"
                    placeholder="e.g. Q3 Commercial Push"
                    value={editingCustomTarget.name || ''}
                    onChange={e => setEditingCustomTarget({ ...editingCustomTarget, name: e.target.value })}
                    className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-1">Metric</label>
                  <select
                    value={editingCustomTarget.metric_type || 'touchpoints'}
                    onChange={e => {
                      const def = getMetricDef(e.target.value);
                      const nextPeriod = def?.periods.includes(editingCustomTarget.period as any) ? editingCustomTarget.period : (def?.periods[0] || 'monthly');
                      setEditingCustomTarget({ ...editingCustomTarget, metric_type: e.target.value, period: nextPeriod });
                    }}
                    className="w-full p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 dark:text-slate-100 text-sm"
                  >
                    {CUSTOM_TARGET_METRICS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-1">Timeframe</label>
                    <select
                      value={editingCustomTarget.period || 'monthly'}
                      onChange={e => setEditingCustomTarget({ ...editingCustomTarget, period: e.target.value as any })}
                      className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                    >
                      {availablePeriods.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-1">Target Value</label>
                    <FormattedNumberInput
                      prefix={getMetricDef(editingCustomTarget.metric_type || '')?.aggregate === 'premium_sum' ? '$' : ''}
                      value={editingCustomTarget.target_value ?? 0}
                      onChange={v => setEditingCustomTarget({ ...editingCustomTarget, target_value: v === '' ? 0 : v })}
                      className="w-full p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                {editingCustomTarget.period === 'custom' && (
                  <div className="grid grid-cols-2 gap-4 p-4 bg-indigo-50/50 dark:bg-indigo-500/10 border border-indigo-100 dark:border-indigo-500/30 rounded-xl">
                    <div>
                      <label className="block text-xs font-bold text-indigo-700 dark:text-indigo-300 uppercase tracking-wider mb-1">Start Date</label>
                      <input
                        type="date"
                        value={toDateInputValue(editingCustomTarget.start_date)}
                        onChange={e => setEditingCustomTarget({ ...editingCustomTarget, start_date: e.target.value ? new Date(`${e.target.value}T00:00:00`).toISOString() : null })}
                        className="w-full p-2.5 bg-white border border-indigo-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-indigo-700 dark:text-indigo-300 uppercase tracking-wider mb-1">End Date</label>
                      <input
                        type="date"
                        value={toDateInputValue(editingCustomTarget.end_date)}
                        onChange={e => setEditingCustomTarget({ ...editingCustomTarget, end_date: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : null })}
                        className="w-full p-2.5 bg-white border border-indigo-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-1">Location Scope</label>
                  <select
                    value={editingCustomTarget.office_id || ''}
                    onChange={e => setEditingCustomTarget({ ...editingCustomTarget, office_id: e.target.value || null })}
                    className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                  >
                    <option value="">All Locations (Combined)</option>
                    {offices.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </div>

                {/* --- TIER BUILDER --- */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider">Milestone Tiers (Optional)</label>
                    <button
                      type="button"
                      onClick={() => {
                        const tiers = Array.isArray(editingCustomTarget.tiers) ? editingCustomTarget.tiers : [];
                        setEditingCustomTarget({ ...editingCustomTarget, tiers: [...tiers, { id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : Date.now(), name: `Tier ${tiers.length + 1}`, threshold_metric: 0, reward_credit_value: 0 }] });
                      }}
                      className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/10 px-3 py-1.5 rounded-lg flex items-center gap-1"
                    >
                      <Plus size={14}/> Add Tier
                    </button>
                  </div>
                  <p className="text-[11px] text-gray-400 dark:text-slate-400 mb-2">Each tier fires once this target&apos;s own metric hits its threshold. The reward credit value only does something if this target &quot;feeds into&quot; another one below.</p>
                  {(!editingCustomTarget.tiers || editingCustomTarget.tiers.length === 0) ? (
                    <p className="text-xs text-gray-400 dark:text-slate-400 italic p-3 bg-gray-50 dark:bg-slate-800 rounded-lg border border-dashed border-gray-200 dark:border-slate-800">No tiers - this is a simple single-threshold target.</p>
                  ) : (
                    <div className="space-y-2">
                      {editingCustomTarget.tiers.map((tier: any, idx: number) => (
                        <div key={tier.id ?? idx} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg p-2.5">
                          <input
                            type="text"
                            placeholder="Tier name"
                            value={tier.name || ''}
                            onChange={e => {
                              const tiers = [...(editingCustomTarget.tiers || [])];
                              tiers[idx] = { ...tiers[idx], name: e.target.value };
                              setEditingCustomTarget({ ...editingCustomTarget, tiers });
                            }}
                            className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-xs font-bold text-gray-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                          <div>
                            <FormattedNumberInput
                              placeholder="Threshold"
                              prefix={getMetricDef(editingCustomTarget.metric_type || '')?.aggregate === 'premium_sum' ? '$' : ''}
                              value={tier.threshold_metric ?? 0}
                              onChange={v => {
                                const tiers = [...(editingCustomTarget.tiers || [])];
                                tiers[idx] = { ...tiers[idx], threshold_metric: v === '' ? 0 : v };
                                setEditingCustomTarget({ ...editingCustomTarget, tiers });
                              }}
                              className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-xs font-bold text-gray-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            <p className="text-[9px] text-gray-400 dark:text-slate-400 mt-0.5">Threshold to hit</p>
                          </div>
                          <div>
                            <FormattedNumberInput
                              placeholder="Reward credits"
                              prefix=""
                              value={tier.reward_credit_value ?? 0}
                              onChange={v => {
                                const tiers = [...(editingCustomTarget.tiers || [])];
                                tiers[idx] = { ...tiers[idx], reward_credit_value: v === '' ? 0 : v };
                                setEditingCustomTarget({ ...editingCustomTarget, tiers });
                              }}
                              className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-xs font-bold text-gray-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                            <p className="text-[9px] text-gray-400 dark:text-slate-400 mt-0.5">Bonus credit value</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const tiers = (editingCustomTarget.tiers || []).filter((_: any, i: number) => i !== idx);
                              setEditingCustomTarget({ ...editingCustomTarget, tiers });
                            }}
                            className="text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2 bg-red-50 dark:bg-red-500/10 rounded-lg shrink-0"
                          >
                            <Trash2 size={14}/>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* --- FEEDS INTO (CASCADING LINK) --- */}
                <div>
                  <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-1">Feeds Into (Optional)</label>
                  <select
                    value={editingCustomTarget.feeds_into_target_id || ''}
                    onChange={e => setEditingCustomTarget({ ...editingCustomTarget, feeds_into_target_id: e.target.value || null })}
                    className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                  >
                    <option value="">Standalone (doesn&apos;t feed anywhere)</option>
                    {(customTargets || [])
                      .filter((t: CustomTargetRow) => t.id && t.id !== editingCustomTarget.id && t.feeds_into_target_id !== editingCustomTarget.id)
                      .map((t: CustomTargetRow) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                  <p className="text-[11px] text-gray-400 dark:text-slate-400 mt-1">When this mini-promo&apos;s tiers above are achieved, their reward credits are added on top of the selected master target&apos;s progress.</p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 dark:text-slate-200 uppercase tracking-wider mb-2">Display Location</label>
                  <div className="grid grid-cols-1 gap-2">
                    <label className={`flex items-center gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition-all ${editingCustomTarget.display_location === 'scoreboard' ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-500/10' : 'border-gray-200 dark:border-slate-800 hover:bg-gray-50 dark:hover:bg-slate-800'}`}>
                      <input type="radio" name="display_location" checked={editingCustomTarget.display_location === 'scoreboard'} onChange={() => setEditingCustomTarget({ ...editingCustomTarget, display_location: 'scoreboard' })} className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <div>
                        <p className="font-bold text-sm text-gray-900 dark:text-slate-100">Scoreboard (Team Visible)</p>
                        <p className="text-xs text-gray-500 dark:text-slate-400">Shown to the whole team on the Dashboard Scoreboard tab.</p>
                      </div>
                    </label>
                    <label className={`flex items-center gap-3 p-3.5 rounded-xl border-2 cursor-pointer transition-all ${editingCustomTarget.display_location === 'revenue' ? 'border-purple-500 bg-purple-50 dark:bg-purple-500/10' : 'border-gray-200 dark:border-slate-800 hover:bg-gray-50 dark:hover:bg-slate-800'}`}>
                      <input type="radio" name="display_location" checked={editingCustomTarget.display_location === 'revenue'} onChange={() => setEditingCustomTarget({ ...editingCustomTarget, display_location: 'revenue' })} className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                      <div>
                        <p className="font-bold text-sm text-gray-900 dark:text-slate-100">Revenue Tab (Owner Only)</p>
                        <p className="text-xs text-gray-500 dark:text-slate-400">Only visible on the Revenue &amp; AEC tab, gated by the same permission as the rest of that tab.</p>
                      </div>
                    </label>
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-1">
                  <input
                    type="checkbox"
                    id="custom-target-active"
                    checked={editingCustomTarget.active ?? true}
                    onChange={e => setEditingCustomTarget({ ...editingCustomTarget, active: e.target.checked })}
                    className="w-5 h-5 text-indigo-600 dark:text-indigo-400 rounded cursor-pointer"
                  />
                  <label htmlFor="custom-target-active" className="text-sm font-bold text-gray-700 dark:text-slate-200 cursor-pointer">Active (uncheck to hide without deleting)</label>
                </div>
              </div>

              <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-gray-100 dark:border-slate-800">
                <button onClick={() => setEditingCustomTarget(null)} className="text-sm font-bold text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-700 px-5 py-2.5 rounded-lg transition-colors">Cancel</button>
                <button
                  onClick={async () => {
                    if (!editingCustomTarget.name?.trim()) { showToast("Give the target a name first.", "error"); return; }
                    await handleSaveCustomTarget(editingCustomTarget);
                    setEditingCustomTarget(null);
                  }}
                  className="text-sm font-bold text-white bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 rounded-lg transition-colors"
                >
                  Save Target
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- MODAL: Confirm Delete Custom Target --- */}
      {customTargetPendingDelete && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-[60] animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-md w-full p-6">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2.5 bg-red-100 dark:bg-red-500/15 text-red-600 dark:text-red-400 rounded-xl"><AlertCircle size={22}/></div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Delete Custom Target?</h3>
            </div>
            <p className="text-sm text-gray-600 dark:text-slate-300 mb-6">
              Are you sure you want to delete <span className="font-bold text-gray-900 dark:text-slate-100">{customTargetPendingDelete.name}</span>? This can&apos;t be undone.
            </p>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setCustomTargetPendingDelete(null)} className="text-sm font-bold text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-700 px-5 py-2.5 rounded-lg transition-colors">Cancel</button>
              <button
                type="button"
                onClick={() => { handleDeleteCustomTarget(customTargetPendingDelete.id); setCustomTargetPendingDelete(null); }}
                className="text-sm font-bold text-white bg-red-600 hover:bg-red-700 px-5 py-2.5 rounded-lg transition-colors"
              >
                Yes, Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- SECTION: LOCATIONS --- */}
      {activeSettingsSection === 'locations' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
             <div className="p-2 bg-indigo-100 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-200 rounded-lg"><MapPin size={20}/></div>
             <div><h3 className="font-bold text-gray-900 dark:text-slate-100">Office Locations & Financials</h3><p className="text-xs text-gray-500 dark:text-slate-400">Manage branches and set localized production, revenue, and Additional Earned Comp (AEC) targets</p></div>
          </div>
          <div className="p-6 space-y-4">
            <div className="flex gap-4">
              <input type="text" value={newLocationName} onChange={e => setNewLocationName(e.target.value)} placeholder="New Location Name (e.g. South Branch)" className="flex-1 p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-bold dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
              <button onClick={() => { if(newLocationName) { handleAddLocation(newLocationName); setNewLocationName(""); } }} className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-3 rounded-xl font-bold transition-colors">Add</button>
            </div>
            
            <div className="space-y-4 mt-6 pt-4 border-t border-gray-100 dark:border-slate-800">
              {offices.map((office: any) => (
                <div key={office.id} className="border border-gray-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900">
                  <div className="flex items-center gap-4 p-4">
                    <input type="text" value={office.name} onChange={e => handleUpdateLocation(office.id, e.target.value)} className="flex-1 bg-transparent font-bold outline-none border-b border-dashed border-gray-300 dark:border-slate-600 focus:border-blue-500 dark:focus:border-blue-500 p-1 dark:text-slate-100" />
                    
                    <button 
                      onClick={() => setExpandedLocationId(expandedLocationId === office.id ? null : office.id)} 
                      className={`px-4 py-2 rounded-lg font-bold text-sm transition-colors ${expandedLocationId === office.id ? 'bg-indigo-100 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300' : 'bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 hover:bg-gray-200 dark:hover:bg-slate-700'}`}
                    >
                      {expandedLocationId === office.id ? 'Close Branch Settings' : 'Edit Branch Settings'}
                    </button>
                    
                    <button onClick={() => handleDeleteLocation(office.id)} className="text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2"><Trash2 size={18}/></button>
                  </div>
                  
                  {expandedLocationId === office.id && (
                    <div className="p-6 bg-indigo-50/30 dark:bg-indigo-500/10 border-t border-gray-100 dark:border-slate-800 animate-in slide-in-from-top-2">
                       
                       {/* PRODUCTION TARGETS */}
                       <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-4 border-b border-indigo-100 dark:border-indigo-500/30 pb-2">1. Annual Production Targets</h4>
                       <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                          <div><label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Annual Target Premium ($)</label><FormattedNumberInput value={localOfficeData[office.id]?.annual_target_premium || 0} onChange={v => updateLocalOffice(office.id, 'annual_target_premium', v === '' ? 0 : v)} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-indigo-600 font-bold dark:text-slate-100" /></div>
                          <div><label className="block text-xs font-bold text-gray-500 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Annual Target Life Apps</label><input type="number" value={localOfficeData[office.id]?.annual_target_life_apps || 0} onChange={e => updateLocalOffice(office.id, 'annual_target_life_apps', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-indigo-600 font-bold dark:text-slate-100" /></div>
                       </div>
                       <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                          <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Auto Apps</label><input type="number" value={localOfficeData[office.id]?.annual_target_auto_apps || 0} onChange={e => updateLocalOffice(office.id, 'annual_target_auto_apps', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                          <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Fire Apps</label><input type="number" value={localOfficeData[office.id]?.annual_target_fire_apps || 0} onChange={e => updateLocalOffice(office.id, 'annual_target_fire_apps', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                          <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Commercial Apps</label><input type="number" value={localOfficeData[office.id]?.annual_target_commercial_apps || 0} onChange={e => updateLocalOffice(office.id, 'annual_target_commercial_apps', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                          <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Health Apps</label><input type="number" value={localOfficeData[office.id]?.annual_target_health_apps || 0} onChange={e => updateLocalOffice(office.id, 'annual_target_health_apps', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                       </div>

                       {/* BASE COMMISSIONS & BOOK SIZE */}
                       <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-4 border-b border-indigo-100 dark:border-indigo-500/30 pb-2">2. Base Commission Rates & Book Size</h4>
                       <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Auto Base (%)</label><input type="number" value={localOfficeData[office.id]?.base_comm_auto ?? 8} onChange={e => updateLocalOffice(office.id, 'base_comm_auto', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Fire Base (%)</label><input type="number" value={localOfficeData[office.id]?.base_comm_fire ?? 8} onChange={e => updateLocalOffice(office.id, 'base_comm_fire', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Life Base (%)</label><input type="number" value={localOfficeData[office.id]?.base_comm_life ?? 20} onChange={e => updateLocalOffice(office.id, 'base_comm_life', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Health Base (%)</label><input type="number" value={localOfficeData[office.id]?.base_comm_health ?? 20} onChange={e => updateLocalOffice(office.id, 'base_comm_health', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                       </div>
                       <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                         <div><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Auto Book ($)</label><FormattedNumberInput value={localOfficeData[office.id]?.book_size_auto || 0} onChange={v => updateLocalOffice(office.id, 'book_size_auto', v === '' ? 0 : v)} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Fire Book ($)</label><FormattedNumberInput value={localOfficeData[office.id]?.book_size_fire || 0} onChange={v => updateLocalOffice(office.id, 'book_size_fire', v === '' ? 0 : v)} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Life Book ($)</label><FormattedNumberInput value={localOfficeData[office.id]?.book_size_life || 0} onChange={v => updateLocalOffice(office.id, 'book_size_life', v === '' ? 0 : v)} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Health Book ($)</label><FormattedNumberInput value={localOfficeData[office.id]?.book_size_health || 0} onChange={v => updateLocalOffice(office.id, 'book_size_health', v === '' ? 0 : v)} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                       </div>

                       {/* PRIOR PIF & LAPSE RATES */}
                       <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-4 border-b border-indigo-100 dark:border-indigo-500/30 pb-2 flex items-center gap-1.5">
                         3. Prior Year Policies In Force (PIF) &amp; Lapse/Cancel Rates (%)
                         <InfoTooltip text="PIF = Policies In Force, i.e. how many active policies this branch carried at the end of last year. Lapse/Cancel Rate is the % of that book that lapsed or got cancelled - used to project renewal book decay." />
                       </h4>
                       <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-4">
                         <div className="bg-white border border-gray-200 p-3 rounded-lg dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Prior Year Auto PIF</label><input type="number" value={localOfficeData[office.id]?.prior_pif_auto || 0} onChange={e => updateLocalOffice(office.id, 'prior_pif_auto', Number(e.target.value))} className="w-full p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div className="bg-white border border-gray-200 p-3 rounded-lg dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Prior Year Fire PIF</label><input type="number" value={localOfficeData[office.id]?.prior_pif_fire || 0} onChange={e => updateLocalOffice(office.id, 'prior_pif_fire', Number(e.target.value))} className="w-full p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div className="bg-white border border-gray-200 p-3 rounded-lg dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Prior Year Life PIF</label><input type="number" value={localOfficeData[office.id]?.prior_pif_life || 0} onChange={e => updateLocalOffice(office.id, 'prior_pif_life', Number(e.target.value))} className="w-full p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div className="bg-red-50 border border-red-100 p-3 rounded-lg dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-red-800 dark:text-red-300 uppercase tracking-wider mb-1">Auto Last Month (%)</label><input type="number" value={localOfficeData[office.id]?.prev_month_lapse_auto || 0} onChange={e => updateLocalOffice(office.id, 'prev_month_lapse_auto', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-500/30 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div className="bg-red-50 border border-red-100 p-3 rounded-lg dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-red-800 dark:text-red-300 uppercase tracking-wider mb-1">Fire Last Month (%)</label><input type="number" value={localOfficeData[office.id]?.prev_month_lapse_fire || 0} onChange={e => updateLocalOffice(office.id, 'prev_month_lapse_fire', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-500/30 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div className="bg-red-50 border border-red-100 p-3 rounded-lg dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-red-800 dark:text-red-300 uppercase tracking-wider mb-1">Life Last Month (%)</label><input type="number" value={localOfficeData[office.id]?.prev_month_lapse_life || 0} onChange={e => updateLocalOffice(office.id, 'prev_month_lapse_life', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-red-200 dark:border-red-500/30 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                       </div>
                       <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">YTD Global Rate</label><input type="number" value={localOfficeData[office.id]?.ytd_lapse_cancel_rate || 0} onChange={e => updateLocalOffice(office.id, 'ytd_lapse_cancel_rate', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">YTD Auto</label><input type="number" value={localOfficeData[office.id]?.ytd_lapse_cancel_auto || 0} onChange={e => updateLocalOffice(office.id, 'ytd_lapse_cancel_auto', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">YTD Fire</label><input type="number" value={localOfficeData[office.id]?.ytd_lapse_cancel_fire || 0} onChange={e => updateLocalOffice(office.id, 'ytd_lapse_cancel_fire', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                         <div><label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">YTD Life</label><input type="number" value={localOfficeData[office.id]?.ytd_lapse_cancel_life || 0} onChange={e => updateLocalOffice(office.id, 'ytd_lapse_cancel_life', Number(e.target.value))} className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                       </div>

                       {/* ADDITIONAL EARNED COMP - AEC 2.0 from calendar 2027; legacy 3-bucket layout through Dec 31, 2026 */}
                       {aec2Live ? (
                       <>
                       <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-4 border-b border-indigo-100 dark:border-indigo-500/30 pb-2 flex items-center gap-1.5">
                         4. Additional Earned Comp — AEC 2.0
                         <InfoTooltip text="Eight earning rows plus the FS P&C Production qualifier gate. Each row earns linearly from Min to Max up to its Available Rate; the total is capped at the Max Total Rate Cap." />
                       </h4>
                       <div className="mb-6">
                         <Aec2ConfigEditor
                           config={normalizeAec2Config(localOfficeData[office.id]?.aec_v2_config)}
                           onChange={next => updateLocalOffice(office.id, 'aec_v2_config', next)}
                           baseRate={Number(localOfficeData[office.id]?.current_vc_rate) || 0}
                           onBaseRateChange={v => updateLocalOffice(office.id, 'current_vc_rate', v)}
                           carryoverYear={currentCalendarYear}
                           carryoverSource={agencySettings?.id ? { agencyId: agencySettings.id, officeId: office.id, productLines: agencySettings?.custom_product_lines, soleOffice: offices.length === 1 } : undefined}
                         />
                       </div>
                       </>
                       ) : (
                       <>
                       <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-4 border-b border-indigo-100 dark:border-indigo-500/30 pb-2 flex items-center gap-1.5">
                         4. Additional Earned Comp (AEC) Targets
                         <InfoTooltip text="Additional Earned Comp is the extra 0-3% commission bump on top of base rates, earned by hitting Auto/Fire app-gain and Financial Services commission thresholds. Set the Min/Max app or dollar range for each bucket below." />
                       </h4>
                       <div className="mb-4 rounded-lg border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs font-medium text-indigo-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                         AEC 2.0 for {AEC2_START_YEAR} can be configured in{' '}
                         <button type="button" onClick={() => setActiveSettingsSection('annual_plan')} className="font-bold underline underline-offset-2">Settings → Annual Plan</button>
                         {' '}(plan year {AEC2_START_YEAR}). These {currentCalendarYear} limits stay live through December 31.
                       </div>
                       <div className="w-1/3 mb-4">
                         <label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Current Base AEC Rate (%)</label>
                         <input type="number" value={localOfficeData[office.id]?.current_vc_rate || 0} onChange={e => updateLocalOffice(office.id, 'current_vc_rate', Number(e.target.value))} className="w-full p-2.5 bg-white border border-blue-200 rounded-lg text-sm font-bold text-blue-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                       </div>
                       <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                         <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-gray-200 dark:border-slate-800">
                            <label className="block text-xs font-bold text-gray-900 dark:text-slate-100 mb-3">Auto Gain Limits (Apps)</label>
                            <div className="flex gap-4">
                              <div className="flex-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase">Min</label><input type="number" value={localOfficeData[office.id]?.vc_min_auto_gain || 0} onChange={e => updateLocalOffice(office.id, 'vc_min_auto_gain', Number(e.target.value))} className="w-full mt-1 p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                              <div className="flex-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase">Max</label><input type="number" value={localOfficeData[office.id]?.vc_max_auto_gain ?? 100} onChange={e => updateLocalOffice(office.id, 'vc_max_auto_gain', Number(e.target.value))} className="w-full mt-1 p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                            </div>
                         </div>
                         <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-gray-200 dark:border-slate-800">
                            <label className="block text-xs font-bold text-gray-900 dark:text-slate-100 mb-3">Fire Gain Limits (Apps)</label>
                            <div className="flex gap-4">
                              <div className="flex-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase">Min</label><input type="number" value={localOfficeData[office.id]?.vc_min_fire_gain || 0} onChange={e => updateLocalOffice(office.id, 'vc_min_fire_gain', Number(e.target.value))} className="w-full mt-1 p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                              <div className="flex-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase">Max</label><input type="number" value={localOfficeData[office.id]?.vc_max_fire_gain ?? 100} onChange={e => updateLocalOffice(office.id, 'vc_max_fire_gain', Number(e.target.value))} className="w-full mt-1 p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                            </div>
                         </div>
                         <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-gray-200 dark:border-slate-800 md:col-span-2">
                            <label className="flex items-center gap-1 text-xs font-bold text-gray-900 dark:text-slate-100 mb-3">
                              Financial Services (FS) Commission Limits ($) (Life, Health, IPS)
                              <InfoTooltip text="The Min/Max dollar range of Life + Health (+ IPS) commission that maps to the 0-2% Financial Services portion of the Additional Earned Comp rate above." />
                            </label>
                            <div className="flex gap-4">
                              <div className="flex-1"><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase">Min</label><FormattedNumberInput value={localOfficeData[office.id]?.vc_min_fs_comm || 0} onChange={v => updateLocalOffice(office.id, 'vc_min_fs_comm', v === '' ? 0 : v)} className="w-full mt-1 p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                              <div className="flex-1"><label className="block text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase">Max</label><FormattedNumberInput value={localOfficeData[office.id]?.vc_max_fs_comm ?? 10000} onChange={v => updateLocalOffice(office.id, 'vc_max_fs_comm', v === '' ? 0 : v)} className="w-full mt-1 p-2 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                            </div>
                         </div>
                       </div>
                       </>
                       )}

                       {/* LOCAL BONUS WIDGET */}
                       <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300 mb-4 border-b border-indigo-100 dark:border-indigo-500/30 pb-2 mt-8">5. Branch Live Bonus Widget</h4>
                       <div className="flex items-center gap-3 mb-4">
                         <input 
                           type="checkbox" 
                           id={`bonus-active-${office.id}`} 
                           checked={localOfficeData[office.id]?.team_bonus_active || false} 
                           onChange={e => updateLocalOffice(office.id, 'team_bonus_active', e.target.checked)}
                           className="w-5 h-5 text-indigo-600 dark:text-indigo-400 rounded cursor-pointer"
                         />
                         <label htmlFor={`bonus-active-${office.id}`} className="font-bold text-gray-900 dark:text-slate-100 cursor-pointer">Activate Branch Bonus Widget</label>
                       </div>
                       
                       {localOfficeData[office.id]?.team_bonus_active && (
                         <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6 bg-indigo-50/50 dark:bg-indigo-500/10 p-4 rounded-xl border border-indigo-100 dark:border-indigo-500/30">
                            <div>
                              <label className="block text-[10px] font-bold text-indigo-800 dark:text-indigo-300 uppercase tracking-wider mb-2">Tracked Metric</label>
                              <select 
                                value={localOfficeData[office.id]?.team_bonus_metric || 'total_apps'} 
                                onChange={e => updateLocalOffice(office.id, 'team_bonus_metric', e.target.value)}
                                className="w-full p-2 bg-white border border-indigo-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 text-sm dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                              >
                                <option value="total_apps">Total Apps Bound (MTD)</option>
                                <option value="total_premium">Total Premium (MTD)</option>
                                <option value="total_quotes">Total Quotes (MTD)</option>
                                {(agencySettings?.custom_product_lines || DEFAULT_LINES).map((lineObj: any) => (
                                   <React.Fragment key={`loc_${lineObj.name}`}>
                                      <option value={`line_apps_${lineObj.name}`}>{lineObj.name} Apps (MTD)</option>
                                      <option value={`line_quotes_${lineObj.name}`}>{lineObj.name} Quotes (MTD)</option>
                                   </React.Fragment>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-indigo-800 dark:text-indigo-300 uppercase tracking-wider mb-2">Goal Target</label>
                              <FormattedNumberInput
                                prefix={localOfficeData[office.id]?.team_bonus_metric === 'total_premium' ? '$' : ''}
                                value={localOfficeData[office.id]?.team_bonus_target || 0}
                                onChange={v => updateLocalOffice(office.id, 'team_bonus_target', v === '' ? 0 : v)}
                                className="w-full p-2 bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-500/30 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 dark:text-slate-100"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-indigo-800 dark:text-indigo-300 uppercase tracking-wider mb-2">The Reward</label>
                              <input 
                                type="text" 
                                placeholder="e.g. Friday Lunch!"
                                value={localOfficeData[office.id]?.team_bonus_reward || ''} 
                                onChange={e => updateLocalOffice(office.id, 'team_bonus_reward', e.target.value)} 
                                className="w-full p-2 bg-white border border-indigo-200 rounded-lg outline-none focus:ring-2 focus:ring-indigo-500 font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" 
                              />
                            </div>
                         </div>
                       )}

                       <div className="flex justify-end border-t border-indigo-100 dark:border-indigo-500/30 pt-4">
                          <button onClick={() => handleSaveBranchClick(office.id)} className="bg-indigo-600 hover:bg-indigo-700 text-white px-8 py-3 rounded-xl font-bold transition-colors flex items-center gap-2 shadow-sm">
                             <Save size={18} /> Save Branch Settings
                          </button>
                       </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* --- SECTION: TEAM MANAGEMENT --- */}
      {activeSettingsSection === 'team' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 mb-6 flex flex-col sm:flex-row justify-between sm:items-center gap-4">
             <div>
               <h3 className="font-bold text-gray-900 dark:text-slate-100 text-lg">Invite Team Members</h3>
               <p className="text-sm text-gray-500 dark:text-slate-400">Send a personal email invite with their role (and location) already set up.</p>
             </div>
             <button
               onClick={() => { setInviteFormError(''); setShowInviteModal(true); }}
               className="flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-5 py-3 rounded-xl font-bold transition-colors shrink-0"
             >
               <UserPlus size={18} /> Invite Team Member
             </button>
          </div>

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 mb-6 flex justify-between items-center">
             <div>
               <h3 className="font-bold text-gray-900 dark:text-slate-100 text-lg">Agency Invite Code</h3>
               <p className="text-sm text-gray-500 dark:text-slate-400">Share this code with new team members so they can join your agency during registration.</p>
             </div>
             <div className="flex gap-2 items-center">
               <code className="bg-gray-100 dark:bg-slate-700 px-4 py-2 rounded-lg font-mono text-gray-800 dark:text-slate-200 font-bold border border-gray-200 dark:border-slate-800">{profile?.agency_id}</code>
               <button onClick={() => { navigator.clipboard.writeText(profile?.agency_id); showToast("Invite code copied!", "success"); }} className="p-2 bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/25 rounded-lg transition-colors">
                 <Copy size={20} />
               </button>
             </div>
          </div>

          {(teamInvites || []).some((inv: any) => inv.status === 'pending') && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden mb-6">
              <div className="p-5 border-b border-gray-100 dark:border-slate-800 flex items-center gap-2">
                <Mail size={16} className="text-gray-400 dark:text-slate-400" />
                <h3 className="font-bold text-gray-900 dark:text-slate-100 text-sm">Pending Invites ({(teamInvites || []).filter((inv: any) => inv.status === 'pending').length})</h3>
              </div>
              <div className="divide-y divide-gray-50 dark:divide-slate-800">
                {(teamInvites || []).filter((inv: any) => inv.status === 'pending').map((invite: any) => {
                  const inviteOffice = offices.find((o: any) => o.id === invite.office_id);
                  const inviteName = [invite.first_name, invite.last_name].filter(Boolean).join(' ');
                  return (
                    <div key={invite.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-bold text-gray-800 dark:text-slate-200 text-sm truncate">{inviteName || invite.email}</p>
                          <span className={`inline-block text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${ROLE_BADGE_CLASSES[invite.role] || 'bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200'}`}>{ROLE_LABELS[invite.role] || invite.role}</span>
                        </div>
                        <p className="text-xs text-gray-400 dark:text-slate-400 mt-0.5 truncate">
                          {invite.email}{inviteOffice ? ` · ${inviteOffice.name}` : ''} · Invited {new Date(invite.created_at).toLocaleDateString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => handleResendInvite(invite.id)}
                          disabled={resendingInviteId === invite.id}
                          className="flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 bg-blue-50 dark:bg-blue-500/10 hover:bg-blue-100 dark:hover:bg-blue-500/25 disabled:opacity-60 px-3 py-1.5 rounded-lg transition-colors"
                        >
                          {resendingInviteId === invite.id ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                          Resend Email
                        </button>
                        <button
                          onClick={() => { if (window.confirm(`Revoke the invite for ${invite.email}?`)) handleRevokeInvite?.(invite.id); }}
                          className="flex items-center gap-1.5 text-xs font-bold text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/25 px-3 py-1.5 rounded-lg transition-colors"
                        >
                          <Ban size={14} /> Revoke
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {(() => {
            // Owner/admin get their own "Agency Leadership" section, separate from the
            // rank-and-file producer grid below — same card, same click-to-edit behavior,
            // just visually pulled out so an owner's personal goals/production tracking
            // (which the Scoreboard and Commission tab now also bucket separately, see
            // components/DashboardTab.tsx and components/CommissionTab.tsx) doesn't read
            // as "just another row" mixed into the team roster.
            const renderMemberCard = (member: any) => {
              const memberOffice = offices.find((o: any) => o.id === member.office_id);
              const memberPlan = compPlans.find((p: any) => p.id === member.comp_plan_id);
              const isService = member.role === 'service';
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => setEditingMemberId(member.id)}
                  className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-5 hover:border-blue-300 dark:hover:border-blue-500/50 hover:shadow-md transition-all"
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <ProfileAvatar src={member.avatar_url} name={`${member.first_name} ${member.last_name}`} size="md" />
                      <div>
                        <h3 className="font-bold text-gray-900 dark:text-slate-100 text-base">{member.first_name} {member.last_name}</h3>
                        <span className={`inline-block mt-1.5 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${ROLE_BADGE_CLASSES[member.role] || 'bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200'}`}>{ROLE_LABELS[member.role] || member.role}</span>
                      </div>
                    </div>
                    {member.on_vacation && <span title="On Vacation / OOO" className="text-indigo-500 dark:text-indigo-400 shrink-0"><Plane size={16}/></span>}
                  </div>

                  <div className="space-y-1.5 text-xs mb-4">
                    <div className="flex items-center gap-1.5 text-gray-600 dark:text-slate-300"><MapPin size={12} className="text-gray-400 dark:text-slate-400 shrink-0"/><span className="font-semibold truncate">{memberOffice?.name || 'Unassigned Location'}</span></div>
                    <div className="flex items-center gap-1.5 text-gray-600 dark:text-slate-300"><DollarSign size={12} className="text-gray-400 dark:text-slate-400 shrink-0"/><span className="font-semibold truncate">{memberPlan?.name || 'No Comp Plan Assigned'}</span></div>
                  </div>

                  <div className="grid grid-cols-3 gap-2 pt-3 border-t border-gray-100 dark:border-slate-800">
                    <div className="text-center">
                      <div className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wide">Touches</div>
                      <div className="text-base font-black text-gray-900 dark:text-slate-100">{member.daily_target_touchpoints || 0}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wide">{isService ? 'Res.' : 'Quotes'}</div>
                      <div className="text-base font-black text-gray-900 dark:text-slate-100">{member.daily_target_quotes || 0}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wide">{isService ? 'X-Sell' : 'Apps'}</div>
                      <div className="text-base font-black text-gray-900 dark:text-slate-100">{member.daily_target_bound || 0}</div>
                    </div>
                  </div>
                </button>
              );
            };

            const leadership = team.filter((m: any) => isOwnerLevelRole(m.role));
            const producers = team.filter((m: any) => !isOwnerLevelRole(m.role));

            return (
              <>
                {leadership.length > 0 && (
                  <div className="mb-8">
                    <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
                      <div className="flex items-center gap-2">
                        <Shield size={14} className="text-purple-500" />
                        <h4 className="text-xs font-bold text-purple-700 dark:text-purple-300 uppercase tracking-wider">Agency Owner</h4>
                        <span className="text-[10px] text-gray-400 dark:text-slate-400">Personal goals & production, tracked separately from team averages</span>
                      </div>
                      {/* Global visibility toggle: does the rest of the team get to see the Owner's
                          isolated "Agency Owner" section on Agency MTD / Weekly Rank? The owner/admin
                          can always see their own section regardless (see isOwnerLevelRole checks in
                          AgencyOverviewTab.tsx / WeeklyRankTab.tsx). Saved immediately
                          (saveOwnerVisibility); teammates pick it up on their next visit to a
                          leaderboard tab. */}
                      <label className="relative inline-flex items-center gap-2.5 cursor-pointer shrink-0 bg-purple-50/60 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/30 rounded-full pl-3 pr-1 py-1">
                        <span className="text-[10px] font-bold text-purple-700 dark:text-purple-300 uppercase tracking-wider">Team Can See My Production</span>
                        <span className="relative inline-flex items-center">
                          <input
                            type="checkbox"
                            className="sr-only peer"
                            checked={agencySettings?.owner_visible_on_leaderboards || false}
                            disabled={savingOwnerVisibility}
                            onChange={e => saveOwnerVisibility(e.target.checked)}
                          />
                          <div className="w-11 h-6 bg-gray-300 dark:bg-slate-600 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white dark:peer-checked:after:border-slate-900 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white dark:after:bg-slate-900 after:border-gray-300 dark:after:border-slate-700 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-purple-500 dark:peer-checked:bg-purple-500"></div>
                        </span>
                      </label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {leadership.map(renderMemberCard)}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 mb-3">
                  <Users size={14} className="text-gray-400 dark:text-slate-400" />
                  <h4 className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Producers / Team</h4>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {producers.map(renderMemberCard)}
                  {producers.length === 0 && <p className="text-sm text-gray-400 dark:text-slate-400 col-span-full py-6 text-center">No active team members yet.</p>}
                </div>
              </>
            );
          })()}

          {/* Archived (soft-deleted) team members - hidden from every active list/leaderboard/
              selector, but reactivatable here since their historical sales data was never touched. */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <button type="button" onClick={() => setShowArchivedTeam(!showArchivedTeam)} className="w-full flex items-center justify-between p-5 text-left hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
              <div className="flex items-center gap-2"><Archive size={16} className="text-gray-400 dark:text-slate-400"/><h3 className="font-bold text-gray-700 dark:text-slate-200 text-sm">Archived Team Members ({(archivedTeam || []).length})</h3></div>
              <span className="text-xs text-gray-400 dark:text-slate-400 font-bold">{showArchivedTeam ? 'Hide' : 'Show'}</span>
            </button>
            {showArchivedTeam && (
              <div className="border-t border-gray-100 dark:border-slate-800 divide-y divide-gray-50 dark:divide-slate-800">
                {(archivedTeam || []).length === 0 ? (
                  <p className="px-5 py-6 text-sm text-gray-400 dark:text-slate-400">No archived team members.</p>
                ) : (archivedTeam || []).map((member: any) => (
                  <div key={member.id} className="flex items-center justify-between px-5 py-4">
                    <div>
                      <p className="font-bold text-gray-800 dark:text-slate-200 text-sm">{member.first_name} {member.last_name}</p>
                      <p className="text-xs text-gray-400 dark:text-slate-400 capitalize mt-0.5">{ROLE_LABELS[member.role] || member.role}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleReactivateTeamMember(member.id)}
                      className="flex items-center gap-1.5 text-xs font-bold text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 bg-blue-50 dark:bg-blue-500/10 hover:bg-blue-100 dark:hover:bg-blue-500/25 px-3 py-1.5 rounded-lg transition-colors"
                    >
                      <ArchiveRestore size={14}/> Reactivate
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* --- MODAL: Invite Team Member --- */}
      {showInviteModal && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 animate-in fade-in duration-150" onClick={() => setShowInviteModal(false)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-md w-full p-6" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-5">
              <h3 className="text-xl font-bold text-gray-900 dark:text-slate-100">Invite Team Member</h3>
              <button type="button" onClick={() => setShowInviteModal(false)} className="p-1.5 text-gray-400 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition-colors"><X size={20} /></button>
            </div>

            <form onSubmit={handleSendInvite} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">First Name</label>
                  <input
                    type="text" value={inviteForm.firstName}
                    onChange={e => setInviteForm({ ...inviteForm, firstName: e.target.value })}
                    className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Last Name</label>
                  <input
                    type="text" value={inviteForm.lastName}
                    onChange={e => setInviteForm({ ...inviteForm, lastName: e.target.value })}
                    className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Email Address</label>
                <input
                  type="email" required value={inviteForm.email}
                  onChange={e => setInviteForm({ ...inviteForm, email: e.target.value })}
                  placeholder="name@example.com"
                  className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Role</label>
                <select
                  value={inviteForm.role}
                  onChange={e => setInviteForm({ ...inviteForm, role: e.target.value as TeamInviteRole })}
                  className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                >
                  <option value="producer">Producer</option>
                  <option value="manager">Manager</option>
                  <option value="admin">Admin</option>
                  <option value="service">Service &amp; Retention</option>
                  <option value="bookkeeper">Bookkeeper</option>
                </select>
              </div>

              {offices && offices.length > 1 && (
                <div>
                  <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1.5">Office Location</label>
                  <select
                    value={inviteForm.officeId}
                    onChange={e => setInviteForm({ ...inviteForm, officeId: e.target.value })}
                    className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                  >
                    <option value="">No preference</option>
                    {offices.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </div>
              )}

              {inviteFormError && (
                <div className="flex items-start gap-2 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300 text-sm font-semibold rounded-xl p-3">
                  <AlertCircle size={16} className="shrink-0 mt-0.5" /> {inviteFormError}
                </div>
              )}

              <button
                type="submit"
                disabled={isSendingInvite}
                className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-5 py-3 rounded-xl font-bold transition-colors"
              >
                {isSendingInvite ? <Loader2 size={18} className="animate-spin" /> : <Mail size={18} />}
                {isSendingInvite ? 'Sending Invite…' : 'Send Invite'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* --- MODAL: Edit Team Member (opened by clicking a tile above) --- */}
      {editingMemberId && (() => {
        const member = team.find((m: any) => m.id === editingMemberId);
        if (!member) return null;
        return (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50 animate-in fade-in duration-150" onClick={() => setEditingMemberId(null)}>
            <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6" onClick={e => e.stopPropagation()}>
              <div className="flex flex-col md:flex-row justify-between md:items-center pb-4 border-b border-gray-100 dark:border-slate-800 mb-6 gap-4">
                 <div>
                   <h3 className="text-xl font-bold text-gray-900 dark:text-slate-100">{member.first_name} {member.last_name}</h3>
                   <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 capitalize">Current Role: {member.role}</p>
                 </div>
                 <div className="flex items-center gap-2">
                   <div className="flex flex-wrap items-center gap-3">
                     <div className="flex items-center bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-lg px-3 py-1.5 gap-2">
                        <span className="text-emerald-700 dark:text-emerald-300 font-bold text-xs">$ PAY PLAN:</span>
                        <select value={member.comp_plan_id || ""} onChange={e => updateTeamMember(member.id, 'comp_plan_id', e.target.value)} className="bg-transparent text-sm font-bold outline-none text-emerald-900 dark:text-emerald-300 w-48">
                          <option value="">No Plan Assigned</option>
                          {compPlans.map((plan: any) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                        </select>
                     </div>
                     <div className="flex items-center bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg px-3 py-1.5 gap-2">
                        <span className="text-gray-500 dark:text-slate-400 font-bold text-xs uppercase">Home Base:</span>
                        <select value={member.office_id || ""} onChange={e => updateTeamMember(member.id, 'office_id', e.target.value)} className="bg-transparent text-sm font-bold outline-none text-gray-800 dark:text-slate-200">
                          {offices.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                     </div>
                     <div className="flex items-center bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg px-3 py-1.5 gap-2">
                        <input type="checkbox" id={`floater-${member.id}`} checked={member.is_floater || false} onChange={e => updateTeamMember(member.id, 'is_floater', e.target.checked)} className="rounded text-blue-600 dark:text-blue-400" />
                        <label htmlFor={`floater-${member.id}`} className="text-gray-600 dark:text-slate-300 font-bold text-xs uppercase cursor-pointer">Floater</label>
                     </div>
                     {member.role !== 'bookkeeper' && (
                       <div className="flex items-center bg-teal-50 dark:bg-teal-500/10 border border-teal-200 dark:border-teal-500/30 rounded-lg px-3 py-1.5 gap-2">
                          <input
                            type="checkbox"
                            id={`registered-rep-${member.id}`}
                            checked={!!member.is_registered_rep}
                            disabled={!canEditRegisteredRep || registeredRepSavingId === member.id}
                            onChange={e => toggleRegisteredRep(member, e.target.checked)}
                            className="rounded text-teal-600 dark:text-teal-400 disabled:opacity-50"
                          />
                          <label htmlFor={`registered-rep-${member.id}`} className={`text-teal-800 dark:text-teal-200 font-bold text-xs uppercase ${canEditRegisteredRep ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}>Registered Rep (IPS Access)</label>
                          {registeredRepSavingId === member.id && <Loader2 size={12} className="animate-spin text-teal-600" />}
                          <InfoTooltip text={canEditRegisteredRep ? "Securities-licensed rep: can see and log IPS Production (investment New Money). Saves immediately. Owners and admins always have access." : "Only an owner or admin can change Registered Rep status."} />
                       </div>
                     )}
                     {member.role !== 'bookkeeper' && member.is_registered_rep && ipsLicensing.advisory65 && (
                       <div className="flex items-center bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/30 rounded-lg px-3 py-1.5 gap-2">
                          <input
                            type="checkbox"
                            id={`iar-${member.id}`}
                            checked={!!member.is_iar_authorized}
                            disabled={!canEditRegisteredRep || iarSavingId === member.id}
                            onChange={e => toggleIarAuthorized(member, e.target.checked)}
                            className="rounded text-indigo-600 dark:text-indigo-400 disabled:opacity-50"
                          />
                          <label htmlFor={`iar-${member.id}`} className={`text-indigo-800 dark:text-indigo-200 font-bold text-xs uppercase ${canEditRegisteredRep ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}>IAR Authorized</label>
                          {iarSavingId === member.id && <Loader2 size={12} className="animate-spin text-indigo-600 dark:text-indigo-300" />}
                          <InfoTooltip text={canEditRegisteredRep ? "Investment Adviser Representative: can be credited advisory accounts and earn the Advisory AUM and Ongoing 12b-1 Trails payout buckets. Saves immediately." : "Only an owner or admin can change IAR authorization."} />
                       </div>
                     )}
                     <div className="flex items-center bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg px-3 py-1.5 gap-2">
                        <span className="text-gray-500 dark:text-slate-400 font-bold text-xs uppercase">System Role:</span>
                        <select value={member.role} onChange={e => handleUpdateRole(member.id, e.target.value)} className="bg-transparent text-sm font-bold outline-none text-gray-800 dark:text-slate-200">
                          {(roles || DEFAULT_ROLES).map((r: any) => (
                            <option key={r.id} value={r.id}>{r.name}</option>
                          ))}
                        </select>
                     </div>
                   </div>
                   <button onClick={() => setEditingMemberId(null)} className="p-2 text-gray-400 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition-colors shrink-0"><X size={20}/></button>
                 </div>
              </div>

              <div className="flex items-center justify-between p-4 bg-indigo-50/50 dark:bg-indigo-500/10 border border-indigo-100 dark:border-indigo-500/30 rounded-xl mt-4 mb-6">
                <div>
                  <h4 className="text-sm font-bold text-indigo-900 dark:text-indigo-300">Vacation / OOO Mode</h4>
                  <p className="text-[10px] text-indigo-600 dark:text-indigo-400 uppercase tracking-wide mt-0.5">Freezes all streaks & daily targets</p>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input 
                    type="checkbox" 
                    className="sr-only peer"
                    checked={member.on_vacation || false} 
                    onChange={(e) => updateTeamMember(member.id, 'on_vacation', e.target.checked)}
                  />
                  <div className="w-11 h-6 bg-gray-300 dark:bg-slate-600 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white dark:peer-checked:after:border-slate-900 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white dark:after:bg-slate-900 after:border-gray-300 dark:after:border-slate-700 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-500 dark:peer-checked:bg-indigo-500"></div>
                </label>
              </div>

              {member.role !== 'service' && (
                <GoalModeHeader isManual={!!member.is_manual_goals} onChange={(manual) => updateTeamMember(member.id, 'is_manual_goals', manual)} />
              )}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-8">
                {member.role === 'service' ? (
                <>
                <div className="space-y-4">
                  <h4 className="text-[10px] font-bold text-blue-400 uppercase tracking-wider mb-2">Daily Goals</h4>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Touches</label><input type="number" value={member.daily_target_touchpoints ?? 0} onChange={e => updateDailyTargetWithCascade(member.id, 'daily_target_touchpoints', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">{member.role === 'service' ? 'Complex Res.' : 'Quotes'}</label><input type="number" value={member.daily_target_quotes ?? 0} onChange={e => updateDailyTargetWithCascade(member.id, 'daily_target_quotes', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">{member.role === 'service' ? 'Cross-Sells' : 'Apps'}</label><input type="number" value={member.daily_target_bound ?? 0} onChange={e => updateDailyTargetWithCascade(member.id, 'daily_target_bound', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <p className="text-[10px] text-gray-400 dark:text-slate-400 leading-snug pt-1">Weekly (×5) and, for Apps, Monthly (×20) auto-fill from these as you type — still freely editable for a custom stretch goal.</p>
                </div>
                
                <div className="space-y-4">
                  <h4 className="text-[10px] font-bold text-blue-400 uppercase tracking-wider mb-2">Weekly Goals</h4>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Touches</label><input type="number" value={member.weekly_target_touchpoints ?? 0} onChange={e => updateTeamMember(member.id, 'weekly_target_touchpoints', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">{member.role === 'service' ? 'Complex Res.' : 'Quotes'}</label><input type="number" value={member.weekly_target_quotes ?? 0} onChange={e => updateTeamMember(member.id, 'weekly_target_quotes', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">{member.role === 'service' ? 'Cross-Sells' : 'Apps'}</label><input type="number" value={member.weekly_target_bound ?? 0} onChange={e => updateTeamMember(member.id, 'weekly_target_bound', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                </div>

                <div className="space-y-4">
                  <h4 className="text-[10px] font-bold text-purple-400 uppercase tracking-wider mb-2">Monthly Goals & Pay</h4>
                  <div><label className="block text-[10px] font-bold text-gray-600 uppercase mb-1 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">Total Apps</label><input type="number" value={member.monthly_target_bound ?? 0} onChange={e => updateTeamMember(member.id, 'monthly_target_bound', Number(e.target.value))} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-gray-600 dark:text-slate-300 uppercase mb-1">Total Prem ($)</label><FormattedNumberInput value={member.monthly_target_premium ?? 0} onChange={v => updateTeamMember(member.id, 'monthly_target_premium', v === '' ? 0 : v)} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-700 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-emerald-600 uppercase mb-1">Base Salary ($)</label><FormattedNumberInput value={member.monthly_base_salary ?? 0} onChange={v => updateTeamMember(member.id, 'monthly_base_salary', v === '' ? 0 : v)} className="w-full p-2.5 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-lg text-sm font-bold focus:ring-2 focus:ring-emerald-500 dark:text-slate-100" /></div>
                </div>

                </>
                ) : (
                <ProducerGoalColumns
                  member={member}
                  derived={derivedGoalsById[member.id]}
                  productionDays={productionDays}
                  onChange={(field, value) => updateTeamMember(member.id, field, value)}
                  monthlyExtras={
                    <>
                      <div><label className="block text-[10px] font-bold text-gray-600 dark:text-slate-300 uppercase mb-1">Total Prem ($)</label><FormattedNumberInput value={member.monthly_target_premium ?? 0} onChange={v => updateTeamMember(member.id, 'monthly_target_premium', v === '' ? 0 : v)} className="w-full p-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-700 rounded-lg text-sm font-bold dark:text-slate-100" /></div>
                      <div><label className="block text-[10px] font-bold text-emerald-600 uppercase mb-1">Base Salary ($)</label><FormattedNumberInput value={member.monthly_base_salary ?? 0} onChange={v => updateTeamMember(member.id, 'monthly_base_salary', v === '' ? 0 : v)} className="w-full p-2.5 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-lg text-sm font-bold focus:ring-2 focus:ring-emerald-500 dark:text-slate-100" /></div>
                    </>
                  }
                />
                )}

                <div className="space-y-4">
                  {/* Life goals are captured as ANNUAL targets only — monthly_target_life_apps/
                      monthly_target_life_premium used to live here but were write-only (saved to
                      profiles, never read by any pacing calculation anywhere in the app). Every
                      real Life consumer (MyPerformanceTab, LifeTab, dashboard YTD/leaderboards)
                      already reads annual_target_life_apps/annual_target_life_premium directly,
                      and derives a monthly pace from it (annual / 12) wherever a monthly figure is
                      actually needed — see MyPerformanceTab's monthlyAppTarget calc. */}
                  <h4 className="text-[10px] font-bold text-red-500 uppercase tracking-wider mb-2">Life / Annual</h4>
                  <div><label className="block text-[10px] font-bold text-red-600 dark:text-red-400 uppercase mb-1">Yr Life Apps</label><input type="number" value={member.annual_target_life_apps ?? 0} onChange={e => updateTeamMember(member.id, 'annual_target_life_apps', Number(e.target.value))} className="w-full p-2.5 bg-red-50/50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-lg text-sm font-bold focus:ring-2 focus:ring-red-400 dark:text-slate-100" /></div>
                  <div><label className="block text-[10px] font-bold text-red-600 dark:text-red-400 uppercase mb-1">Yr Life Prem ($)</label><FormattedNumberInput value={member.annual_target_life_premium ?? 0} onChange={v => updateTeamMember(member.id, 'annual_target_life_premium', v === '' ? 0 : v)} className="w-full p-2.5 bg-red-50/50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-lg text-sm font-bold focus:ring-2 focus:ring-red-400 dark:text-slate-100" /></div>
                  <p className="text-[10px] text-gray-400 dark:text-slate-400 leading-snug pt-1">Monthly pacing is calculated automatically as Annual ÷ 12 wherever needed — no separate monthly input required.</p>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-gray-100 dark:border-slate-800 flex justify-between items-center">
                <button
                  type="button"
                  onClick={() => setMemberPendingArchive(member)}
                  className="flex items-center gap-2 text-sm font-bold text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/25 px-4 py-2.5 rounded-lg transition-colors"
                >
                  <Archive size={16}/> Archive Team Member
                </button>
                <button type="button" onClick={() => setEditingMemberId(null)} className="text-sm font-bold text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-700 px-5 py-2.5 rounded-lg transition-colors">Done</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* --- MODAL: Confirm Archive --- */}
      {memberPendingArchive && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-[60] animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-md w-full p-6">
            <div className="flex items-center gap-3 mb-3">
              <div className="p-2.5 bg-red-100 dark:bg-red-500/15 text-red-600 dark:text-red-400 rounded-xl"><AlertCircle size={22}/></div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">Remove Team Member?</h3>
            </div>
            <p className="text-sm text-gray-600 dark:text-slate-300 mb-6">
              Are you sure you want to remove <span className="font-bold text-gray-900 dark:text-slate-100">{memberPendingArchive.first_name} {memberPendingArchive.last_name}</span> from the active roster? They'll disappear from producer selectors, leaderboards, and Scoreboard views, but all of their historical sales data is preserved for agency-wide YTD reporting. You can reactivate them anytime from the Archived Team Members list.
            </p>
            <div className="flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setMemberPendingArchive(null)}
                className="text-sm font-bold text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 dark:hover:bg-slate-700 px-5 py-2.5 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  handleArchiveTeamMember(memberPendingArchive.id);
                  setMemberPendingArchive(null);
                  setEditingMemberId(null);
                }}
                className="text-sm font-bold text-white bg-red-600 hover:bg-red-700 px-5 py-2.5 rounded-lg transition-colors"
              >
                Yes, Archive
              </button>
            </div>
          </div>
        </div>
      )}

      {/* --- SECTION: COMPENSATION PLANS --- */}
      {activeSettingsSection === 'compplans' && canEditCompPlans && (
        <div className="space-y-6">
          {!editingPlan ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex justify-between items-center">
                 <div className="flex items-center gap-3">
                   <div className="p-2 bg-amber-100 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 rounded-lg"><DollarSign size={20}/></div>
                   <div><h3 className="font-bold text-gray-900 dark:text-slate-100">Compensation Plans</h3><p className="text-xs text-gray-500 dark:text-slate-400">Tiered rules that automatically calculate commission</p></div>
                 </div>
                 <button onClick={() => setEditingPlan({ name: "New Plan", rules: { base_rates: { auto_nb: 0, auto_rate_type: 'percent', fire_nb: 0, fire_rate_type: 'percent', commercial_nb: 0, commercial_rate_type: 'percent', term_life_nb: 0, term_life_rate_type: 'percent', whole_life_nb: 0, whole_life_rate_type: 'percent', health_nb: 0, health_base_rate_type: 'percent', health_medicare_rate: 0, health_medicare_rate_type: 'percent' }, thresholds: { required_apps_to_unlock: 0, required_premium_to_unlock: 0, required_life_health_apps_to_unlock: 0 }, accelerators: [], custom_bonuses: [] } })} className="bg-blue-600 text-white px-4 py-2 rounded-lg font-bold hover:bg-blue-700 flex items-center gap-2 text-sm"><Plus size={16}/> Create Plan</button>
              </div>
              <div className="p-6 space-y-3">
                {compPlans.length === 0 && <p className="text-sm text-gray-400 dark:text-slate-400">No comp plans created. Click 'Create Plan' to begin.</p>}
                {compPlans.map((plan: any) => (
                  <div key={plan.id} className="flex items-center justify-between p-4 border border-gray-200 dark:border-slate-800 rounded-xl hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors">
                    <div>
                      <h4 className="font-bold text-gray-900 dark:text-slate-100 text-lg">{plan.name}</h4>
                      <p className="text-xs text-gray-500 dark:text-slate-400">{plan.rules?.accelerators?.length || 0} active accelerators • {plan.rules?.custom_bonuses?.length || 0} flat bonuses</p>
                    </div>
                    <div className="flex gap-3">
                      <button onClick={() => setEditingPlan(plan)} className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 font-bold text-sm bg-blue-50 dark:bg-blue-500/10 px-3 py-1.5 rounded-lg">Edit Rules</button>
                      <button onClick={() => handleDeleteCompPlan(plan.id)} className="text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2 bg-red-50 dark:bg-red-500/10 rounded-lg"><Trash2 size={16}/></button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-xl overflow-hidden animate-in slide-in-from-bottom-4">
              <div className="p-6 bg-slate-900 text-white flex justify-between items-center">
                <div>
                  <h3 className="font-black text-xl">Plan Editor</h3>
                  <input type="text" value={editingPlan.name} onChange={e => setEditingPlan({...editingPlan, name: e.target.value})} className="bg-transparent border-b border-slate-700 text-white font-bold outline-none mt-1 focus:border-blue-400 w-64 px-1 pb-1" />
                </div>
                <div className="flex gap-3">
                  <button onClick={() => setEditingPlan(null)} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg font-bold text-sm">Cancel</button>
                  <button onClick={() => { handleSaveCompPlan(editingPlan); setEditingPlan(null); }} className="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg font-bold text-sm">Save Plan</button>
                </div>
              </div>
              
              <div className="p-6 bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-800">
                <h4 className="font-bold text-gray-900 dark:text-slate-100 mb-4 uppercase text-xs tracking-wider flex items-center gap-1.5">
                  1. Base Commission Rates
                  <InfoTooltip text="The starting commission this plan pays per line before any accelerator bumps below are applied. Every line (Auto, Fire, Commercial, Term Life, Whole Life, Health Base, and Health Medicare Supp) can independently be paid as a % of premium or switched to a flat $ amount per policy." />
                </h4>
                {/* Grid cells stretch to the row's height (grid default align-items: stretch), and each cell
                    is a flex column with justify-end, so label -> (optional % / $ dropdown) -> input is
                    pinned to the cell's bottom edge. A label that wraps to two lines just grows upward;
                    every input in a row stays on one baseline.
                    Lines are split into two stacked grids: Property & Casualty (3 cols) on top, Financial
                    Services (Term, Whole, Health Base, Health Medicare; 4 cols on lg) below. */}
                <div>
                  {(() => {
                    type RateCell = { key: string; label: string; rateTypeKey?: string };
                    const renderCell = ({ key, label, rateTypeKey }: RateCell) => {
                      const rateType = rateTypeKey ? (editingPlan.rules?.base_rates?.[rateTypeKey] === 'flat' ? 'flat' : 'percent') : 'percent';
                      const isFlat = rateType === 'flat';
                      const fallbackVal = (key === 'term_life_nb' || key === 'whole_life_nb')
                        ? (editingPlan.rules?.base_rates?.life_nb || 0)
                        : (key === 'health_medicare_rate' ? (editingPlan.rules?.base_rates?.health_nb || 0) : 0);
                      return (
                      <div key={key} className="min-w-0 w-full h-full flex flex-col justify-end">
                        <label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase mb-1 leading-tight">{label}</label>
                        {rateTypeKey && (
                          <select
                            value={rateType}
                            onChange={e => updateRule('base_rates', rateTypeKey, e.target.value)}
                            className="w-full mb-1.5 text-[10px] font-bold text-gray-500 bg-gray-50 border border-gray-200 rounded px-1.5 py-1 outline-none focus:ring-1 focus:ring-blue-500 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                          >
                            <option value="percent">% of Premium</option>
                            <option value="flat">Flat $ / App</option>
                          </select>
                        )}
                        <div className="relative">
                          {isFlat && <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-sm font-bold text-gray-400 dark:text-slate-400">$</span>}
                          <input
                            type="number"
                            value={editingPlan.rules?.base_rates?.[key] ?? fallbackVal}
                            onChange={e => updateRule('base_rates', key, Number(e.target.value))}
                            className={`w-full min-w-0 p-2.5 bg-white dark:bg-slate-950 border border-gray-300 dark:border-slate-700 rounded-lg text-sm font-bold text-gray-900 dark:text-slate-200 ${isFlat ? 'pl-6 pr-2.5' : 'pr-6'}`}
                          />
                          {!isFlat && <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-sm font-bold text-gray-400 dark:text-slate-400">%</span>}
                        </div>
                      </div>
                      );
                    };

                    return (
                      <div className="space-y-4">
                        {/* Property & Casualty (top row) */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                          {renderCell({ key: 'auto_nb', label: 'Auto', rateTypeKey: 'auto_rate_type' })}
                          {renderCell({ key: 'fire_nb', label: 'Fire', rateTypeKey: 'fire_rate_type' })}
                          {renderCell({ key: 'commercial_nb', label: 'Commercial', rateTypeKey: 'commercial_rate_type' })}
                        </div>
                        {/* Financial Services (bottom row) */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                          {renderCell({ key: 'term_life_nb', label: 'Term Life', rateTypeKey: 'term_life_rate_type' })}
                          {renderCell({ key: 'whole_life_nb', label: 'Whole Life', rateTypeKey: 'whole_life_rate_type' })}
                          {renderCell({ key: 'health_nb', label: 'Health (Base)', rateTypeKey: 'health_base_rate_type' })}
                          {renderCell({ key: 'health_medicare_rate', label: 'Health (Medicare Supp)', rateTypeKey: 'health_medicare_rate_type' })}
                        </div>
                      </div>
                    );
                  })()}
                </div>
                {editingPlan.rules?.base_rates?.life_nb !== undefined && editingPlan.rules?.base_rates?.term_life_nb === undefined && editingPlan.rules?.base_rates?.whole_life_nb === undefined && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold mt-3">This plan still uses its legacy blended Life rate ({editingPlan.rules.base_rates.life_nb}%) on both Term and Whole Life until you adjust either field above.</p>
                )}
                {editingPlan.rules?.base_rates?.health_nb !== undefined && editingPlan.rules?.base_rates?.health_medicare_rate === undefined && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold mt-3">This plan still uses its legacy Health rate ({editingPlan.rules.base_rates.health_nb}%) on both Health (Base) and Health (Medicare Supp) until you set a Medicare rate above.</p>
                )}
                {(editingPlan.rules?.base_rates?.auto_rate_type === 'flat' || editingPlan.rules?.base_rates?.fire_rate_type === 'flat' || editingPlan.rules?.base_rates?.commercial_rate_type === 'flat' || editingPlan.rules?.base_rates?.term_life_rate_type === 'flat' || editingPlan.rules?.base_rates?.whole_life_rate_type === 'flat' || editingPlan.rules?.base_rates?.health_base_rate_type === 'flat' || editingPlan.rules?.base_rates?.health_medicare_rate_type === 'flat') && (
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 font-semibold mt-3">Flat $ lines pay strictly per bound/issued policy count on that line - premium amount is ignored for that line&apos;s payout.</p>
                )}
              </div>

              <div className="p-6 bg-white dark:bg-slate-900 border-b border-gray-200 dark:border-slate-800">
                <h4 className="font-bold text-gray-900 dark:text-slate-100 mb-4 uppercase text-xs tracking-wider flex items-center gap-1.5">
                  2. Unlocking Thresholds
                  <InfoTooltip text="Minimums a producer must hit in a month before this plan pays ANY commission at all. Leave at 0 to unlock immediately - these are hard gates, not accelerator tiers." />
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 max-w-2xl">
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase mb-1">Required Premium ($)</label>
                    <FormattedNumberInput value={editingPlan.rules?.thresholds?.required_premium_to_unlock || 0} onChange={v => updateRule('thresholds', 'required_premium_to_unlock', v === '' ? 0 : v)} className="w-full p-2.5 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold dark:text-slate-100" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase mb-1">Required Apps (Total)</label>
                    <input type="number" value={editingPlan.rules?.thresholds?.required_apps_to_unlock || 0} onChange={e => updateRule('thresholds', 'required_apps_to_unlock', Number(e.target.value))} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                  </div>
                  <div>
                    <label className="flex items-center gap-1 text-[10px] font-bold text-emerald-500 uppercase mb-1">
                      Required Life/Health Apps
                      <InfoTooltip text="Short for L/H - just Life and Health apps counted together, separate from the 'Required Apps (Total)' count to the left." />
                    </label>
                    <input type="number" value={editingPlan.rules?.thresholds?.required_life_health_apps_to_unlock || 0} onChange={e => updateRule('thresholds', 'required_life_health_apps_to_unlock', Number(e.target.value))} className="w-full p-2.5 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                  </div>
                </div>
              </div>

              <div className="p-6 bg-blue-50 dark:bg-blue-500/10 border-b border-gray-200 dark:border-slate-800">
                <div className="flex justify-between items-center mb-1">
                  <h4 className="font-bold text-gray-900 dark:text-slate-100 uppercase text-xs tracking-wider flex items-center gap-1.5">
                    3. Variable Accelerators
                    <InfoTooltip text="If/then bonus rules layered on top of the Base Commission Rates above - e.g. 'if Total Premium >= $50,000, bump Auto Base by 2%'. Multiple tiers can be met at once and all of them stack." />
                  </h4>
                  <button onClick={addAccelerator} className="text-xs font-bold text-blue-600 dark:text-blue-400 bg-blue-100 dark:bg-blue-500/15 hover:bg-blue-200 dark:hover:bg-blue-500/35 px-3 py-1.5 rounded-md flex items-center gap-1"><Plus size={14}/> Add Tier</button>
                </div>
                <p className="text-[11px] text-gray-500 dark:text-slate-400 mb-4 max-w-2xl">Tiers stack: every tier whose threshold is met contributes its bump/bonus, and they all add together (never just the largest one alone). Rates always apply to the producer's full eligible premium for the month, retroactively - never just the amount above a threshold.</p>
                <div className="space-y-3">
                  {(editingPlan.rules?.accelerators || []).length === 0 && <p className="text-sm text-gray-500 dark:text-slate-400">No accelerators added.</p>}
                  {(editingPlan.rules?.accelerators || []).map((acc: any, idx: number) => (
                    <div key={idx} className="flex flex-wrap gap-2 items-center bg-white dark:bg-slate-900 p-3 rounded-xl border border-blue-100 dark:border-blue-500/30 shadow-sm">
                      <span className="text-xs font-bold text-gray-400 dark:text-slate-400">If</span>
                      <select value={acc.metric} onChange={e => updateAccelerator(idx, 'metric', e.target.value)} className="p-2 border border-gray-200 dark:border-slate-800 rounded-md text-xs font-bold text-gray-700 dark:text-slate-200 outline-none">
                        <option value="life_health_apps">Financial Services Apps (Life + Health)</option>
                        <option value="life_premium">Financial Services Premium (Life + Health)</option>
                        <option value="pnc_premium">Property &amp; Casualty (P&amp;C) Premium</option>
                        <option value="total_premium">Total Premium</option>
                        <option value="total_apps">Total Apps</option>
                      </select>
                      <span className="text-xs font-bold text-gray-400 dark:text-slate-400">≥</span>
                      <FormattedNumberInput
                        prefix={['life_premium', 'pnc_premium', 'total_premium'].includes(acc.metric) ? '$' : ''}
                        value={acc.threshold}
                        onChange={v => updateAccelerator(idx, 'threshold', v === '' ? 0 : v)}
                        className="w-24 p-2 border border-gray-200 dark:border-slate-800 rounded-md text-xs font-bold dark:text-slate-100"
                      />
                      <span className="text-xs font-bold text-gray-400 dark:text-slate-400">then</span>
                      
                      <select value={acc.reward_type || 'rate_bump'} onChange={e => updateAccelerator(idx, 'reward_type', e.target.value)} className="p-2 border border-gray-200 dark:border-slate-800 rounded-md text-xs font-bold text-emerald-700 dark:text-emerald-300 outline-none">
                        <option value="rate_bump">bump base rate</option>
                        <option value="flat_bonus">pay flat bonus</option>
                      </select>

                      {acc.reward_type === 'flat_bonus' ? (
                        <>
                          <span className="text-xs font-bold text-gray-400 dark:text-slate-400">of</span>
                          <FormattedNumberInput
                            value={acc.bonus_amount || 0}
                            onChange={v => updateAccelerator(idx, 'bonus_amount', v === '' ? 0 : v)}
                            className="w-24 p-2 border border-gray-200 dark:border-slate-800 rounded-md text-xs font-bold text-emerald-700 dark:text-emerald-300"
                          />
                        </>
                      ) : (
                        <>
                          <select value={acc.target_line} onChange={e => updateAccelerator(idx, 'target_line', e.target.value)} className="p-2 border border-gray-200 dark:border-slate-800 rounded-md text-xs font-bold text-emerald-700 dark:text-emerald-300 outline-none">
                            <option value="pnc_base">Property &amp; Casualty (P&amp;C) Base</option>
                            <option value="auto_base">Auto Base</option>
                            <option value="fire_base">Fire Base</option>
                            <option value="life_base">Life Base (Term + Whole)</option>
                            <option value="term_life_base">Term Life Base</option>
                            <option value="whole_life_base">Whole Life Base</option>
                            <option value="health_base">Health Base (Base + Medicare)</option>
                            <option value="health_medicare_base">Health (Medicare Supp) Base</option>
                          </select>
                          <span className="text-xs font-bold text-gray-400 dark:text-slate-400">by</span>
                          <div className="relative">
                            <input type="number" value={acc.bump_percent} onChange={e => updateAccelerator(idx, 'bump_percent', Number(e.target.value))} className="w-20 pl-2 pr-6 p-2 border border-gray-200 dark:border-slate-800 rounded-md text-xs font-bold text-emerald-700 dark:text-emerald-300" />
                            <span className="absolute right-2 top-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">%</span>
                          </div>
                        </>
                      )}
                      
                      <button onClick={() => removeAccelerator(idx)} className="ml-auto text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2"><X size={16}/></button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-6 bg-white dark:bg-slate-900">
                <div className="flex justify-between items-center mb-4">
                  <h4 className="font-bold text-gray-900 dark:text-slate-100 uppercase text-xs tracking-wider flex items-center gap-1.5">
                    4. Custom Flat Bonuses ($)
                    <InfoTooltip text="One-time flat dollar bonuses tracked manually per producer (e.g. a Google Review bonus) - these are named rules an owner/manager can claim against a specific policy, not automatic like the accelerators above." />
                  </h4>
                  <button onClick={addCustomBonus} className="text-xs font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/10 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 px-3 py-1.5 rounded-md flex items-center gap-1"><Plus size={14}/> Add Bonus Rule</button>
                </div>
                <div className="space-y-3">
                  {(editingPlan.rules?.custom_bonuses || []).length === 0 && <p className="text-sm text-gray-500 dark:text-slate-400">No flat bonuses added.</p>}
                  {(editingPlan.rules?.custom_bonuses || []).map((bonus: any, idx: number) => (
                    <div key={idx} className="flex gap-3 items-center bg-gray-50 dark:bg-slate-800 p-3 rounded-xl border border-gray-200 dark:border-slate-800">
                      <div className="flex-1">
                        <input type="text" placeholder="Rule Name (e.g. Google Review)" value={bonus.name} onChange={e => updateCustomBonus(idx, 'name', e.target.value)} className="w-full p-2 border border-gray-300 dark:border-slate-600 rounded-md text-sm font-bold text-gray-900 dark:text-slate-100" />
                      </div>
                      <div className="w-32">
                        <FormattedNumberInput placeholder="$0" value={bonus.amount} onChange={v => updateCustomBonus(idx, 'amount', v === '' ? 0 : v)} className="w-full p-2 border border-gray-300 dark:border-slate-700 rounded-md text-sm font-black text-emerald-700 dark:text-emerald-300" />
                      </div>
                      <button onClick={() => removeCustomBonus(idx)} className="text-red-400 hover:text-red-600 dark:hover:text-red-400 p-2"><X size={16}/></button>
                    </div>
                  ))}
                </div>
              </div>

            </div>
          )}
        </div>
      )}

      {/* --- SECTION: LIFE/HEALTH COMMISSION RATE ENGINE --- */}
      {activeSettingsSection === 'commission_rates' && (
        <div className="space-y-6 animate-in fade-in duration-200 max-w-5xl">
          <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-xl p-4 flex items-start gap-3">
            <AlertCircle size={18} className="text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
            <p className="text-sm text-blue-900 dark:text-blue-300">
              These rates apply <strong>only</strong> to Life &amp; Health revenue projections and are completely
              independent of the Additional Earned Comp (AEC) rate above — AEC applies exclusively to Auto, Fire, and Commercial.
              <strong> New Business</strong> uses the Year 1 / First Year column; <strong>Renewals &amp; existing book</strong>
              use the Servicing / Year 2+ column.
            </p>
          </div>

          {/* LIFE */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-indigo-100 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-200 rounded-lg"><Shield size={20} /></div>
                <div>
                  <h3 className="font-bold text-gray-900 dark:text-slate-100">Life Insurance</h3>
                  <p className="text-xs text-gray-500 dark:text-slate-400">Carrier compensation table by product type</p>
                </div>
              </div>
            </div>
            <div className="p-6 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">
                    <th className="pb-3 pr-4">Product Type</th>
                    <th className="pb-3 pr-4">Year 1 (New Business) %</th>
                    <th className="pb-3 pr-4">Year 2&ndash;5 (Servicing) %</th>
                    <th className="pb-3 pr-4">Year 6+ (Servicing) %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                  {(Object.keys(LIFE_SUBTYPE_LABELS) as LifeSubType[]).map((subType) => {
                    const band = commissionRatesDraft.life[subType];
                    return (
                      <tr key={subType}>
                        <td className="py-3 pr-4 font-bold text-gray-900 dark:text-slate-100 whitespace-nowrap">{LIFE_SUBTYPE_LABELS[subType]}</td>
                        <td className="py-3 pr-4">
                          <input
                            type="number"
                            step="0.1"
                            value={Math.round(band.year1 * 1000) / 10}
                            onChange={(e) => updateLifeRate(subType, 'year1', Number(e.target.value))}
                            className="w-24 p-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                          />
                        </td>
                        <td className="py-3 pr-4">
                          <input
                            type="number"
                            step="0.1"
                            value={Math.round(band.year2_to_5 * 1000) / 10}
                            onChange={(e) => updateLifeRate(subType, 'year2_to_5', Number(e.target.value))}
                            className="w-24 p-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                          />
                        </td>
                        <td className="py-3 pr-4">
                          <input
                            type="number"
                            step="0.1"
                            value={Math.round(band.year6_plus * 1000) / 10}
                            onChange={(e) => updateLifeRate(subType, 'year6_plus', Number(e.target.value))}
                            className="w-24 p-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-4 leading-relaxed">
                <strong>Note:</strong> Traditional Ordinary rates are an average across the carrier&apos;s mid-tier age
                brackets for projection simplicity. Aggregate Life premium (which isn&apos;t yet broken out by product
                type per policy) is projected using the <strong>Term</strong> rate as the blended default.
              </p>
            </div>
          </div>

          {/* HEALTH */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-emerald-100 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 rounded-lg"><HeartPulse size={20} /></div>
                <div>
                  <h3 className="font-bold text-gray-900 dark:text-slate-100">Health Insurance</h3>
                  <p className="text-xs text-gray-500 dark:text-slate-400">Carrier compensation table by product type</p>
                </div>
              </div>
            </div>
            <div className="p-6 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">
                    <th className="pb-3 pr-4">Product Type</th>
                    <th className="pb-3 pr-4">First Year (New Business) %</th>
                    <th className="pb-3 pr-4">Servicing (Renewal) %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                  {(Object.keys(HEALTH_SUBTYPE_LABELS) as HealthSubType[]).map((subType) => {
                    const band = commissionRatesDraft.health[subType];
                    return (
                      <tr key={subType}>
                        <td className="py-3 pr-4 font-bold text-gray-900 dark:text-slate-100 whitespace-nowrap">{HEALTH_SUBTYPE_LABELS[subType]}</td>
                        <td className="py-3 pr-4">
                          <input
                            type="number"
                            step="0.1"
                            value={Math.round(band.first_year * 1000) / 10}
                            onChange={(e) => updateHealthRate(subType, 'first_year', Number(e.target.value))}
                            className="w-24 p-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                          />
                        </td>
                        <td className="py-3 pr-4">
                          <input
                            type="number"
                            step="0.1"
                            value={Math.round(band.servicing * 1000) / 10}
                            onChange={(e) => updateHealthRate(subType, 'servicing', Number(e.target.value))}
                            className="w-24 p-2 bg-gray-50 border border-gray-200 rounded-lg text-sm font-bold text-gray-900 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="text-[10px] text-gray-400 dark:text-slate-400 mt-4 leading-relaxed">
                <strong>Note:</strong> Aggregate Health premium is projected using the <strong>Medicare Supplement</strong>{' '}
                rate as the blended default until per-policy product-type data exists.
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              onClick={saveCommissionRates}
              disabled={isSavingCommissionRates}
              className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-8 py-3 rounded-xl font-bold transition-colors flex items-center gap-2 shadow-sm"
            >
              <Save size={18} /> {isSavingCommissionRates ? 'Saving...' : 'Save Commission Rates'}
            </button>
          </div>
        </div>
      )}

      {/* --- SECTION: CONVERSION METRICS (Executive Cockpit's "Activity Pacing Engine") --- */}
      {activeSettingsSection === 'conversion_metrics' && (
        <div className="space-y-6 animate-in fade-in duration-200 max-w-5xl">
          <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-xl p-4 flex items-start gap-3">
            <AlertCircle size={18} className="text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
            <p className="text-sm text-blue-900 dark:text-blue-300">
              These close rates (quotes → bound apps) power the Executive Cockpit&apos;s &quot;Activity Pacing
              Engine&quot; — it reverse-engineers required apps into a daily quoting target, globally and per
              producer. The YTD and 30-Day figures below are calculated live from logged activity; the Agency
              Target is the assumption the Cockpit falls back on for anyone without enough history yet.
            </p>
          </div>

          {/* AGENCY-WIDE COMPUTED CLOSE RATE */}
          <div className="bg-gradient-to-br from-indigo-600 to-purple-700 rounded-2xl shadow-lg p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
            <div>
              <p className="text-[10px] font-bold text-indigo-200 uppercase tracking-wider mb-1 flex items-center gap-1">
                Agency Close Rate (YTD)
                <InfoTooltip text="Whole-team quotes-to-bound-apps ratio, year to date. Bound apps ÷ quotes across every producer, calculated live from logged activity - not a manual input." />
              </p>
              <p className="text-5xl font-black text-white">{conversionMetricsData?.agencyYtdCloseRate?.toFixed(1) ?? '0.0'}%</p>
              <p className="text-xs text-indigo-200 mt-1 font-semibold">{conversionMetricsData?.agencyYtdBound ?? 0} bound / {conversionMetricsData?.agencyYtdQuotes ?? 0} quotes this year</p>
            </div>
            <div className="bg-white/10 rounded-xl p-4 min-w-[200px]">
              <label className="flex items-center gap-1 text-[10px] font-bold text-indigo-200 uppercase tracking-wider mb-2">
                Agency Target (%)
                <InfoTooltip text="The pacing assumption the Cockpit uses for any producer without enough quote history yet to compute a live rate. Set this to whatever close rate your agency plans around." />
              </label>
              <input
                type="number"
                step="0.1"
                value={globalCloseRateInput}
                onChange={(e) => setGlobalCloseRateInput(e.target.value)}
                onBlur={() => {
                  // A 0% (or blank) close rate would divide-by-zero the Cockpit's
                  // Activity Pacing Engine, so it can never be committed — revert
                  // to the last known-good value the moment the field loses focus.
                  const parsed = Number(globalCloseRateInput);
                  if (globalCloseRateInput === '' || !Number.isFinite(parsed) || parsed <= 0) {
                    setGlobalCloseRateInput(String(globalCloseRateDraft));
                    showToast('Close rate must be greater than 0% — reverted to the last saved value.', 'error');
                    return;
                  }
                  setGlobalCloseRateDraft(parsed);
                }}
                className="w-full p-3 bg-white/90 dark:bg-slate-700/90 border border-white/20 rounded-lg text-lg font-bold text-gray-900 dark:text-slate-100 outline-none"
              />
            </div>
          </div>

          {/* PER-PRODUCER: YTD / 30-DAY / TARGET SIDE BY SIDE */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
              <div className="p-2 bg-emerald-100 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 rounded-lg"><Users size={20} /></div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-slate-100">Team Member Close Rates</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">Personal YTD average vs. 30-day rolling trend vs. the agency target, for quick comparison</p>
              </div>
            </div>
            <div className="divide-y divide-gray-100 dark:divide-slate-800">
              {team.map((m: any) => {
                const rates = conversionMetricsData?.memberRates?.[m.id];
                return (
                  <div key={m.id} className="p-5">
                    <div className="flex items-center justify-between mb-3">
                      <div>
                        <p className="font-bold text-gray-900 dark:text-slate-100">{m.first_name} {m.last_name}</p>
                        <p className="text-xs text-gray-400 dark:text-slate-400 capitalize">{ROLE_LABELS[m.role] || m.role}</p>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                      <div className="bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-slate-800 rounded-xl p-3">
                        <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Personal YTD Avg</p>
                        <p className="text-2xl font-black text-gray-900 dark:text-slate-100">{(rates?.ytd ?? 0).toFixed(1)}%</p>
                      </div>
                      <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-100 dark:border-blue-500/30 rounded-xl p-3">
                        <p className="text-[10px] font-bold text-blue-500 dark:text-blue-400 uppercase tracking-wider mb-1">30-Day Rolling Avg</p>
                        <p className="text-2xl font-black text-blue-700 dark:text-blue-300">{(rates?.r30 ?? 0).toFixed(1)}%</p>
                      </div>
                      <div className="bg-purple-50 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/30 rounded-xl p-3">
                        <p className="text-[10px] font-bold text-purple-500 dark:text-purple-400 uppercase tracking-wider mb-1">Agency Target</p>
                        <p className="text-2xl font-black text-purple-700 dark:text-purple-300">{globalCloseRateDraft}%</p>
                      </div>
                    </div>
                    {/* Secondary Contact analytics (NOT inputs to the goal math): YTD, with the raw counts so the sample
                        behind each % is visible, capped at 100%. "—" until there's a denominator. */}
                    {m.role !== 'service' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                        <div className="bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-100 dark:border-emerald-800/60 rounded-xl p-3">
                          <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider mb-1">Touch → Convo (YTD)</p>
                          <p className="text-xl font-black text-emerald-700 dark:text-emerald-300">{(rates?.ytdTouches ?? 0) > 0 ? `${formatConversionPct(rates?.ytdContacts, rates?.ytdTouches)}%` : '—'}</p>
                          <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{rates?.ytdContacts ?? 0} Convos / {rates?.ytdTouches ?? 0} Touches</p>
                        </div>
                        <div className="bg-teal-50 dark:bg-teal-500/10 border border-teal-100 dark:border-teal-800/60 rounded-xl p-3">
                          <p className="text-[10px] font-bold text-teal-600 dark:text-teal-400 uppercase tracking-wider mb-1">Convo → Quote (YTD)</p>
                          <p className="text-xl font-black text-teal-700 dark:text-teal-300">{(rates?.ytdContacts ?? 0) > 0 ? `${formatConversionPct(rates?.ytdQuotes, rates?.ytdContacts)}%` : '—'}</p>
                          <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{rates?.ytdQuotes ?? 0} Quotes / {rates?.ytdContacts ?? 0} Convos</p>
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <label className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap flex items-center gap-1">
                        Manual Override
                        <InfoTooltip text="Optional. Only needed if you want the Cockpit to use a fixed rate for this person instead of their live computed YTD rate - e.g. a brand-new hire with no quote history yet. Leave blank to use their live rate." />
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        placeholder="Use live rate"
                        value={individualCloseRatesDraft[m.id] ?? ''}
                        onChange={(e) => updateIndividualCloseRate(m.id, e.target.value)}
                        className="w-32 p-1.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-xs font-bold text-gray-900 dark:text-slate-100"
                      />
                    </div>
                  </div>
                );
              })}
              {team.length === 0 && (
                <p className="py-6 text-center text-gray-400 dark:text-slate-400 text-sm">No active team members yet.</p>
              )}
            </div>
          </div>

          <div className="flex justify-end">
            <button
              onClick={saveConversionMetrics}
              disabled={isSavingConversionMetrics}
              className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-8 py-3 rounded-xl font-bold transition-colors flex items-center gap-2 shadow-sm"
            >
              <Save size={18} /> {isSavingConversionMetrics ? 'Saving...' : 'Save Conversion Metrics'}
            </button>
          </div>
        </div>
      )}

      {/* --- SECTION: HISTORICAL BULK IMPORTER --- */}
      {activeSettingsSection === 'historical' && canEditHistorical && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden max-w-5xl animate-in slide-in-from-bottom-2">
          
          <div className="flex border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800">
            <button onClick={() => setImportMode('ytd')} className={`flex-1 p-5 text-center font-bold text-sm uppercase tracking-wider transition-colors flex items-center justify-center gap-2 ${importMode === 'ytd' ? 'text-purple-700 dark:text-purple-300 bg-white dark:bg-slate-900 border-b-2 border-purple-600' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200'}`}><Archive size={18} /> Onboarding YTD Baseline</button>
            <button onClick={() => setImportMode('matrix')} className={`flex-1 p-5 text-center font-bold text-sm uppercase tracking-wider transition-colors flex items-center justify-center gap-2 ${importMode === 'matrix' ? 'text-purple-700 dark:text-purple-300 bg-white dark:bg-slate-900 border-b-2 border-purple-600' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200'}`}><DownloadCloud size={18} /> Smart Scatter Matrix</button>
            <button onClick={() => setImportMode('csv')} className={`flex-1 p-5 text-center font-bold text-sm uppercase tracking-wider transition-colors flex items-center justify-center gap-2 ${importMode === 'csv' ? 'text-purple-700 dark:text-purple-300 bg-white dark:bg-slate-900 border-b-2 border-purple-600' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200'}`}><FileSpreadsheet size={18} /> ECRM Global Upload</button>
          </div>

          <div className="p-6">
             {importMode === 'ytd' && (
               <HistoricalYtdEditor profile={profile} showToast={showToast} onSaved={onHistoricalDataSaved} />
             )}
             {importMode !== 'ytd' && (
             <>
             {/* ONLY SHOW DROPDOWNS FOR MATRIX MODE */}
             {importMode === 'matrix' && (
               <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8 border-b border-gray-100 dark:border-slate-800 pb-8">
                 <div>
                   <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">1. Target Producer</label>
                   <select 
                      value={bulkProducerId} 
                      onChange={e => {
                        setBulkProducerId(e.target.value);
                        const selectedPol = team.find((t: any) => t.id === e.target.value) || profile;
                        if (selectedPol) setBulkOfficeId(selectedPol.office_id);
                      }} 
                      className="w-full p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-xl outline-none font-bold text-sm text-gray-900 dark:text-slate-100 focus:ring-2 focus:ring-purple-500"
                    >
                     <option value="">-- Select Producer --</option>
                     <option value={profile.id}>{profile.first_name} {profile.last_name}</option>
                     {team.filter((m:any) => m.id !== profile.id).map((m: any) => <option key={m.id} value={m.id}>{m.first_name} {m.last_name}</option>)}
                   </select>
                 </div>
                 <div>
                   <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">2. Location Override (Optional)</label>
                   <select value={bulkOfficeId} onChange={e => setBulkOfficeId(e.target.value)} className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none font-bold text-sm text-gray-900 focus:ring-2 focus:ring-purple-500 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200">
                      <option value="">-- Match Producer Default --</option>
                      {offices.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
                   </select>
                 </div>
               </div>
             )}

             {importMode === 'matrix' ? (
                <form onSubmit={submitHistoricalData}>
                  {/* Smart Scatter Matrix: bulk-synthesizes backdated activities/policies rows for a target month — a separate mechanism from the onboarding YTD baseline above. */}
                   <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
                     <div>
                       <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">Target Month</label>
                       <input type="month" value={bulkMonth} onChange={e => setBulkMonth(e.target.value)} required className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none font-bold text-sm text-gray-900 focus:ring-2 focus:ring-purple-500 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">Total Monthly Touches</label>
                       <input type="number" min="0" placeholder="0" value={bulkTouches} onChange={e => setBulkTouches(e.target.value)} className="w-full p-3 bg-gray-50 border border-gray-200 rounded-xl outline-none font-bold text-sm text-gray-900 focus:ring-2 focus:ring-purple-500 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                     </div>
                   </div>

                   <div className="border border-gray-200 dark:border-slate-800 rounded-xl overflow-hidden mb-6">
                      <div className="grid grid-cols-5 bg-gray-50 dark:bg-slate-800 p-4 border-b border-gray-200 dark:border-slate-800">
                         <div className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Product Line</div>
                         <div className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider text-center">Quotes</div>
                         <div className="text-[10px] font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wider text-center">Bound Apps</div>
                         <div className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider text-center">Issued Apps</div>
                         <div className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider text-right">Total Premium ($)</div>
                      </div>
                      
                      {(agencySettings?.custom_product_lines || DEFAULT_LINES).map((lineObj: any) => {
                         const line = lineObj.name;
                         return (
                           <div key={line} className="grid grid-cols-5 p-3 items-center border-b border-gray-100 dark:border-slate-800 hover:bg-gray-50 dark:hover:bg-slate-800/50 transition-colors last:border-0">
                              <div className="font-bold text-gray-900 dark:text-slate-100 pl-2 text-sm">{line}</div>
                              <div className="px-2">
                                <input type="number" min="0" placeholder="0" value={bulkData[line]?.quotes || ""} onChange={e => updateBulkData(line, 'quotes', e.target.value)} className="w-full p-2 bg-white border border-gray-200 rounded-lg text-sm font-bold text-center outline-none focus:border-purple-500 dark:focus:border-purple-500 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                              </div>
                              <div className="px-2">
                                <input type="number" min="0" placeholder="0" value={bulkData[line]?.bound || ""} onChange={e => updateBulkData(line, 'bound', e.target.value)} className="w-full p-2 bg-purple-50 dark:bg-slate-950 border border-purple-200 dark:border-slate-700 rounded-lg text-sm font-bold text-center outline-none focus:border-purple-500 dark:focus:border-purple-500 text-purple-900 dark:text-slate-200 placeholder-purple-300 dark:placeholder-slate-500" />
                              </div>
                              <div className="px-2">
                                <input type="number" min="0" placeholder="0" value={bulkData[line]?.issued || ""} onChange={e => updateBulkData(line, 'issued', e.target.value)} className="w-full p-2 bg-emerald-50 dark:bg-slate-950 border border-emerald-200 dark:border-slate-700 rounded-lg text-sm font-bold text-center outline-none focus:border-emerald-500 dark:focus:border-emerald-500 text-emerald-900 dark:text-slate-200 placeholder-emerald-300 dark:placeholder-slate-500" />
                              </div>
                              <div className="px-2">
                                <FormattedNumberInput
                                  allowDecimal
                                  placeholder="$0.00"
                                  value={bulkData[line]?.prem === "" || bulkData[line]?.prem == null ? "" : Number(bulkData[line].prem)}
                                  onChange={v => updateBulkData(line, 'prem', v === '' ? '' : String(v))}
                                  className="w-full p-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold text-right outline-none focus:border-purple-500 dark:focus:border-purple-500 dark:text-slate-100"
                                />
                              </div>
                           </div>
                         );
                      })}
                   </div>

                   <button type="submit" disabled={isImporting} className="w-full bg-purple-600 text-white font-bold py-4 rounded-xl hover:bg-purple-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2">
                     {isImporting ? <RefreshCw size={20} className="animate-spin" /> : <DownloadCloud size={20} />}
                     {isImporting ? "Injecting Data..." : "Run Smart Scatter Import"}
                   </button>
                </form>
             ) : (
                <form onSubmit={(e) => { e.preventDefault(); if(csvFile) handleCsvUpload(csvFile); }} className="space-y-6">
                   <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-100 dark:border-blue-500/30 rounded-xl p-8 flex flex-col items-center justify-center text-center">
                      <div className="bg-white dark:bg-slate-900 p-4 rounded-full shadow-sm mb-4">
                         <UploadCloud size={36} className="text-blue-600" />
                      </div>
                      <h4 className="text-xl font-black text-blue-900 dark:text-blue-300 mb-2">Global Agency Import</h4>
                      <p className="text-sm font-medium text-blue-700 dark:text-blue-300 max-w-lg mb-8">Export your raw ECRM report and drop it directly below. The system will automatically map the producers, product lines, statuses, and issued dates.</p>
                      
                      <div className="relative w-full max-w-md">
                         <input 
                           type="file" 
                           accept=".csv" 
                           onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
                           className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                         />
                         <div className={`px-6 py-4 rounded-xl font-bold border-2 transition-all ${csvFile ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-500 text-emerald-700 dark:text-emerald-300 shadow-md' : 'bg-white dark:bg-slate-900 border-blue-300 dark:border-blue-500/30 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/25 shadow-sm'}`}>
                           {csvFile ? `Selected: ${csvFile.name}` : 'Browse Files or Drag & Drop'}
                         </div>
                      </div>
                   </div>

                   <div className="flex items-center justify-between px-2 bg-gray-50 dark:bg-slate-800 p-4 rounded-lg border border-gray-200 dark:border-slate-800">
                      <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed max-w-2xl">
                        <strong>Expected Columns:</strong> Team Member Name, Date Written, Identifier, Activity, Line of Business, Product, Premium, Issued Date, Status.<br/>
                        <span className="italic">Note: The script automatically handles "Last, First" producer names and safely ignores missing issue dates.</span>
                      </p>
                      <button type="button" onClick={() => {
                        const headers = "Team Member Name,Date Written,Identifier,Activity,Line of Business,Product,Premium,Issued Date,Status\n";
                        const example1 = "\"Stoops, Layne\",2026-07-14,Lead #459,application,Auto,Auto,1200,2026-07-15,issued\n";
                        const example2 = "\"Smith, Jane\",2026-07-15,File Alpha,quote,Fire,Homeowners,600,,written\n";
                        const blob = new Blob([headers + example1 + example2], { type: 'text/csv' });
                        const url = window.URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = "Centravity_Global_Import_Template.csv";
                        a.click();
                        window.URL.revokeObjectURL(url);
                      }} className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-500/30 px-3 py-1.5 rounded-lg shadow-sm whitespace-nowrap">
                        Download Template
                      </button>
                   </div>

                   <button type="submit" disabled={!csvFile || isImporting} className="w-full bg-blue-600 text-white font-bold py-4 rounded-xl hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2 text-lg">
                     {isImporting ? <RefreshCw size={24} className="animate-spin" /> : <FileSpreadsheet size={24} />}
                     {isImporting ? "Parsing ECRM Report..." : "Process & Import Global Data"}
                   </button>
                </form>
             )}
             </>
             )}
          </div>
        </div>
      )}

      {/* --- SECTION: PLATFORM ADMIN (super-admin only) --- */}
      {activeSettingsSection === 'platform' && isPlatformAdmin && (
        <div className="space-y-6 animate-in fade-in duration-200 max-w-4xl">
          <CohortControlCard
            showToast={showToast}
            onAgencyTierChanged={(agencyId, tier) => {
              if (agencySettings && agencyId === agencySettings.id) setAgencySettings({ ...agencySettings, cohort_tier: tier });
            }}
          />
        </div>
      )}

      {/* --- SECTION: BILLING & SUBSCRIPTION --- */}
      {activeSettingsSection === 'billing' && canManageBilling && (
        <div className="space-y-6 animate-in fade-in duration-200 max-w-3xl">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex items-center gap-3">
              <div className="p-2 bg-indigo-100 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-200 rounded-lg"><CreditCard size={20} /></div>
              <div>
                <h3 className="font-bold text-gray-900 dark:text-slate-100">Subscription</h3>
                <p className="text-xs text-gray-500 dark:text-slate-400">Manage your agency&apos;s Centravity subscription and billing.</p>
              </div>
            </div>

            <div className="p-6 space-y-6">
              {(() => {
                const status: string | null = agencySettings?.subscription_status ?? null;
                const tier = agencySettings?.cohort_tier as CohortTier | undefined;
                const hasLiveSubscription = (LIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status || '');
                const legacyTier = tier === 'internal' || tier === 'beta_1' || tier === 'vip_comp';
                const cta = billingCta(agencySettings);
                const trialEnds = status === 'trialing' && agencySettings?.trial_ends_at ? new Date(agencySettings.trial_ends_at) : null;
                return (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex flex-wrap items-end gap-6">
                        <div>
                          <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-2">Current Status</p>
                          <SubscriptionStatusBadge status={status} />
                        </div>
                        {tier && (
                          <div>
                            <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-2">Plan</p>
                            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">{COHORT_LABELS[tier] ?? tier}</p>
                          </div>
                        )}
                        {trialEnds && (
                          <div>
                            <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-2">Free Trial Ends</p>
                            <p className="text-sm font-bold text-blue-700 dark:text-blue-300">{trialEnds.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</p>
                          </div>
                        )}
                      </div>
                      {cta === 'portal' && <ManageBillingButton onError={(message) => showToast(message, 'error')} />}
                      {cta === 'checkout' && <SetUpBillingButton officeCount={Math.max(offices?.length || 1, 1)} onError={(message) => showToast(message, 'error')} />}
                    </div>

                    {agencySettings?.plan_id && (
                      <p className="text-xs text-gray-400 dark:text-slate-400">
                        Price: <span className="font-mono text-gray-500 dark:text-slate-400">{agencySettings.plan_id}</span>
                      </p>
                    )}

                    {!hasLiveSubscription && !legacyTier && (
                      <StartTrialPanel officeCount={Math.max(offices?.length || 1, 1)} />
                    )}

                    {!hasLiveSubscription && tier === 'beta_1' && (
                      <Beta1ConvertPanel officeCount={Math.max(offices?.length || 1, 1)} betaExpiresAt={agencySettings?.beta_expires_at ?? null} />
                    )}

                    {cta === 'exempt' && (
                      <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-xl p-4 flex items-start gap-3">
                        <AlertCircle size={18} className="text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
                        <p className="text-sm text-blue-900 dark:text-blue-300">
                          Your {COHORT_LABELS[tier!]} plan is managed by Centravity. Contact support for any billing changes.
                        </p>
                      </div>
                    )}

                    {cta === 'support' && (
                      <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl p-4 flex items-start gap-3">
                        <AlertCircle size={18} className="text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                        <p className="text-sm text-amber-900 dark:text-amber-300">
                          Your subscription isn&apos;t linked to a Stripe billing account yet. Contact support and we&apos;ll connect it.
                        </p>
                      </div>
                    )}

                    {hasLiveSubscription && cta === 'portal' && (
                      <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/30 rounded-xl p-4 flex items-start gap-3">
                        <AlertCircle size={18} className="text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
                        <p className="text-sm text-blue-900 dark:text-blue-300">
                          Manage Billing opens Stripe&apos;s secure billing portal to update your card, switch monthly / annual,
                          download invoices or cancel. Changes sync back here automatically within a few seconds.
                        </p>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}