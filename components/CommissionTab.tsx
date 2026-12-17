import React, { useState, useMemo, useEffect } from 'react';
import { Wallet, CheckCircle2, Lock, Plus, Trash2, Clock, CalendarDays, TrendingUp, Users, ArrowRightCircle, Sparkles, Target, ClipboardList, X, Gift } from 'lucide-react';
import { resolveParentLine, resolveLifeSubType, resolveHealthSubType } from '../utils/productLines';
import { isManagerLevelRole, isOwnerLevelRole } from '../utils/roles';
import { PENDING_MAX_AGE_DAYS, isCommissionEligible, policyCommissionAmount, issuedCommissionByGroup, commissionRateLineFor, rateForLine, formatCommissionRate } from '../utils/commissionMath';
import { resolveIpsLicensing, type RepPayout } from '../utils/ipsCommissionMath';
import DownloadPdfButton from './ui/DownloadPdfButton';
import { encryptIdentifierForAgency, decryptIdentifier } from '../utils/e2ee';
import IdentifierChip from './ui/IdentifierChip';
import ProfileAvatar from './ui/ProfileAvatar';
import { formatDollars } from '../utils/formatNumber';
import IpsCommissionsPanel from './commission/IpsCommissionsPanel';
import { buildCommissionStatement, statementRowsFor, type StatementFilter } from '../utils/commissionStatement';
import { canEditPolicyStatus, type PolicyStatusOptions } from '../utils/policyStatus';
import { isPublicDemoMode, notifyDemoBlocked } from '../utils/publicDemoMode';

const STATEMENT_FILTERS: { value: StatementFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'issued', label: 'Issued' },
  { value: 'pending', label: 'Pending' },
];
const fmtMoney = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const fmtMoney2 = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// manual_bonuses.client_description is a single `text` column (see
// 20260901040000_manual_bonuses_freeform_description.sql), but AES-GCM needs both the
// ciphertext AND its one-time IV to decrypt - these two helpers pack/unpack that pair into one
// JSON string so the column stays a plain text field while still round-tripping through the
// exact same utils/e2ee.ts encrypt/decrypt calls the quote/bind pipeline uses on policies.
function packEncryptedDescription(payload: { ciphertext: string | null; iv: string | null }): string | null {
  if (!payload.ciphertext || !payload.iv) return null;
  return JSON.stringify({ c: payload.ciphertext, iv: payload.iv });
}

function unpackEncryptedDescription(raw: string | null | undefined): { ciphertext: string; iv: string } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.c && parsed?.iv) return { ciphertext: parsed.c, iv: parsed.iv };
  } catch {
    // Pre-encryption rows (logged before this change) hold plain text, not JSON - handled by
    // ClaimedBonusDescription falling back to rendering `raw` as-is when this returns null.
  }
  return null;
}

/** Renders a claimed spiff's reference/description, decrypting client-side with the agency's
 * shared E2EE key (utils/e2ee.ts) - same mechanism as IdentifierChip, minus the click-to-reveal
 * step, since this isn't a searchable/hashed identifier and any authorized agency member's
 * browser can already fetch the same key. */
function ClaimedBonusDescription({ raw, agencyId }: { raw: string | null | undefined; agencyId: string | null | undefined }) {
  const [plaintext, setPlaintext] = useState<string | null>(null);

  useEffect(() => {
    const unpacked = unpackEncryptedDescription(raw);
    if (!unpacked) {
      // Not an encrypted payload - either empty, or a legacy plaintext row from before this
      // change. Show it as-is rather than a confusing blank.
      setPlaintext(raw || null);
      return;
    }
    let cancelled = false;
    decryptIdentifier(unpacked.ciphertext, unpacked.iv, agencyId).then((result) => {
      if (!cancelled) setPlaintext(result);
    });
    return () => { cancelled = true; };
  }, [raw, agencyId]);

  if (!plaintext) return null;
  return <span className="text-gray-400 dark:text-slate-400 font-medium"> — {plaintext}</span>;
}

export default function CommissionTab({ 
  profile, stats, commissionData, manualBonuses, 
  addManualBonus, deleteManualBonus, 
  commissionMonth, setCommissionMonth, 
  team, selectedProducer, setSelectedProducer, teamCommissions,
  commissionPolicies, agencySettings, officeId = 'all', officeLabel = 'All Locations', offices,
  updatePolicyStatus, canManagePolicies
}: any) {
  const [ipsPayouts, setIpsPayouts] = useState<Map<string, RepPayout> | null>(null);
  
  const [newBonusName, setNewBonusName] = useState("");
  const [newBonusAmount, setNewBonusAmount] = useState("");

  // Local calendar day as YYYY-MM-DD (not toISOString(), which would roll to tomorrow's UTC date
  // for US evenings and make the date input show the wrong day).
  const todayDateStr = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  // Per-tile backdate for Available Spiffs, keyed per tile so each keeps its own date (default
  // today). Flows openBonusModal -> pendingBonus.loggedAt -> submitBonusClaim -> addManualBonus,
  // which writes it as an explicit manual_bonuses.logged_at instead of the DB NOW() default.
  const [spiffClaimDates, setSpiffClaimDates] = useState<Record<string, string>>({});

  // Spiff/bonus claims (Google Review, Personal Referral, Referral, etc.) require noting which
  // customer/win earned the reward before the payout is awarded, instead of firing instantly on
  // click. This used to link to that customer's policy row (a real FK, policy_id) instead of
  // letting the producer type a name - see 20260805020000_add_manual_bonuses_policy_id.sql for
  // why - but now takes a freeform reference/description instead so a claim isn't blocked on
  // there being a matching bound/issued policy for the producer/month. That text is encrypted
  // client-side with the agency's shared E2EE key before it ever reaches Supabase - the exact
  // same utils/e2ee.ts mechanism the quote/bind pipeline uses for policy identifiers - so
  // client_description (20260901040000_manual_bonuses_freeform_description.sql) only ever holds
  // ciphertext, never plaintext.
  const [pendingBonus, setPendingBonus] = useState<{ name: string; amount: number; loggedAt: string } | null>(null);
  const [bonusDescription, setBonusDescription] = useState("");
  const [isSubmittingBonus, setIsSubmittingBonus] = useState(false);
  const [bonusError, setBonusError] = useState<string | null>(null);

  const openBonusModal = (bonus: { name: string; amount: number; loggedAt: string }) => {
    setPendingBonus(bonus);
    setBonusDescription("");
    setBonusError(null);
  };

  const closeBonusModal = () => {
    setPendingBonus(null);
    setBonusDescription("");
    setIsSubmittingBonus(false);
    setBonusError(null);
  };

  const submitBonusClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingBonus || !bonusDescription.trim()) return;

    setBonusError(null);
    setIsSubmittingBonus(true);
    const encrypted = await encryptIdentifierForAgency(bonusDescription.trim(), profile?.agency_id);
    const packed = packEncryptedDescription(encrypted);
    if (!packed) {
      setIsSubmittingBonus(false);
      setBonusError("Couldn't encrypt this note - check your connection and try again.");
      return;
    }

    await addManualBonus(pendingBonus.name, pendingBonus.amount, packed, pendingBonus.loggedAt);
    closeBonusModal();
  };

  // --- DYNAMIC RBAC CHECK ---
  // Find the active user's role settings in the JSON array. Fallback to false if not found.
  const userRoleConfig = agencySettings?.custom_roles?.find((r: any) => r.id === profile?.role);
  // Bookkeeper needs the Agency Payroll view (that's this role's entire purpose) even
  // though it isn't a manager-level role - mirrors the same OR in app/dashboard/page.tsx
  // and app/dashboard/layout.tsx; keep all three in sync.
  const isBookkeeper = profile?.role === 'bookkeeper';
  const canViewTeamComm = userRoleConfig
    ? userRoleConfig.permissions?.view_team_comm
    : (isManagerLevelRole(profile?.role) || isBookkeeper); // Fallback just in case

  // SECURITY FIX (Commission Data Leak): `selectedProducer` is GLOBAL page state shared with the
  // Scoreboard's producer dropdown, which a restricted viewer (canViewTeamComm=false) can still
  // touch for legitimate, unrelated performance-viewing reasons (gated by a completely different
  // permission, canViewAgencyDash). Previously this component trusted `selectedProducer` blindly
  // for `activeUserId`/`activeProfile` - so selecting a team member on the Scoreboard and then
  // switching to this tab silently carried that OTHER person's base salary, itemized policy
  // statement, and commission breakdown along with it, even though the dropdown to pick them
  // here was correctly hidden. `canViewCommissions` is false exactly when a restricted viewer's
  // global selection still points at someone besides themselves - in that case this component
  // renders ONLY the restricted state below (see the early return in the JSX), never real data
  // for another producer, "regardless of which team member is active in the global state."
  const requestedProducerId = selectedProducer === 'all' ? profile?.id : selectedProducer;
  const isRestrictedSelection = requestedProducerId !== profile?.id && !canViewTeamComm;
  const canViewCommissions = !isRestrictedSelection;
  const activeUserId = canViewCommissions ? requestedProducerId : profile?.id;
  const activeProfile = (activeUserId === profile?.id) ? profile : (team?.find((t: any) => t.id === activeUserId) || profile);

  const baseSalary = Number(activeProfile?.monthly_base_salary || 0);
  const earnedCash = commissionData.issuedComm + commissionData.bonusTotal;
  const pipelineCash = commissionData.pipelineComm;
  const pendingLabel = (apps: number) => `${apps.toLocaleString()} ${apps === 1 ? 'Policy' : 'Policies'} Awaiting Issue`;
  const pendingExcludedNote = (count: number) =>
    count > 0 ? <p className="text-[11px] font-medium text-gray-500 dark:text-slate-400 mt-0.5">+ {count.toLocaleString()} older (&gt;{PENDING_MAX_AGE_DAYS}d) excluded</p> : null;
  const totalExpected = baseSalary + earnedCash + pipelineCash;

  // Helper to map a product to its parent line to calculate its exact payout rate
  const getParentLine = (line: string) => resolveParentLine(line, agencySettings?.custom_product_lines || []);

  // `parentLine` accepts the real 5 parent categories (Auto/Fire/Commercial/Life/Health) PLUS the
  // two virtual Granular Life Commissions sub-lines ('TermLife'/'WholeLife') so callers that
  // already know a specific policy's sub-type (calculatePolicyCommission below) can ask for its
  // exact rate instead of the blended `rates.life` average.
  const getRateForLine = (parentLine: string) => {
    if (!commissionData?.rates) return 0;
    if (parentLine === 'Auto') return commissionData.rates.auto || 0;
    if (parentLine === 'Fire') return commissionData.rates.fire || 0;
    if (parentLine === 'Commercial') return commissionData.rates.comm || 0;
    if (parentLine === 'TermLife') return commissionData.rates.termLife || 0;
    if (parentLine === 'WholeLife') return commissionData.rates.wholeLife || 0;
    if (parentLine === 'Life') return commissionData.rates.life || 0;
    if (parentLine === 'HealthBase') return commissionData.rates.healthBase || 0;
    if (parentLine === 'HealthMedicare') return commissionData.rates.healthMedicare || 0;
    if (parentLine === 'Health') return commissionData.rates.health || 0;
    return 0;
  };

  // Premium Commission Breakdown tile must strictly reflect ISSUED premium for every line (Auto,
  // Fire, Commercial, Life, Health) - not Issued + Pipeline - so that summing every line's payout
  // below matches the "Earned (Issued + Bonus)" top metric tile instead of the larger Total Expected
  // figure. Pipeline/unissued premium is already broken out separately in its own "Pipeline
  // (Unissued)" money card. Sourced from commissionData.issuedPremLOB (not the shared `stats`
  // object) so this always agrees with the real payout math in utils/commissionMath.ts.
  const getLinePremium = (parentLine: string) => {
    return commissionData?.issuedPremLOB?.[parentLine as keyof typeof commissionData.issuedPremLOB] || 0;
  };

  // Human-readable label for a virtual line key ('TermLife'/'WholeLife') on the breakdown grid below -
  // every real parent category already reads fine as-is.
  const lineDisplayName = (line: string) => (
    line === 'TermLife' ? 'Term Life'
    : line === 'WholeLife' ? 'Whole Life'
    : line === 'HealthBase' ? 'Health (Base)'
    : line === 'HealthMedicare' ? 'Health (Medicare)'
    : line
  );

  const isLifeSubLineFlat = (subLine: 'TermLife' | 'WholeLife') =>
    (subLine === 'TermLife' ? commissionData?.rates?.termLifeRateType : commissionData?.rates?.wholeLifeRateType) === 'flat';

  // P&C lines can be paid flat $ per policy too (auto_rate_type / fire_rate_type / commercial_rate_type).
  const isPncLineFlat = (line: 'Auto' | 'Fire' | 'Commercial') =>
    (line === 'Auto' ? commissionData?.rates?.autoRateType : line === 'Fire' ? commissionData?.rates?.fireRateType : commissionData?.rates?.commRateType) === 'flat';

  // True when this line's rate is flat $ per policy rather than % of premium - covers every line.
  const isLineFlat = (line: string) => {
    if (line === 'Auto' || line === 'Fire' || line === 'Commercial') return isPncLineFlat(line);
    if (line === 'TermLife' || line === 'WholeLife') return isLifeSubLineFlat(line);
    if (line === 'HealthBase' || line === 'HealthMedicare') return isHealthSubLineFlat(line);
    return false;
  };

  const isHealthSubLineFlat = (subLine: 'HealthBase' | 'HealthMedicare') =>
    (subLine === 'HealthBase' ? commissionData?.rates?.healthBaseRateType : commissionData?.rates?.healthMedicareRateType) === 'flat';

  // App COUNT for a line (only meaningful for TermLife/WholeLife on a 'flat' plan) - sourced from
  // commissionData.issuedAppsLOB so this always agrees with the real payout math.
  const getLineAppCount = (parentLine: string) => {
    return commissionData?.issuedAppsLOB?.[parentLine as keyof typeof commissionData.issuedAppsLOB] || 0;
  };

  // Statement rows = this producer's policies ISSUED in the viewed month. commissionPolicies is
  // already restricted to status = 'issued' with issued_at in that month (page.tsx + the engine's
  // isCommissionEligible); bound-but-not-issued policies earn production credit elsewhere but never
  // appear here, and rows are dated/sorted by issued_at, not the bound/logged date.
  // The month check is applied here with the SAME isCommissionEligible rule the engine uses
  // (status 'issued' AND issued_at in the viewed month - bound_at/logged_at are never consulted), so
  // the itemized rows and the commission totals can never disagree about which policies count -
  // even for a moment while a different month's feed is still loading.
  const viewedMonth = commissionMonth ? new Date(`${commissionMonth}-02T00:00:00`) : new Date();
  const userPolicies = (commissionPolicies || []).filter((p: any) => 
    p.user_id === activeUserId && isCommissionEligible(p, viewedMonth)
  ).sort((a: any, b: any) => new Date(b.issued_at).getTime() - new Date(a.issued_at).getTime());

  // Per-line Bound vs Issued counts for the summary boxes above the Itemized Commission Statement.
  // Sourced from userPolicies, which is already scoped to this producer + this month + bound/issued only.
  const lineBoundVsIssued = useMemo(() => {
    const base: Record<string, { bound: number; issued: number }> = {
      Auto: { bound: 0, issued: 0 }, Fire: { bound: 0, issued: 0 }, Commercial: { bound: 0, issued: 0 },
      Life: { bound: 0, issued: 0 }, Health: { bound: 0, issued: 0 }
    };
    userPolicies.forEach((pol: any) => {
      const parentLine = getParentLine(pol.product_line);
      if (!base[parentLine]) return;
      if (pol.status === 'bound') base[parentLine].bound++;
      else if (pol.status === 'issued') base[parentLine].issued++;
    });
    return base;
  }, [userPolicies]);

  // Term/Whole Life and Health Base/Medicare resolve to their own sub-line rate; renewals pay $0
  // (engine Rule 3), so the rows below always sum to commissionData.issuedComm.
  const calculatePolicyCommission = (pol: any) => policyCommissionAmount(pol, commissionData?.rates, getParentLine, commissionData?.isLocked);
  const statementTotal = userPolicies.reduce((sum: number, pol: any) => sum + Math.round(calculatePolicyCommission(pol) * 100), 0) / 100;

  // All | Issued | Pending audit (same eligibility rules as the engine - see utils/commissionStatement.ts).
  const [statementFilter, setStatementFilter] = useState<StatementFilter>('all');
  const [issuingId, setIssuingId] = useState<string | null>(null);
  const [issueDate, setIssueDate] = useState('');
  const [statusBusyId, setStatusBusyId] = useState<string | null>(null);
  const statement = useMemo(
    () => buildCommissionStatement({
      policies: commissionPolicies,
      userId: activeUserId,
      month: viewedMonth,
      rates: commissionData?.rates,
      getParentLine,
      isLocked: Boolean(commissionData?.isLocked),
    }),
    // getParentLine only reads agencySettings.custom_product_lines.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [commissionPolicies, activeUserId, commissionMonth, commissionData, agencySettings]
  );
  const visibleStatementRows = statementRowsFor(statement, statementFilter);

  // Same handler the Pipeline uses (app/dashboard/page.tsx updatePolicyStatus), so Pipeline, Scoreboard,
  // the commission engine and My Gameplan all re-read the one updated row.
  const runPolicyStatus = async (pol: any, newStatus: 'issued' | 'bound' | 'not_taken', opts?: PolicyStatusOptions) => {
    if (isPublicDemoMode()) {
      notifyDemoBlocked();
      return;
    }
    if (!updatePolicyStatus || statusBusyId) return;
    if (newStatus === 'not_taken' && !window.confirm(`Mark this ${pol.product_line || ''} policy as ${opts?.closedReason === 'withdrawn' ? 'Withdrawn' : 'Declined'}? It leaves Pending and stops counting toward production.`)) return;
    setStatusBusyId(pol.id);
    try {
      const ok = await updatePolicyStatus(pol.id, newStatus, undefined, undefined, undefined, undefined, opts);
      if (ok) setIssuingId(null);
    } finally {
      setStatusBusyId(null);
    }
  };

  // --- TEAM OVERVIEW CALCS ---
  // Owner/admin production is real payroll and still needs to be tracked - it's just no longer
  // blended into the "Team Payroll" macro cards or the producer tile grid below, so an owner who
  // also writes business doesn't skew what looks like a rank-and-file team average. See the
  // matching split in components/DashboardTab.tsx (estimatedTeamCommission/ownerCommission) and
  // components/SettingsTab.tsx's Team Management roster.
  const leadershipTeam = team.filter((m: any) => isOwnerLevelRole(m.role));
  const producerTeam = team.filter((m: any) => !isOwnerLevelRole(m.role));

  const totalTeamBase = producerTeam.reduce((sum: number, m: any) => sum + Number(m.monthly_base_salary || 0), 0);
  const totalTeamIssued = teamCommissions ? producerTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.issuedComm || 0), 0) : 0;
  const totalTeamPipeline = teamCommissions ? producerTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.pipelineComm || 0), 0) : 0;
  const totalTeamPendingApps = teamCommissions ? producerTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.pendingApps || 0), 0) : 0;
  const totalTeamPendingExcluded = teamCommissions ? producerTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.pendingExcludedApps || 0), 0) : 0;
  const totalTeamBonuses = teamCommissions ? producerTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.bonusTotal || 0), 0) : 0;
  
  const agencySecuredComm = totalTeamIssued + totalTeamBonuses;
  const agencySecuredPayroll = totalTeamBase + agencySecuredComm;
  const agencyExpectedPayroll = agencySecuredPayroll + totalTeamPipeline;

  // Owner's own equivalent figures, tracked separately - shown in its own callout above the
  // producer tile grid rather than folded into the macro cards above.
  const ownerBase = leadershipTeam.reduce((sum: number, m: any) => sum + Number(m.monthly_base_salary || 0), 0);
  const ownerIssued = teamCommissions ? leadershipTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.issuedComm || 0), 0) : 0;
  const ownerPipeline = teamCommissions ? leadershipTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.pipelineComm || 0), 0) : 0;
  const ownerBonuses = teamCommissions ? leadershipTeam.reduce((sum: number, m: any) => sum + (teamCommissions[m.id]?.bonusTotal || 0), 0) : 0;
  const ownerExpectedTotal = ownerBase + ownerIssued + ownerBonuses + ownerPipeline;

  // --- PDF EXPORTS ---
  const ipsEnabled = resolveIpsLicensing(agencySettings).enabled;
  const payrollReady = !!teamCommissions && (!ipsEnabled || ipsPayouts !== null);
  const issuedRowsFor = (memberId: string) =>
    (commissionPolicies || []).filter((p: any) => p.user_id === memberId && isCommissionEligible(p, viewedMonth));

  const exportTeamPayroll = async () => {
    const { downloadTeamPayrollPdf } = await import('../utils/executivePdfExport');
    const inOffice = team.filter((m: any) => m.role !== 'bookkeeper' && (officeId === 'all' || m.office_id === officeId));
    const toRow = (m: any) => {
      const result = teamCommissions?.[m.id] || {};
      const split = issuedCommissionByGroup(result);
      const issued = issuedRowsFor(m.id);
      return {
        name: `${m.first_name} ${m.last_name}`,
        issuedApps: issued.length,
        issuedPremium: issued.reduce((sum: number, p: any) => sum + (Number(p.premium_amount) || 0), 0),
        pncComm: split.pnc,
        lifeComm: split.lifeHealth,
        ipsComm: ipsPayouts?.get(m.id)?.payout || 0,
        adjustments: result.bonusTotal || 0,
        isLocked: Boolean(result.isLocked),
      };
    };
    return downloadTeamPayrollPdf({
      agencyName: agencySettings?.name || 'Agency',
      location: officeLabel,
      month: commissionMonth,
      ipsEnabled,
      producers: inOffice.filter((m: any) => !isOwnerLevelRole(m.role)).map(toRow),
      owners: inOffice.filter((m: any) => isOwnerLevelRole(m.role)).map(toRow),
    });
  };

  const statementRateLabel = (pol: any) => {
    const line = commissionRateLineFor(pol.product_line, getParentLine);
    if (pol.is_renewal) return 'Renewal';
    if (!line || !commissionData?.rates) return '-';
    const { rate, rateType } = rateForLine(commissionData.rates, line);
    return formatCommissionRate(rate, rateType);
  };

  const exportStatement = async () => {
    const { downloadCommissionStatementPdf } = await import('../utils/executivePdfExport');
    return downloadCommissionStatementPdf({
      agencyName: agencySettings?.name || 'Agency',
      producerName: `${activeProfile?.first_name || ''} ${activeProfile?.last_name || ''}`.trim(),
      location: (offices || []).find((o: any) => o.id === activeProfile?.office_id)?.name || officeLabel,
      month: commissionMonth,
      planName: commissionData?.planName || null,
      tierLabel: commissionData?.tierLabel || 'Base schedule',
      isLocked: Boolean(commissionData?.isLocked),
      rows: userPolicies.map((pol: any) => ({
        issuedAt: pol.issued_at,
        policyId: pol.id,
        productLine: pol.product_line,
        status: pol.status,
        premium: Number(pol.premium_amount) || 0,
        rateLabel: statementRateLabel(pol),
        payout: calculatePolicyCommission(pol),
      })),
      bonusTotal: commissionData?.bonusTotal || 0,
      pipelineComm: commissionData?.pipelineComm || 0,
    });
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300 pb-12">
      
      {/* SHARED HEADER SECTION */}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
        <div>
          <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            {selectedProducer === 'all' && canViewTeamComm ? (
              <><Users className="text-blue-600" size={32} /> Agency Payroll</>
            ) : isRestrictedSelection ? (
              <><Lock className="text-red-500" size={32} /> Restricted</>
            ) : (
              <><Wallet className="text-emerald-600" size={32} /> My Money</>
            )}
          </h2>
          <p className="text-gray-500 dark:text-slate-400 mt-1">
            {selectedProducer === 'all' && canViewTeamComm
              ? 'Agency-wide commission overview and payout projections.'
              : isRestrictedSelection
                ? "You don't have permission to view this team member's commission data."
                : `Currently assigned to: `}
            {selectedProducer !== 'all' && !isRestrictedSelection && <span className="font-semibold text-gray-700 dark:text-slate-200">{commissionData.planName || 'No Plan Assigned'}</span>}
          </p>
        </div>
        
        <div className="flex items-center gap-3 bg-white dark:bg-slate-900 p-2 rounded-xl border border-gray-200 dark:border-slate-800 shadow-sm w-full md:w-auto">
          {canViewTeamComm && (
            <select 
              value={selectedProducer} 
              onChange={e => setSelectedProducer(e.target.value)} 
              className="p-2 bg-gray-50 border border-gray-200 rounded-lg outline-none focus:ring-2 focus:ring-emerald-600 font-bold text-sm text-gray-800 flex-1 md:w-48 cursor-pointer dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
            >
              <option value="all">🌍 Team Overview</option>
              {team.filter((m:any) => m.id !== profile.id).map((m: any) => (
                <option key={m.id} value={m.id}>👤 {m.first_name} {m.last_name}</option>
              ))}
              {/* Bookkeeper has no comp plan of their own (payroll-only role) - only the
                  agency-wide payroll view is meaningful for them. */}
              {!isBookkeeper && <option value={profile.id}>👤 My Personal Commission</option>}
            </select>
          )}
          <div className="flex items-center gap-2 px-2 border-l border-gray-200 dark:border-slate-800">
            <CalendarDays size={16} className="text-gray-400 dark:text-slate-400" />
            <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider hidden md:inline">View Month:</span>
            <input 
              type="month" 
              value={commissionMonth} 
              onChange={e => setCommissionMonth(e.target.value)} 
              className="bg-transparent outline-none font-bold text-sm text-gray-900 dark:text-slate-100 cursor-pointer"
            />
          </div>
        </div>
      </header>

      {selectedProducer === 'all' && canViewTeamComm ? (
        
        /* =========================================
           MANAGER VIEW: AGENCY PAYROLL OVERVIEW (TILE GRID)
        ========================================= */
        <div className="space-y-6 animate-in fade-in duration-300">

          <div className="flex justify-end">
            <DownloadPdfButton
              label="Download Team Payroll PDF"
              title="Download a 1-page landscape payroll summary for this month and location"
              onExport={exportTeamPayroll}
              disabled={!payrollReady}
            />
          </div>
          
          {/* TOP AGENCY MACRO CARDS */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-gray-100 dark:border-slate-800 border-l-4 border-l-emerald-400 p-6">
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Secured Payroll</p>
              <p className="text-3xl font-black text-emerald-600">${agencySecuredPayroll.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-xs font-bold text-gray-400 dark:text-slate-400 mt-1">Base Salaries + Issued Comm</p>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-gray-100 dark:border-slate-800 border-l-4 border-l-blue-400 p-6">
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Pending Commission</p>
              <p className="text-3xl font-black text-blue-600">${totalTeamPipeline.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-xs font-bold text-gray-400 dark:text-slate-400 mt-1">{pendingLabel(totalTeamPendingApps)}</p>
              {pendingExcludedNote(totalTeamPendingExcluded)}
            </div>
            <div className="bg-[#111827] rounded-xl shadow-lg border border-gray-800 border-l-4 border-l-purple-500 p-6">
              <p className="text-xs font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Total Expected Payroll</p>
              <p className="text-4xl font-black text-purple-400">${agencyExpectedPayroll.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-xs font-bold text-gray-500 dark:text-slate-400 mt-1">Producer team only</p>
            </div>
          </div>

          {/* OWNER PRODUCTION — tracked separately from the "Team Payroll" macro cards above so an
              owner who also writes business isn't blended into the team's average payout. Their
              production still rolls into agency-wide revenue everywhere that's computed straight
              from policies (agencyStats, RevenueTab, etc.) - this is purely a display split. */}
          {leadershipTeam.length > 0 && (
            <div className="bg-purple-50/60 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/30 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wider mb-1">Owner Production (tracked separately)</p>
                <p className="text-sm text-gray-600 dark:text-slate-300">
                  {leadershipTeam.map((m: any) => `${m.first_name} ${m.last_name}`).join(', ')} · Base ${ownerBase.toLocaleString()} + Issued ${ownerIssued.toLocaleString()} + Bonus ${ownerBonuses.toLocaleString()} + Pipeline ${ownerPipeline.toLocaleString()}
                </p>
              </div>
              <p className="text-2xl font-black text-purple-700 dark:text-purple-300 shrink-0">${ownerExpectedTotal.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
            </div>
          )}

          <IpsCommissionsPanel mode="team" profile={profile} team={team} agencySettings={agencySettings} commissionMonth={commissionMonth} onPayouts={setIpsPayouts} />

          {/* INDIVIDUAL PRODUCER TILES — owner/admin excluded (see Owner Production callout above) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {producerTeam.map((member: any) => {
               // Safely pull data and fallback to 0 if a producer lacks a comp plan
               const rawComm = teamCommissions?.[member.id] || {};
               const comm = {
                 issuedComm: rawComm.issuedComm || 0,
                 pipelineComm: rawComm.pipelineComm || 0,
                 bonusTotal: rawComm.bonusTotal || 0,
                 total: rawComm.total || 0,
                 isLocked: rawComm.isLocked ?? true
               };
               
               const base = Number(member.monthly_base_salary || 0);
               const memberTotal = base + comm.issuedComm + comm.bonusTotal + comm.pipelineComm;

               return (
                 <div key={member.id} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm hover:shadow-md transition-all flex flex-col overflow-hidden">
                    <div className="p-5 border-b border-gray-100 dark:border-slate-800 flex justify-between items-start bg-gray-50 dark:bg-slate-800">
                      <div className="flex items-center gap-3">
                        <ProfileAvatar src={member.avatar_url} name={`${member.first_name} ${member.last_name}`} size="md" />
                        <div>
                          <h4 className="font-bold text-gray-900 dark:text-slate-100 text-lg leading-tight">{member.first_name} {member.last_name}</h4>
                          <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mt-1">{member.role}</p>
                        </div>
                      </div>
                      <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-md shadow-sm border ${comm.isLocked ? 'bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 border-red-100 dark:border-red-500/30' : 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-100 dark:border-emerald-500/30'}`}>
                        {comm.isLocked ? <Lock size={12}/> : <CheckCircle2 size={12}/>}
                        {comm.isLocked ? 'Locked' : 'Unlocked'}
                      </span>
                    </div>
                    
                    <div className="p-5 flex-1 space-y-4">
                      <div className="flex justify-between items-center">
                        <span className="text-sm font-bold text-gray-500 dark:text-slate-400">Base Salary</span>
                        <span className="text-sm font-black text-gray-900 dark:text-slate-100">${base.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-sm font-bold text-gray-500 dark:text-slate-400">Issued Comm</span>
                        <span className="text-sm font-black text-emerald-600">${comm.issuedComm.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-sm font-bold text-gray-500 dark:text-slate-400">Spiffs/Bonus</span>
                        <span className="text-sm font-black text-amber-600">${comm.bonusTotal.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-sm font-bold text-gray-500 dark:text-slate-400">Pending Pipeline</span>
                        <span className="text-sm font-black text-blue-600 dark:text-blue-400">${comm.pipelineComm.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</span>
                      </div>
                      
                      <div className="pt-4 border-t border-gray-100 dark:border-slate-800 flex justify-between items-center">
                        <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">Total Expected</span>
                        <span className="text-xl font-black text-purple-600">${memberTotal.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</span>
                      </div>
                    </div>
                    
                    <div className="p-4 bg-gray-50 dark:bg-slate-800 border-t border-gray-100 dark:border-slate-800">
                      <button 
                        onClick={() => setSelectedProducer(member.id)}
                        className="w-full flex items-center justify-center gap-2 py-2.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl text-sm font-bold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/20 hover:border-blue-200 dark:hover:border-blue-500/50 transition-colors shadow-sm"
                      >
                        View Gamified Statement <ArrowRightCircle size={16} />
                      </button>
                    </div>
                 </div>
               );
            })}
          </div>
        </div>

      ) : isRestrictedSelection ? (

        /* =========================================
           RESTRICTED VIEW - a viewer without canViewTeamComm has a stale/foreign
           `selectedProducer` left over from somewhere else in the app (most commonly the
           Scoreboard's producer dropdown, which is gated by a completely different permission).
           This tab must never render another team member's salary/commission/itemized policy
           data for them just because that global selection happens to still point elsewhere -
           show ONLY this restricted state, never fall through to real numbers.
        ========================================= */
        <div className="bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-2xl p-12 text-center space-y-3 animate-in fade-in duration-300">
          <Lock className="mx-auto text-red-400" size={40} />
          <h3 className="text-xl font-bold text-red-700 dark:text-red-300">Access Restricted</h3>
          <p className="text-red-600 dark:text-red-400 max-w-md mx-auto font-medium">
            You don&apos;t have permission to view another team member&apos;s commission or salary data.
            Select &quot;My Personal Commission&quot; above, or ask an owner/manager for access.
          </p>
        </div>

      ) : (

        /* =========================================
           AGENT VIEW: GAMIFIED "MY MONEY" DASHBOARD
        ========================================= */
        <div className="space-y-6 animate-in fade-in duration-300">
          
          {/* UNLOCK BANNER */}
          {commissionData.isLocked ? (
            <div className="bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-xl p-4 flex items-center justify-center gap-2 text-red-700 dark:text-red-300 font-bold shadow-sm">
              <Lock size={18} /> Minimum commission thresholds not yet met. Keep pushing!
            </div>
          ) : (
            <div className="bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-xl p-4 flex items-center justify-center gap-2 text-emerald-700 dark:text-emerald-300 font-bold shadow-sm">
              <CheckCircle2 size={18} /> Commission Unlocked — All minimum targets met!
            </div>
          )}

          {/* TOP 4 MONEY CARDS */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-gray-100 dark:border-slate-800 border-l-4 border-l-gray-200 p-5 flex flex-col justify-center text-center">
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Base Salary</p>
              <p className="text-3xl font-black text-gray-900 dark:text-slate-100">${baseSalary.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mt-1">Fixed Monthly Pay</p>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-gray-100 dark:border-slate-800 border-l-4 border-l-emerald-400 p-5 flex flex-col justify-center text-center">
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Earned (Issued + Bonus)</p>
              <p className="text-3xl font-black text-emerald-600">${earnedCash.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mt-1">Secured Cash</p>
            </div>
            <div className="bg-white dark:bg-slate-900 rounded-xl shadow-sm border border-gray-100 dark:border-slate-800 border-l-4 border-l-blue-400 p-5 flex flex-col justify-center text-center">
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1">Pipeline (Unissued)</p>
              <p className="text-3xl font-black text-blue-600">${pipelineCash.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mt-1">{pendingLabel(commissionData.pendingApps || 0)}</p>
              {pendingExcludedNote(commissionData.pendingExcludedApps || 0)}
            </div>
            <div className="bg-[#111827] rounded-xl shadow-lg border border-gray-800 border-l-4 border-l-purple-500 p-5 flex flex-col justify-center text-center">
              <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Total Expected</p>
              <p className="text-4xl font-black text-purple-400">${totalExpected.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
              <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mt-1">Pre-Tax Total</p>
            </div>
          </div>

          <IpsCommissionsPanel mode="member" profile={profile} team={team} member={activeProfile} agencySettings={agencySettings} commissionMonth={commissionMonth} />

          {/* MIDDLE SECTION: BREAKDOWNS & SPIFFS */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* PREMIUM COMMISSION BREAKDOWN */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="p-5 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800/50">
                <h3 className="font-bold text-gray-900 dark:text-slate-100 text-sm tracking-wide">PREMIUM COMMISSION BREAKDOWN</h3>
                <p className="text-[10px] font-semibold text-gray-400 dark:text-slate-400 uppercase tracking-wider mt-0.5">Issued Only - Matches "Earned" Above</p>
              </div>
              <div className="p-4 space-y-2">
                {/* Life is split into its own Term/Whole rows (Granular Life Commissions) since each
                    now carries its own distinct rate - getLinePremium/getRateForLine both accept
                    these two virtual line keys directly (see their definitions above). */}
                {['Auto', 'Fire', 'Commercial', 'TermLife', 'WholeLife', 'HealthBase', 'HealthMedicare'].map(line => {
                  const prem = getLinePremium(line);
                  const rate = getRateForLine(line);
                  const isFlatLine = isLineFlat(line);
                  const appCount = getLineAppCount(line);
                  const payout = isFlatLine ? (appCount * rate) : (prem * (rate / 100));
                  return (
                    <div key={line} className="flex items-center justify-between p-3 rounded-xl hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors border border-transparent hover:border-gray-100 dark:hover:border-slate-800">
                      <div className="w-1/3">
                        <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-0.5">{lineDisplayName(line)}</p>
                        <p className="font-black text-gray-900 dark:text-slate-100">
                          {isFlatLine
                            ? `${appCount} ${appCount === 1 ? 'policy' : 'policies'}`
                            : `$${prem.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}`}
                        </p>
                      </div>
                      <div className="w-1/3 text-center border-l border-r border-gray-100 dark:border-slate-800">
                        <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-0.5">Rate</p>
                        <p className="font-black text-blue-600 dark:text-blue-400">
                          {isFlatLine ? `$${rate.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 2})}/app` : `${rate.toFixed(1)}%`}
                        </p>
                      </div>
                      <div className="w-1/3 text-right">
                        <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-0.5">Payout</p>
                        <p className="font-black text-emerald-600">${commissionData.isLocked ? 0 : payout.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 0})}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* RIGHT COLUMN: ACCELERATORS & SPIFFS */}
            <div className="space-y-6">
              
              {/* ACCELERATOR PERFORMANCE */}
              <div className="bg-blue-50/50 dark:bg-blue-500/10 rounded-2xl border border-blue-100 dark:border-blue-500/30 shadow-sm overflow-hidden">
                <div className="p-5 border-b border-blue-100/50 dark:border-blue-500/30 flex items-center gap-2">
                  <TrendingUp size={16} className="text-blue-600 dark:text-blue-400" />
                  <h3 className="font-bold text-blue-900 dark:text-blue-300 text-sm tracking-wide">ACCELERATOR PERFORMANCE</h3>
                </div>
                <div className="p-5">
                   {Object.keys(commissionData.appliedBumps || {}).length === 0 && Object.keys(commissionData.acceleratorBreakdown || {}).length === 0 ? (
                     <p className="text-sm text-blue-400 font-medium italic">No accelerators unlocked yet.</p>
                   ) : (
                     <div className="space-y-3">
                       {Object.entries(commissionData.appliedBumps || {}).map(([key, val]: [string, any]) => val > 0 && (
                         <div key={key} className="flex justify-between items-center bg-white dark:bg-slate-900 p-3 rounded-xl border border-blue-100 dark:border-blue-500/30 shadow-sm">
                           <span className="font-bold text-gray-700 dark:text-slate-200 text-sm capitalize">{key.replace('_', ' ')} Bump</span>
                           <span className="font-black text-blue-600 dark:text-blue-400">+{val}%</span>
                         </div>
                       ))}
                       {Object.entries(commissionData.acceleratorBreakdown || {}).map(([key, val]: [string, any]) => val > 0 && (
                         <div key={key} className="flex justify-between items-center bg-white dark:bg-slate-900 p-3 rounded-xl border border-blue-100 dark:border-blue-500/30 shadow-sm">
                           <span className="font-bold text-gray-700 dark:text-slate-200 text-sm capitalize">{key.replace('_', ' ')} Bonus</span>
                           <span className="font-black text-emerald-600">+{formatDollars(val)}</span>
                         </div>
                       ))}
                     </div>
                   )}
                </div>
              </div>

              {/* MANUAL SPIFFS & FLAT BONUSES */}
              <div className="bg-purple-50/30 dark:bg-purple-500/10 rounded-2xl border border-purple-100 dark:border-purple-500/30 shadow-sm overflow-hidden">
                <div className="p-5 border-b border-purple-100/50 dark:border-purple-500/30 flex items-center gap-2">
                  <CheckCircle2 size={16} className="text-purple-600 dark:text-purple-400" />
                  <h3 className="font-bold text-purple-900 dark:text-purple-300 text-sm tracking-wide">MANUAL SPIFFS & FLAT BONUSES</h3>
                </div>
                <div className="p-5 space-y-6">
                  
                  {/* AVAILABLE TO CLAIM */}
                  <div>
                    <p className="text-[10px] font-bold text-purple-800 dark:text-purple-300 uppercase tracking-wider mb-3">Available Spiffs</p>
                    <div className="grid grid-cols-2 gap-3">
                      {(commissionData.flatBonuses || []).map((bonus: any, idx: number) => {
                        const dateKey = `${idx}:${bonus.name}`;
                        const claimDate = spiffClaimDates[dateKey] || todayDateStr();
                        return (
                          <div
                            key={dateKey}
                            className="bg-white dark:bg-slate-900 border border-purple-100 dark:border-slate-800 p-3 rounded-xl shadow-sm flex flex-col gap-2 text-left"
                          >
                            <div>
                              <p className="font-bold text-gray-900 dark:text-slate-100 text-xs leading-tight">{bonus.name}</p>
                              <p className="font-black text-purple-600 dark:text-purple-400 text-sm mt-0.5">{formatDollars(bonus.amount)}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <input
                                type="date"
                                value={claimDate}
                                onChange={e => setSpiffClaimDates(prev => ({ ...prev, [dateKey]: e.target.value }))}
                                className="flex-1 min-w-0 p-1.5 text-xs font-bold rounded-lg border border-gray-200 bg-white text-gray-900 outline-none focus:ring-2 focus:ring-purple-500 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
                              />
                              <button
                                type="button"
                                onClick={() => openBonusModal({ name: bonus.name, amount: bonus.amount, loggedAt: claimDate })}
                                className="shrink-0 bg-purple-50 dark:bg-purple-500/10 text-purple-400 rounded-md p-1.5 hover:bg-purple-600 dark:hover:bg-purple-600 hover:text-white transition-colors"
                                aria-label={`Claim ${bonus.name}`}
                              >
                                <Plus size={16} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                      {(commissionData.flatBonuses || []).length === 0 && (
                        <p className="text-xs text-purple-400 font-medium italic col-span-2">No flat bonuses configured in this plan.</p>
                      )}
                    </div>
                  </div>

                  {/* CLAIMED LOG */}
                  <div>
                    <p className="text-[10px] font-bold text-purple-800 dark:text-purple-300 uppercase tracking-wider mb-3">Claimed & Earned Spiffs</p>
                    {manualBonuses.length === 0 ? (
                      <p className="text-xs text-purple-400 font-medium italic text-center py-4">No flat bonuses or spiffs claimed yet.</p>
                    ) : (
                      <div className="space-y-2 max-h-40 overflow-y-auto pr-2">
                        {manualBonuses.map((bonus: any) => (
                          <div key={bonus.id} className="flex justify-between items-center bg-white dark:bg-slate-900 p-2.5 rounded-xl border border-purple-100 dark:border-purple-500/30 shadow-sm">
                            <div>
                              <p className="font-bold text-gray-800 dark:text-slate-200 text-xs">
                                {bonus.bonus_name}
                                <ClaimedBonusDescription raw={bonus.client_description} agencyId={profile?.agency_id} />
                              </p>
                              <p className="text-[10px] text-gray-400 dark:text-slate-400">{new Date(bonus.logged_at).toLocaleDateString()}</p>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className={`font-black text-sm ${bonus.amount >= 0 ? 'text-emerald-600' : 'text-red-600 dark:text-red-400'}`}>
                                {bonus.amount >= 0 ? '+' : ''}${Number(bonus.amount).toLocaleString()}
                              </span>
                              {canViewTeamComm && (
                                <button onClick={() => deleteManualBonus(bonus.id)} className="text-purple-200 hover:text-red-500 transition-colors">
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {canViewTeamComm && (
                    <div className="flex gap-2 mt-4 pt-4 border-t border-purple-100 dark:border-purple-500/30">
                      <input type="text" placeholder="Custom Reason" value={newBonusName} onChange={e => setNewBonusName(e.target.value)} className="flex-1 p-2 bg-white border border-purple-200 rounded-lg outline-none focus:ring-2 focus:ring-purple-500 text-sm font-bold dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                      <input type="number" placeholder="$ Amt" value={newBonusAmount} onChange={e => setNewBonusAmount(e.target.value)} className="w-20 p-2 bg-white border border-purple-200 rounded-lg outline-none focus:ring-2 focus:ring-purple-500 text-sm font-bold dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                      <button 
                        onClick={() => {
                          if (newBonusName && newBonusAmount) {
                            addManualBonus(newBonusName, Number(newBonusAmount), undefined, todayDateStr());
                            setNewBonusName(""); setNewBonusAmount("");
                          }
                        }}
                        className="bg-purple-600 text-white px-3 py-2 rounded-lg font-bold hover:bg-purple-700 transition-colors shadow-sm text-sm"
                      >
                        Add
                      </button>
                    </div>
                  )}

                </div>
              </div>

            </div>
          </div>

          {/* PER-LINE ISSUED SUMMARY (commission is issued-date based; bound-only policies aren't on the statement) */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 mt-8">
            {(['Auto', 'Fire', 'Commercial', 'Life', 'Health'] as const).map(line => (
              <div key={line} className="bg-white dark:bg-slate-900 rounded-xl border border-gray-100 dark:border-slate-800 shadow-sm p-4">
                <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-3">Total {line}</p>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[9px] font-bold text-emerald-500 uppercase tracking-wider mb-0.5">Issued This Month</p>
                    <p className="text-xl font-black text-emerald-600">{lineBoundVsIssued[line].issued}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* ITEMIZED COMMISSION STATEMENT TABLE - All | Issued | Pending audit. Issued rows are this month's
              statement (Total Estimated Payout); Pending rows are still-bound policies priced at this month's
              rates but never paid until they issue. Status changes go through the Pipeline's updatePolicyStatus. */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden mt-6">
             <div className="p-6 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex flex-col md:flex-row md:items-center gap-4">
               <div className="flex items-center gap-3 flex-1">
                 <div className="p-2 bg-blue-100 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 rounded-lg"><ClipboardList size={20}/></div>
                 <div>
                   <h3 className="font-bold text-gray-900 dark:text-slate-100 text-lg tracking-tight">Itemized Commission Statement</h3>
                   <p className="text-xs text-gray-500 dark:text-slate-400">A transparent breakdown of exactly which customers are contributing to this check.</p>
                 </div>
               </div>
               <div className="text-left md:text-right">
                 <p className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Total Estimated Payout</p>
                 <p className={`text-2xl font-black ${commissionData.isLocked ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-300'}`}>
                   {commissionData.isLocked ? 'Locked' : `$${statementTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                 </p>
               </div>
               <DownloadPdfButton
                 label="Download Statement PDF"
                 title="Download this producer's itemized commission statement"
                 onExport={exportStatement}
               />
             </div>

             {/* ALL | ISSUED | PENDING */}
             <div className="px-6 py-4 border-b border-gray-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
               <div role="group" aria-label="Filter statement rows" className="inline-flex rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 p-1 self-start">
                 {STATEMENT_FILTERS.map(({ value, label }) => {
                   const active = statementFilter === value;
                   return (
                     <button
                       key={value}
                       type="button"
                       aria-pressed={active}
                       onClick={() => setStatementFilter(value)}
                       className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors inline-flex items-center gap-1.5 ${active ? 'bg-white dark:bg-slate-900 text-gray-900 dark:text-slate-100 shadow-sm' : 'text-gray-600 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200'}`}
                     >
                       {label}
                       <span className={`px-1.5 py-0.5 rounded-md text-[10px] font-black ${value === 'pending' ? 'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300' : value === 'issued' ? 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'bg-gray-200 dark:bg-slate-700 text-gray-700 dark:text-slate-200'}`}>{statement.totals[value].count}</span>
                     </button>
                   );
                 })}
               </div>
               <dl className="grid grid-cols-3 gap-4 text-right" aria-live="polite">
                 <div>
                   <dt className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Policies</dt>
                   <dd className="text-sm font-black text-gray-900 dark:text-slate-100">{statement.totals[statementFilter].count.toLocaleString()}</dd>
                 </div>
                 <div>
                   <dt className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Premium</dt>
                   <dd className="text-sm font-black text-gray-900 dark:text-slate-100">{fmtMoney(statement.totals[statementFilter].premium)}</dd>
                 </div>
                 <div>
                   <dt className="text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">{statementFilter === 'pending' ? 'Pending Comm.' : statementFilter === 'issued' ? 'Issued Comm.' : 'Issued + Pending'}</dt>
                   <dd className={`text-sm font-black ${statementFilter === 'pending' ? 'text-blue-700 dark:text-blue-300' : 'text-emerald-700 dark:text-emerald-300'}`}>{fmtMoney(statement.totals[statementFilter].commission)}</dd>
                 </div>
               </dl>
             </div>
             
             <div className="overflow-x-auto">
               <table className="w-full text-left border-collapse">
                 <thead>
                   <tr className="bg-gray-50 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-800">
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Date</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Identifier</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Line</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">Status</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider text-right">Premium</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider text-right">Rate</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider text-right">Estimated Payout</th>
                     <th className="p-4 text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider text-right">Actions</th>
                   </tr>
                 </thead>
                 <tbody>
                   {visibleStatementRows.length === 0 && (
                     <tr>
                       <td colSpan={8} className="p-8 text-center text-gray-400 dark:text-slate-400 font-medium">
                         {statementFilter === 'pending'
                           ? 'No policies awaiting issue.'
                           : statementFilter === 'issued'
                             ? 'No policies issued this month yet. Commission is paid in the month a policy is issued.'
                             : 'No issued or pending policies for this month yet.'}
                       </td>
                     </tr>
                   )}
                   {visibleStatementRows.map((row) => {
                     const pol: any = row.policy;
                     const isPending = row.state === 'pending';
                     const parentLine = getParentLine(pol.product_line);
                     // Matches calculatePolicyCommission's own sub-type resolution below so the
                     // displayed Rate always agrees with the displayed Estimated Payout $.
                     const lifeSubLine = parentLine === 'Life' ? (resolveLifeSubType(pol.product_line) === 'whole' ? 'WholeLife' : 'TermLife') : null;
                     const healthSubLine = parentLine === 'Health' ? (resolveHealthSubType(pol.product_line) === 'medicare' ? 'HealthMedicare' : 'HealthBase') : null;
                     const rate = lifeSubLine
                       ? getRateForLine(lifeSubLine)
                       : healthSubLine
                         ? getRateForLine(healthSubLine)
                         : getRateForLine(parentLine);
                     const isFlatRate = isLineFlat(lifeSubLine || healthSubLine || parentLine);
                     const isGhost = parentLine === 'Standalone';
                     const canEdit = !!updatePolicyStatus && canEditPolicyStatus(pol, profile, !!canManagePolicies);
                     const busy = statusBusyId === pol.id;
                     
                     return (
                       <tr key={pol.id} className={`border-b border-gray-100 dark:border-slate-800 transition-colors ${isPending ? 'bg-blue-50/40 dark:bg-blue-500/5 hover:bg-blue-50 dark:hover:bg-blue-500/10' : 'hover:bg-gray-50 dark:hover:bg-slate-800/50'}`}>
                         <td className="p-4 text-sm font-medium text-gray-500 dark:text-slate-400">
                           {row.date ? new Date(row.date).toLocaleDateString() : '—'}
                           <span className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-slate-400">{isPending ? 'Bound' : 'Issued'}</span>
                         </td>
                         <td className="p-4 text-sm font-bold text-gray-900 dark:text-slate-100"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                         <td className="p-4">
                           <span className="inline-flex items-center px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-wider bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-slate-300">
                             {pol.product_line} {isGhost && <span className="ml-1 opacity-50 text-[10px]">(0%)</span>}
                           </span>
                         </td>
                         <td className="p-4">
                           <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-1 rounded-md ${isPending ? 'bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-300' : 'bg-emerald-100 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300'}`}>
                             {isPending ? <Clock size={12}/> : <CheckCircle2 size={12}/>}
                             {isPending ? 'Pending' : 'Issued'}
                           </span>
                         </td>
                         <td className="p-4 text-sm font-bold text-gray-900 dark:text-slate-100 text-right">${row.premium.toLocaleString(undefined, {minimumFractionDigits: 2})}</td>
                         <td className="p-4 text-sm font-bold text-gray-500 dark:text-slate-400 text-right">{isFlatRate ? `$${rate.toLocaleString(undefined, {minimumFractionDigits: 0, maximumFractionDigits: 2})}/app` : `${rate.toFixed(1)}%`}</td>
                         <td className="p-4 text-sm font-black text-right">
                           {isPending ? (
                             <span className="text-blue-700 dark:text-blue-300" title="Priced at this month's rates; paid in the month it issues">{`$${row.commission.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`}<span className="block text-[10px] font-bold uppercase tracking-wider">pending</span></span>
                           ) : commissionData.isLocked ? (
                             <span className="text-red-400 flex items-center justify-end gap-1"><Lock size={12}/> Locked</span>
                           ) : (
                             <span className="text-emerald-600">{`+$${row.commission.toLocaleString(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2})}`}</span>
                           )}
                         </td>
                         <td className="p-4 text-right">
                           {!canEdit ? null : isPending ? (
                             issuingId === pol.id ? (
                               <div className="inline-flex items-center gap-1.5">
                                 <label className="sr-only" htmlFor={`issue-date-${pol.id}`}>Issue date</label>
                                 <input
                                   id={`issue-date-${pol.id}`}
                                   type="date"
                                   value={issueDate}
                                   max={todayDateStr()}
                                   onChange={e => setIssueDate(e.target.value)}
                                   className="p-1.5 text-xs font-bold rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-emerald-500"
                                 />
                                 <button type="button" disabled={busy || !issueDate} onClick={() => runPolicyStatus(pol, 'issued', { issuedOn: issueDate })} className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">{busy ? 'Saving…' : 'Confirm'}</button>
                                 <button type="button" disabled={busy} onClick={() => setIssuingId(null)} aria-label="Cancel" className="p-1.5 rounded-lg text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-700"><X size={14}/></button>
                               </div>
                             ) : (
                               <div className="inline-flex items-center gap-1.5">
                                 <button type="button" disabled={busy} onClick={() => { setIssuingId(pol.id); setIssueDate(todayDateStr()); }} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 disabled:opacity-50">Issued</button>
                                 <button type="button" disabled={busy} onClick={() => runPolicyStatus(pol, 'not_taken', { closedReason: 'withdrawn' })} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50">Withdrawn</button>
                                 <button type="button" disabled={busy} onClick={() => runPolicyStatus(pol, 'not_taken', { closedReason: 'declined' })} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-500/20 disabled:opacity-50">Declined</button>
                               </div>
                             )
                           ) : (
                             <button type="button" disabled={busy} onClick={() => runPolicyStatus(pol, 'bound')} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/20 disabled:opacity-50">{busy ? 'Saving…' : 'Revert to Pending'}</button>
                           )}
                         </td>
                       </tr>
                     );
                   })}
                 </tbody>
                 {visibleStatementRows.length > 0 && (
                   <tfoot>
                     {statementFilter !== 'pending' && statement.issued.length > 0 && (
                       <tr className="bg-gray-50 dark:bg-slate-800 border-t-2 border-gray-300 dark:border-slate-600">
                         <td colSpan={4} className="p-4 text-sm font-black text-gray-900 dark:text-slate-100 uppercase tracking-wider">Total Estimated Payout</td>
                         <td className="p-4 text-sm font-black text-gray-900 dark:text-slate-100 text-right">{fmtMoney2(statement.totals.issued.premium)}</td>
                         <td className="p-4" />
                         <td className="p-4 text-sm font-black text-right">
                           {commissionData.isLocked ? (
                             <span className="text-red-600 dark:text-red-400 inline-flex items-center justify-end gap-1"><Lock size={12}/> Locked</span>
                           ) : (
                             <span className="text-emerald-700 dark:text-emerald-300">{fmtMoney2(statementTotal)}</span>
                           )}
                         </td>
                         <td className="p-4" />
                       </tr>
                     )}
                     {statementFilter !== 'issued' && statement.pending.length > 0 && (
                       <tr className="bg-blue-50 dark:bg-blue-500/10 border-t border-blue-200 dark:border-blue-500/30">
                         <td colSpan={4} className="p-4 text-sm font-black text-blue-900 dark:text-blue-300 uppercase tracking-wider">Pending Subtotal <span className="normal-case font-semibold tracking-normal text-xs">(paid when issued)</span></td>
                         <td className="p-4 text-sm font-black text-blue-900 dark:text-blue-300 text-right">{fmtMoney2(statement.totals.pending.premium)}</td>
                         <td className="p-4" />
                         <td className="p-4 text-sm font-black text-blue-700 dark:text-blue-300 text-right">{fmtMoney2(statement.totals.pending.commission)}</td>
                         <td className="p-4" />
                       </tr>
                     )}
                   </tfoot>
                 )}
               </table>
             </div>
          </div>
        </div>
      )}

      {/* SPIFF CLAIM VERIFICATION MODAL */}
      {pendingBonus && (
        <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6 animate-in zoom-in-95 duration-200">
            <div className="flex items-start justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="bg-purple-50 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 p-2.5 rounded-xl"><Gift size={20} /></div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100">{pendingBonus.name}</h3>
                  <p className="text-sm font-black text-purple-600 dark:text-purple-400">{formatDollars(pendingBonus.amount)}</p>
                </div>
              </div>
              <button type="button" onClick={closeBonusModal} className="text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-300"><X size={20} /></button>
            </div>

            <form onSubmit={submitBonusClaim} className="space-y-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 dark:text-slate-200 mb-1">Reference / Description</label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={bonusDescription}
                  onChange={e => setBonusDescription(e.target.value)}
                  placeholder="e.g., Auto Cross-sell or Client Initials"
                  className="w-full p-3 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded-xl outline-none focus:ring-2 focus:ring-purple-600 dark:text-slate-100"
                />
                {bonusError && <p className="text-xs font-bold text-red-600 dark:text-red-400 mt-1.5">{bonusError}</p>}
              </div>

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={closeBonusModal} className="flex-1 py-3 px-4 bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 font-bold rounded-xl hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors">Cancel</button>
                <button type="submit" disabled={isSubmittingBonus || !bonusDescription.trim()} className="flex-1 py-3 px-4 bg-purple-600 text-white font-bold rounded-xl hover:bg-purple-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
                  {isSubmittingBonus ? 'Awarding...' : `Confirm & Award ${formatDollars(pendingBonus.amount)}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}