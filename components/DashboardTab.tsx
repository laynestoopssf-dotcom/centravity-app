import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Plus, Settings, Target, TrendingUp, TrendingDown, Calculator, PhoneCall, PhoneIncoming, ShieldCheck, DollarSign, Archive, Search, List, Calendar, FileText, BarChart3, Users, Sparkles, RefreshCw, ThumbsUp, ThumbsDown, ArrowUp, ArrowDown, ArrowUpDown, ChevronLeft, ChevronRight, ChevronDown, ExternalLink, MapPin, GraduationCap, Shuffle, MessageSquareHeart } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { supabase } from '../utils/supabase';
import { resolveParentLine } from '../utils/productLines';
import { isManagerLevelRole, isOwnerLevelRole } from '../utils/roles';
import { resolveDateRange, DATE_RANGE_OPTIONS, type DateRangeKey } from '../utils/dateRanges';
import DashboardMetrics from './dashboard/DashboardMetrics';
import SummitPack from './dashboard/SummitPack';
import { memberName } from '../utils/peerLogging';
import { hashSearchIdentifier } from '../utils/crypto';
import { getCachedIdentifier, cacheIdentifier } from '../utils/identifierCache';
import IdentifierChip from './ui/IdentifierChip';
import FormattedNumberInput from './ui/FormattedNumberInput';
import ProfileAvatar from './ui/ProfileAvatar';
import DashboardSetupWidget from './DashboardSetupWidget';
import RetentionLoggingWidget from './RetentionLoggingWidget';
import RetentionMetricsTile from './dashboard/RetentionMetricsTile';
import OriginSelect from './ui/OriginSelect';
import ContactMethodPills from './ui/ContactMethodPills';
import { visibleOwnerRows } from '../utils/ownerVisibility';
import { normalizeContactMethod, type ContactMethod } from '../utils/contactMethod';
import type { QuoteOrigin } from '../utils/quoteOrigin';
import { formatConversionPct } from '../utils/ratioMath';
import { CONVO_GUIDANCE } from '../utils/funnelCopy';

/** Sort-key helper only now - actual on-screen rendering goes through <IdentifierChip> instead, which keeps the plaintext out of the DOM by default (see components/ui/IdentifierChip.tsx). */
const displayIdentifier = (policyId: string, hash?: string | null) => getCachedIdentifier(policyId, hash) || '—';

const ROSTER_LINE_KEYS = ['Auto', 'Fire', 'Life', 'Health', 'Commercial'] as const;

export default function DashboardTab({ 
  profile, team, archivedTeam, stats, chartData, pipeline, commissionData, teamCommissions, dailyQuoteRate, dailyCloseRate, monthQuoteRate, monthCloseRate, whatIfCommission, setWhatIfCommission, reqTouches, reqQuotes, reqApps, whatIfLoading, logTouchpoint, logInboundCall, logContact, openLogModal, openBackdateModal, openPivotModal, openReviewModal, updatePolicyStatus, selectedProducer, setSelectedProducer, agencySettings, agencyStats,
  offices, selectedOffice, setSelectedOffice, customTargets, onSendToSparring,
  peerCreditOptions, logForUserId, setLogForUserId
}: any) {
  const [editingPolicyId, setEditingPolicyId] = useState<string | null>(null);
  const [editPremium, setEditPremium] = useState<string>("");
  // Origin (Call / Text / Inbound-Other) for a quoted -> bound/issued conversion done inline from the
  // pipeline row. Required there (see the Save Bound / Save Issued buttons) - this path bypasses
  // LogActivityModal, which collects the same field for new Bound entries.
  const [editOrigin, setEditOrigin] = useState<QuoteOrigin | "">("");
  const [editContact, setEditContact] = useState<ContactMethod | null>(null);
  const [editContactTouched, setEditContactTouched] = useState(false);
  // Inline "why didn't they buy" prompt shown only for the quoted -> not_sold transition, mirroring
  // the existing editingPolicyId/editPremium pattern used for bound/issued's final-premium prompt.
  const [notSoldPolicyId, setNotSoldPolicyId] = useState<string | null>(null);
  const [notSoldNotes, setNotSoldNotes] = useState<string>("");

  // "Log Activity" split-button menu (Inbound/Call/Text/Quote/Bound) - a single
  // prominent entry point that surfaces all four logging actions the tile
  // grid below already supports, so it can sit right next to "Log Past Data"
  // as an equally-visible pair instead of that being the only thing calling
  // attention to itself up here.
  const [showLogMenu, setShowLogMenu] = useState(false);
  const logMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showLogMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (logMenuRef.current && !logMenuRef.current.contains(e.target as Node)) setShowLogMenu(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showLogMenu]);

  const [showArchive, setShowArchive] = useState(false);
  const [archiveSearch, setArchiveSearch] = useState("");
  const [activeSearch, setActiveSearch] = useState("");
  const [timeframe, setTimeframe] = useState<'daily'|'weekly'|'monthly'>('daily');

  // "Send to Coaching" (Coaching Suite Feature 2 - Missed Opportunities (formerly Deal Autopsies), components/CoachingTab.tsx).
  // Tracks which policy_ids already have a deal_autopsies row so the button can flip to a
  // disabled "Sent" state, both right after clicking it and on reload. Table-not-exists (the
  // migration hasn't been applied yet) degrades to "button always available, insert just fails
  // with a friendly message" rather than crashing the whole Active Pipeline table.
  const [coachingFlaggedIds, setCoachingFlaggedIds] = useState<Set<string>>(new Set());
  const [sendingToCoachingId, setSendingToCoachingId] = useState<string | null>(null);
  const [coachingErrorMsg, setCoachingErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!profile?.agency_id) return;
    let mounted = true;
    supabase.from('deal_autopsies').select('policy_id').eq('agency_id', profile.agency_id).then(({ data, error }: any) => {
      if (!mounted) return;
      if (error) {
        if (error.code !== '42P01') console.error('[DashboardTab] deal_autopsies lookup failed', error);
        return;
      }
      setCoachingFlaggedIds(new Set((data || []).map((r: any) => r.policy_id)));
    });
    return () => { mounted = false; };
  }, [profile?.agency_id]);

  const sendToCoaching = async (pol: any) => {
    if (!profile?.agency_id || coachingFlaggedIds.has(pol.id) || sendingToCoachingId) return;
    setSendingToCoachingId(pol.id);
    setCoachingErrorMsg(null);
    const { error } = await supabase.from('deal_autopsies').insert({
      agency_id: profile.agency_id,
      policy_id: pol.id,
      producer_id: pol.user_id,
    });
    setSendingToCoachingId(null);
    if (error) {
      // 23505 = unique violation on the "one open autopsy per policy" index - it's already
      // tagged (maybe by a teammate a moment ago), so just reflect that instead of erroring.
      if (error.code === '23505') {
        setCoachingFlaggedIds((prev) => new Set(prev).add(pol.id));
        return;
      }
      console.error('[DashboardTab] sendToCoaching failed', error);
      setCoachingErrorMsg(
        error.code === '42P01'
          ? "Coaching module isn't set up yet — ask your admin to run the latest database migration."
          : 'Failed to send this deal to Coaching. Please try again.'
      );
      return;
    }
    setCoachingFlaggedIds((prev) => new Set(prev).add(pol.id));
  };

  // For a `not_sold` deal specifically, "Send to Coaching" does BOTH of its jobs at once: tag it
  // in deal_autopsies like always (above) AND jump the producer straight into a live Sparring
  // Ring session seeded with this exact deal's product line / premium / notes (see
  // sendNotSoldDealToSparring in app/dashboard/page.tsx and the seedContext prop threaded through
  // CoachingTab -> SparringRing) so they can practice the objection immediately, while it's fresh.
  // Guards the deal_autopsies insert on NOT already being flagged (it may well already be - e.g.
  // this exact deal was tagged earlier while it was still `quoted`) so this never double-inserts
  // into the one-open-autopsy-per-policy unique index; the Sparring hand-off fires regardless.
  const handleSendToCoaching = (pol: any) => {
    if (!coachingFlaggedIds.has(pol.id)) sendToCoaching(pol);
    if (pol.status === 'not_sold') onSendToSparring?.(pol);
  };

  // Identifiers are blind-indexed server-side (see utils/crypto.ts - the pepper never reaches
  // this browser), so there's no way to ask the DB for a raw substring match. Two blind indexes
  // back this instead: an exact whole-string hash (client_identifier_hash) AND a set of hashed
  // 3-character "trigrams" (client_identifier_trigrams - see
  // supabase/migrations/20260827030000_add_blind_trigram_search.sql) that DOES support real
  // partial/"contains" matching via array-subset comparison, for rows logged after that
  // migration shipped. hashSearchIdentifier() returns both in one round trip. The search term is
  // re-hashed on a short debounce rather than on every keystroke, both to avoid firing an RPC per
  // character and because a half-typed term can't match anything server-side anyway. To keep the
  // common case (searching your own recently-logged pipeline) feeling instant, the filters below
  // ALSO substring-match against this browser's local identifierCache label (see
  // utils/identifierCache.ts) wherever one exists, before ever needing a server round trip.
  const [activeSearchHash, setActiveSearchHash] = useState<string | null>(null);
  const [archiveSearchHash, setArchiveSearchHash] = useState<string | null>(null);
  const [activeSearchTrigrams, setActiveSearchTrigrams] = useState<string[] | null>(null);
  const [archiveSearchTrigrams, setArchiveSearchTrigrams] = useState<string[] | null>(null);
  useEffect(() => {
    const term = showArchive ? archiveSearch : activeSearch;
    const setHash = showArchive ? setArchiveSearchHash : setActiveSearchHash;
    const setTrigrams = showArchive ? setArchiveSearchTrigrams : setActiveSearchTrigrams;
    // Reset immediately (not just when the term goes blank) so a hash resolved for the PREVIOUS
    // keystroke's term can never linger and get compared against the NEW term during the 200ms
    // debounce window below - that stale-hash race could otherwise flash in a match that has
    // nothing to do with what's currently typed.
    setHash(null);
    setTrigrams(null);
    if (!term) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      // Hashing is now a network round trip (RPC), so a slower-to-resolve call for an earlier
      // keystroke could otherwise land AFTER a faster one for a later keystroke and clobber it
      // with stale results - `cancelled` guards against that out-of-order resolution.
      hashSearchIdentifier(term).then(({ hash, trigrams }) => {
        if (cancelled) return;
        setHash(hash);
        setTrigrams(trigrams);
      });
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [activeSearch, archiveSearch, showArchive]);

  // "Enable View Action": once a search term resolves to an EXACT whole-string hash match, this
  // browser now KNOWS the complete plaintext for every row sharing that hash - including a team
  // member's policy this browser never typed the identifier for itself (e.g. an owner searching a
  // teammate's customer). Without this, <IdentifierChip> would keep rendering a bare, iconless
  // "-" for those rows forever (its reveal/eye button only appears once something is cached - see
  // components/ui/IdentifierChip.tsx), even though the searcher just proved they know exactly who
  // that row belongs to. Caching it here is what makes the eye icon (and the reveal it unlocks)
  // actually show up on matched search results.
  //
  // Deliberately NOT done for a TRIGRAM-only match (see matchesIdentifierSearch below) - a
  // trigram match only proves the typed term is a SUBSTRING of the real identifier, not the whole
  // thing, so caching the typed term itself as "the" plaintext would show a truncated/wrong label
  // instead of the real one. Those rows still show up in the filtered results (proving the match
  // exists), just without a reveal button until someone types/knows the exact full identifier.
  useEffect(() => {
    const term = activeSearch.trim();
    if (!activeSearchHash || !term) return;
    (pipeline || []).forEach((p: any) => {
      if (p.client_identifier_hash === activeSearchHash) cacheIdentifier(p.id, term, activeSearchHash);
    });
  }, [activeSearchHash, activeSearch, pipeline]);

  useEffect(() => {
    const term = archiveSearch.trim();
    if (!archiveSearchHash || !term) return;
    (pipeline || []).forEach((p: any) => {
      if (p.client_identifier_hash === archiveSearchHash) cacheIdentifier(p.id, term, archiveSearchHash);
    });
  }, [archiveSearchHash, archiveSearch, pipeline]);

  // Pipeline table sorting + pagination (Category 1: Scoreboard Table upgrades)
  const [sortConfig, setSortConfig] = useState<{ key: string; direction: 'asc' | 'desc' }>({ key: 'logged_at', direction: 'desc' });
  const [currentPage, setCurrentPage] = useState(1);
  const PIPELINE_PAGE_SIZE = 10;

  // Active Pipeline date range + team filter. `pipeline` itself is already scoped server-side
  // by the global Scoreboard producer selection (see fetchPipeline's `scopedUserId` in
  // app/dashboard/page.tsx), but that global selector drives RBAC-sensitive data elsewhere on
  // the dashboard (Commissions, What-If, etc.) - see the Commission Data Leak fix. This filter
  // is intentionally local/client-side only, so an Owner/Manager can narrow the Active Pipeline
  // table down to one producer without touching that global state or its RBAC implications.
  // Defaults to "This month" rather than any single-day option so the table isn't emptied out
  // on first load - open deals routinely sit in the pipeline for weeks.
  const [pipelineDateFilter, setPipelineDateFilter] = useState<DateRangeKey>('thisMonth');
  const [pipelineCustomStart, setPipelineCustomStart] = useState("");
  const [pipelineCustomEnd, setPipelineCustomEnd] = useState("");
  const [pipelineProducerFilter, setPipelineProducerFilter] = useState("all");
  // Declared up here (alongside the other hooks, before the `if (!profile) return null` guard
  // below) rather than down next to where it's consumed - React Hooks must run unconditionally
  // in the same order every render, and that early return would otherwise make this hook
  // conditional.
  const pipelineDateRange = useMemo(
    () => resolveDateRange(pipelineDateFilter, pipelineCustomStart, pipelineCustomEnd),
    [pipelineDateFilter, pipelineCustomStart, pipelineCustomEnd]
  );

  const requestSort = (key: string) => {
    setCurrentPage(1);
    setSortConfig(prev => prev.key === key ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' } : { key, direction: 'asc' });
  };

  const SortIcon = ({ column }: { column: string }) => {
    if (sortConfig.key !== column) return <ArrowUpDown size={11} className="inline ml-1 text-gray-300" />;
    return sortConfig.direction === 'asc' ? <ArrowUp size={11} className="inline ml-1 text-blue-500" /> : <ArrowDown size={11} className="inline ml-1 text-blue-500" />;
  };

  // Fallback state just in case parent doesn't pass selectedOffice yet
  const [localOffice, setLocalOffice] = useState<string>('all');
  const activeOfficeVal = selectedOffice !== undefined ? selectedOffice : localOffice;
  const updateOffice = setSelectedOffice || setLocalOffice;

  // Owner/Admin summary cards (DashboardMetrics) — no dedicated "monthly premium
  // goal" column exists anywhere in the schema, so this mirrors the exact same
  // annual/12 derivation MyPerformanceTab already uses for its agency-view
  // pacing target, respecting the same office filter as the rest of this tab.
  const monthlyPremiumGoal = useMemo(() => {
    if (!offices || offices.length === 0) return 0;
    if (activeOfficeVal !== 'all') {
      const office = offices.find((o: any) => o.id === activeOfficeVal);
      return Math.round((Number(office?.annual_target_premium) || 0) / 12);
    }
    const total = offices.reduce((sum: number, o: any) => sum + (Number(o.annual_target_premium) || 0), 0);
    return Math.round(total / 12);
  }, [offices, activeOfficeVal]);

  // teamCommissions (app/dashboard/page.tsx) is only ever populated for the
  // "All" team view — a per-member map of the same comp-plan math
  // CommissionTab already renders per person. Summed here for the top-level
  // card; falls back to this one profile's own commissionData.total when a
  // single producer is selected (or teamCommissions hasn't resolved yet) so
  // the card never silently shows $0 for someone with real numbers.
  // Owner/admin production skews a "team" average - it's tracked in its own Owner Production
  // bucket instead (estimatedOwnerCommission just below, with matching splits in
  // CommissionTab.tsx and the roster/leaderboards in app/dashboard/page.tsx) rather than being
  // blended into this "Team Commissions" total.
  // BUGFIX: in the fallback (single-producer) branch below, commissionData.total belongs to
  // whichever producer is actually selected via `selectedProducer` (app/dashboard/page.tsx's
  // commissionData useMemo keys off `selectedProducer === 'all' ? profile.id : selectedProducer`)
  // - NOT necessarily the logged-in viewer. The old code branched on `profile?.role` (the
  // viewer's own role), so an owner/admin viewer selecting a specific producer from the dropdown
  // would see that producer's own commission mislabeled as "+ $X Owner (tracked separately)",
  // changing every time a different team member was selected. `fallbackTargetRole` resolves the
  // role of whoever commissionData actually represents, so the Team/Owner split is correct
  // regardless of who's logged in or who they're viewing.
  const fallbackTargetRole = selectedProducer === 'all'
    ? profile?.role
    : (team || []).find((t: any) => t.id === selectedProducer)?.role;

  const estimatedTeamCommission = useMemo(() => {
    if (teamCommissions) {
      return Object.entries(teamCommissions).reduce((sum: number, [memberId, m]: [string, any]) => {
        const member = (team || []).find((t: any) => t.id === memberId);
        if (member && isOwnerLevelRole(member.role)) return sum;
        return sum + (Number(m?.total) || 0);
      }, 0);
    }
    return isOwnerLevelRole(fallbackTargetRole) ? 0 : (Number(commissionData?.total) || 0);
  }, [teamCommissions, commissionData, team, profile, selectedProducer, fallbackTargetRole]);

  const estimatedOwnerCommission = useMemo(() => {
    if (teamCommissions) {
      return Object.entries(teamCommissions).reduce((sum: number, [memberId, m]: [string, any]) => {
        const member = (team || []).find((t: any) => t.id === memberId);
        if (member && isOwnerLevelRole(member.role)) return sum + (Number(m?.total) || 0);
        return sum;
      }, 0);
    }
    return isOwnerLevelRole(fallbackTargetRole) ? (Number(commissionData?.total) || 0) : 0;
  }, [teamCommissions, commissionData, team, profile, selectedProducer, fallbackTargetRole]);

  // Production Roster: groups the selected date window's bound/issued policies by team member,
  // so managers can see exactly who wrote what without leaving the main dashboard.
  const [expandedRosterUserId, setExpandedRosterUserId] = useState<string | null>(null);

  // Time filter for the roster below - deliberately its OWN dedicated Supabase query (not a
  // client-side filter over the `pipeline` prop, which is capped at 500 rows ordered by
  // logged_at and would silently drop an older quote that just bound today in a busy agency)
  // so switching Today/This Week/Last Week/Current Month always reflects the FULL set of
  // bound/issued policies for that window.
  const ROSTER_TIMEFRAMES = ['today', 'week', 'lastWeek', 'month'] as const;
  type RosterTimeframe = typeof ROSTER_TIMEFRAMES[number];
  const ROSTER_TIMEFRAME_LABELS: Record<RosterTimeframe, string> = {
    today: "Today's Production", week: "This Week's Production", lastWeek: "Last Week's Production", month: "This Month's Production",
  };
  const [rosterTimeframe, setRosterTimeframe] = useState<RosterTimeframe>('today');
  const [rosterPolicies, setRosterPolicies] = useState<any[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);

  useEffect(() => {
    if (!profile?.agency_id) return;
    let cancelled = false;

    (async () => {
      setRosterLoading(true);
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const startOfTomorrow = new Date(startOfToday); startOfTomorrow.setDate(startOfTomorrow.getDate() + 1);

      // Same Monday-start week convention as fetchDashboardData in app/dashboard/page.tsx.
      const dow = now.getDay();
      const diffToMonday = now.getDate() - dow + (dow === 0 ? -6 : 1);
      const thisMonday = new Date(now.getFullYear(), now.getMonth(), diffToMonday);
      const lastMonday = new Date(thisMonday); lastMonday.setDate(thisMonday.getDate() - 7);
      const nextMonday = new Date(thisMonday); nextMonday.setDate(thisMonday.getDate() + 7);

      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const startOfNextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);

      let rangeStart: Date, rangeEnd: Date;
      switch (rosterTimeframe) {
        case 'week': rangeStart = thisMonday; rangeEnd = nextMonday; break;
        case 'lastWeek': rangeStart = lastMonday; rangeEnd = thisMonday; break;
        case 'month': rangeStart = startOfMonth; rangeEnd = startOfNextMonth; break;
        default: rangeStart = startOfToday; rangeEnd = startOfTomorrow;
      }

      // Cast a wider SQL net (a policy can sit quoted for weeks before binding inside the
      // selected window), then filter to the EXACT boundDate (bound_at -> written_at ->
      // logged_at fallback, same as fetchDashboardData) client-side.
      const fetchFloor = new Date(rangeStart);
      fetchFloor.setDate(fetchFloor.getDate() - 60);

      const officeMemberIds = activeOfficeVal !== 'all' ? (team || []).filter((t: any) => t.office_id === activeOfficeVal).map((t: any) => t.id) : null;

      let query = supabase.from('policies')
        .select('id, user_id, office_id, status, premium_amount, product_line, logged_at, written_at, bound_at')
        .eq('agency_id', profile.agency_id)
        .in('status', ['bound', 'issued'])
        .gte('logged_at', fetchFloor.toISOString())
        .limit(20000);
      if (selectedProducer && selectedProducer !== 'all') query = query.eq('user_id', selectedProducer);
      if (officeMemberIds) query = query.in('user_id', officeMemberIds);

      const { data, error } = await query;
      if (cancelled) return;
      if (error) {
        console.error('[DashboardTab] production roster fetch failed', error);
        setRosterPolicies([]);
      } else {
        const inRange = (p: any) => {
          const d = new Date(p.bound_at || p.written_at || p.logged_at);
          return d >= rangeStart && d < rangeEnd;
        };
        setRosterPolicies((data || []).filter(inRange));
      }
      setRosterLoading(false);
    })();

    return () => { cancelled = true; };
    // `pipeline` is included purely as a "something just changed" signal (page.tsx re-fetches
    // it after every log/status-update action) so newly logged production shows up here too,
    // without needing a duplicate refetch call wired through every one of its call sites.
  }, [rosterTimeframe, profile?.agency_id, selectedProducer, activeOfficeVal, team, pipeline]);

  const productionRoster = useMemo(() => {
    const byUser = new Map<string, any>();
    (rosterPolicies || []).forEach((p: any) => {
      const uid = p.user_id;
      if (!byUser.has(uid)) {
        const member = (team || []).find((t: any) => t.id === uid);
        byUser.set(uid, {
          userId: uid,
          name: member ? `${member.first_name} ${member.last_name}` : 'Unknown Producer',
          avatarUrl: member?.avatar_url || null,
          role: member?.role || null,
          apps: 0,
          premium: 0,
          counts: { Auto: 0, Fire: 0, Life: 0, Health: 0, Commercial: 0 },
          policies: [] as any[],
        });
      }
      const entry = byUser.get(uid);
      entry.apps += 1;
      entry.premium += Number(p.premium_amount) || 0;
      const parentLine = resolveParentLine(p.product_line, agencySettings?.custom_product_lines || []);
      if (ROSTER_LINE_KEYS.includes(parentLine as any)) entry.counts[parentLine as keyof typeof entry.counts] += 1;
      entry.policies.push(p);
    });

    return Array.from(byUser.values()).sort((a, b) => b.apps - a.apps);
  }, [rosterPolicies, team, agencySettings]);

  // Owner/admin production still counts toward macro agency revenue (rosterPolicies/agencyStats
  // are policy-driven, not role-filtered) but is pulled out of this ranked roster into its own
  // "Owner Production" callout so it doesn't read as just another (often outlier) row in a
  // producer leaderboard.
  const ownerProductionRows = useMemo(
    () => visibleOwnerRows(productionRoster.filter((r: any) => isOwnerLevelRole(r.role)), agencySettings, profile?.role),
    [productionRoster, agencySettings, profile?.role]
  );
  const producerProductionRows = useMemo(() => productionRoster.filter((r: any) => !isOwnerLevelRole(r.role)), [productionRoster]);

  if (!profile) return null;

  const handleStatusUpdate = (id: string, newStatus: string, currentPremium: number) => {
    if (newStatus === 'bound' || newStatus === 'issued') {
      setEditingPolicyId(id);
      setEditPremium(currentPremium.toString());
      setEditOrigin("");
      setEditContact(normalizeContactMethod(pipeline?.find((p: any) => p.id === id)?.contact_method));
      setEditContactTouched(false);
    } else if (newStatus === 'not_sold') {
      setNotSoldPolicyId(id);
      setNotSoldNotes("");
    } else {
      updatePolicyStatus(id, newStatus);
    }
  };

  const submitNotSoldUpdate = (id: string) => {
    updatePolicyStatus(id, 'not_sold', undefined, notSoldNotes.trim());
    setNotSoldPolicyId(null);
    setNotSoldNotes("");
  };

  const submitStatusUpdate = (id: string, newStatus: string, requiresOrigin: boolean) => {
    if (requiresOrigin && !editOrigin) return;
    // Untouched = the quote's saved contact method stays on the row (carry-forward).
    updatePolicyStatus(id, newStatus, Number(editPremium), undefined, requiresOrigin ? editOrigin : undefined, editContactTouched ? editContact : undefined);
    setEditingPolicyId(null);
  };

  // Pipeline Attribution: resolves whichever team member wrote/owns a policy, so the Active
  // Pipeline / Archive table can render a Team Member column instead of leaving it implicit.
  // Falls back to `archivedTeam` (a producer who's since been archived/removed still wrote real
  // historical production) before giving up with "Unknown Producer".
  const nameForUser = (userId: string): string => {
    const member = (team || []).find((t: any) => t.id === userId) || (archivedTeam || []).find((t: any) => t.id === userId);
    return member ? `${member.first_name} ${member.last_name}` : 'Unknown Producer';
  };

  // Shared by both filters below: matches if the exact server-computed hash lines up, OR every
  // one of the search term's own trigram hashes is present in the row's client_identifier_trigrams
  // (a real partial/"contains" match, for rows logged since the trigram migration - see
  // supabase/migrations/20260827030000_add_blind_trigram_search.sql), OR this browser's own local
  // cache resolves a plaintext label for the row that substring-matches the typed term (see the
  // identifierCache note above), OR the term substring-matches the product line or the assigned
  // team member's name.
  const matchesIdentifierSearch = (p: any, rawTerm: string, hash: string | null, trigrams: string[] | null) => {
    // Trimmed so a stray leading/trailing space (the RPC already trims server-side before
    // hashing - see utils/crypto.ts - but the client-side cachedLabel/product_line/name
    // fallbacks below never went through that normalization) doesn't silently break every
    // match path except the exact-hash one.
    const term = rawTerm.trim();
    if (!term) return true;
    if (hash !== null && p.client_identifier_hash === hash) return true;
    if (trigrams && trigrams.length > 0 && Array.isArray(p.client_identifier_trigrams) && p.client_identifier_trigrams.length > 0) {
      const rowTrigrams = new Set<string>(p.client_identifier_trigrams);
      if (trigrams.every((t) => rowTrigrams.has(t))) return true;
    }
    const cachedLabel = getCachedIdentifier(p.id, p.client_identifier_hash);
    if (cachedLabel && cachedLabel.toLowerCase().includes(term)) return true;
    if ((p.product_line || '').toLowerCase().includes(term)) return true;
    return nameForUser(p.user_id).toLowerCase().includes(term);
  };

  // BUG FIX (audit finding): 'not_sold' is a terminal outcome exactly like 'issued'/'not_taken' -
  // the deal is closed, one way or the other, and it doesn't belong cluttering the "still in
  // play" Active view. It used to be fetched by fetchPipeline's archive query (matches
  // `not.status.in.(quoted,bound)`) but wasn't listed in EITHER filter's status check below, so it
  // fell through the first `if` in activePipeline (neither 'issued' nor 'not_taken', so not
  // excluded) and rendered as if it were still an open, working deal - the opposite failure mode
  // from a policy going missing, but the same root cause: a status this app already understands
  // (see the `Policy` status union in app/dashboard/page.tsx) not being accounted for consistently
  // across every filter that branches on it.
  const TERMINAL_STATUSES = ['issued', 'not_taken', 'not_sold'];

  // Date-range + team-member filter for the Active Pipeline/Archive table below (pipelineDateRange
  // itself is declared as a hook above, before the `if (!profile) return null` guard). Uses the
  // same bound_at||written_at||logged_at "effective date" convention as the Data Ledger (see
  // components/LedgerTab.tsx / fetchLedgerData's `effectiveDate` helper) so a deal that moved
  // past 'quoted' is windowed by when it actually happened, not by whenever the row was first
  // logged. `end === null` means the range is still open-ended (through right now).
  const pipelineEffectiveDate = (p: any) => new Date(p.bound_at || p.written_at || p.logged_at);
  const matchesPipelineFilters = (p: any) => {
    if (pipelineProducerFilter !== 'all' && p.user_id !== pipelineProducerFilter) return false;
    const d = pipelineEffectiveDate(p);
    if (d < pipelineDateRange.start) return false;
    if (pipelineDateRange.end && d > pipelineDateRange.end) return false;
    return true;
  };

  const activePipeline = (pipeline || []).filter((p: any) => {
    // "Not Taken / Rejected / Declined by UW" and "Not Sold" are terminal outcomes like Issued -
    // they belong in the Archive, not the working pipeline, so they don't clutter the list of
    // policies still in play.
    if (TERMINAL_STATUSES.includes(p.status)) return false;
    if (p.product_line === 'Complex Resolution') {
       const logDate = new Date(p.logged_at);
       const today = new Date();
       if (logDate.toDateString() !== today.toDateString()) return false;
    }
    if (!matchesPipelineFilters(p)) return false;
    if (activeSearch) {
      return matchesIdentifierSearch(p, activeSearch.toLowerCase(), activeSearchHash, activeSearchTrigrams);
    }
    return true;
  });

  const archivedPipeline = (pipeline || []).filter((p: any) => {
    if (!TERMINAL_STATUSES.includes(p.status) && p.product_line !== 'Complex Resolution') return false;
    
    if (p.product_line === 'Complex Resolution') {
       const logDate = new Date(p.logged_at);
       const today = new Date();
       if (logDate.toDateString() === today.toDateString()) return false;
    }
    if (!matchesPipelineFilters(p)) return false;

    if (archiveSearch) {
      return matchesIdentifierSearch(p, archiveSearch.toLowerCase(), archiveSearchHash, archiveSearchTrigrams);
    }
    return true;
  });

  const sortPipelineRows = (rows: any[]) => {
    return [...rows].sort((a, b) => {
      let aVal: any, bVal: any;
      switch (sortConfig.key) {
        // Best-effort: sorts by whatever readable label this browser can resolve locally
        // (see displayIdentifier above) - there is no plaintext name left to sort by otherwise.
        case 'identifier': aVal = displayIdentifier(a.id, a.client_identifier_hash).toLowerCase(); bVal = displayIdentifier(b.id, b.client_identifier_hash).toLowerCase(); break;
        case 'producer': aVal = nameForUser(a.user_id).toLowerCase(); bVal = nameForUser(b.user_id).toLowerCase(); break;
        case 'product_line': aVal = (a.product_line || '').toLowerCase(); bVal = (b.product_line || '').toLowerCase(); break;
        case 'premium_amount': aVal = Number(a.premium_amount) || 0; bVal = Number(b.premium_amount) || 0; break;
        case 'status': aVal = a.status || ''; bVal = b.status || ''; break;
        default: aVal = new Date(a.logged_at).getTime(); bVal = new Date(b.logged_at).getTime();
      }
      if (aVal < bVal) return sortConfig.direction === 'asc' ? -1 : 1;
      if (aVal > bVal) return sortConfig.direction === 'asc' ? 1 : -1;
      return 0;
    });
  };

  const sortedPipelineRows = sortPipelineRows(showArchive ? archivedPipeline : activePipeline);
  const totalPipelinePages = Math.max(1, Math.ceil(sortedPipelineRows.length / PIPELINE_PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPipelinePages);
  const paginatedPipelineRows = sortedPipelineRows.slice((safePage - 1) * PIPELINE_PAGE_SIZE, safePage * PIPELINE_PAGE_SIZE);

  const getPipelinePageNumbers = () => {
    const pages: (number | string)[] = [];
    for (let p = 1; p <= totalPipelinePages; p++) {
      if (p === 1 || p === totalPipelinePages || Math.abs(p - safePage) <= 1) pages.push(p);
      else if (pages[pages.length - 1] !== '...') pages.push('...');
    }
    return pages;
  };

  // DYNAMIC AGGREGATION: Now respects the Office Filter!
  const activeProfile = React.useMemo(() => {
    if (selectedProducer !== 'all') {
      return team?.find((t: any) => t.id === selectedProducer) || profile;
    }
    
    // Filter out service staff AND filter by active office selection
    const productionTeam = team?.filter((t: any) => {
      if (t.role === 'service') return false;
      if (activeOfficeVal !== 'all' && t.office_id !== activeOfficeVal) return false;
      return true;
    }) || [];

    const teamSum = productionTeam.reduce((acc: any, curr: any) => ({
      daily_target_touchpoints: acc.daily_target_touchpoints + (Number(curr.daily_target_touchpoints) || 0),
      daily_target_quotes: acc.daily_target_quotes + (Number(curr.daily_target_quotes) || 0),
      daily_target_bound: acc.daily_target_bound + (Number(curr.daily_target_bound) || 0),
      weekly_target_touchpoints: acc.weekly_target_touchpoints + (Number(curr.weekly_target_touchpoints) || 0),
      weekly_target_quotes: acc.weekly_target_quotes + (Number(curr.weekly_target_quotes) || 0),
      weekly_target_bound: acc.weekly_target_bound + (Number(curr.weekly_target_bound) || 0),
      monthly_target_bound: acc.monthly_target_bound + (Number(curr.monthly_target_bound) || 0),
      monthly_target_premium: acc.monthly_target_premium + (Number(curr.monthly_target_premium) || 0),
    }), {
      daily_target_touchpoints: 0, daily_target_quotes: 0, daily_target_bound: 0,
      weekly_target_touchpoints: 0, weekly_target_quotes: 0, weekly_target_bound: 0,
      monthly_target_bound: 0, monthly_target_premium: 0
    }) || {};

    return { ...profile, ...teamSum };
  }, [selectedProducer, activeOfficeVal, team, profile]);

  const isService = activeProfile.role === 'service';
  const loggingForPeer = !!logForUserId && logForUserId !== profile.id && (peerCreditOptions || []).some((m: any) => m.id === logForUserId);

  // "Launch Logger" pop-out (see app/logger/page.tsx) - a standalone window with this Scoreboard's
  // Quick Actions dock, for docking to the side of a screen without needing to resize/narrow the
  // whole dashboard tab to get QuickActionsBar's lg:hidden dock to show. Quote/Bound taps open the
  // full LogActivityModal form right inside this same window (it has its own Supabase fetch/submit
  // - see app/logger/page.tsx), so it's sized well beyond just QuickActionsBar's own compact
  // 4-column grid - see the window.open dimensions below.
  // Deliberately keyed off `profile.role` (the actual signed-in user), NOT the `isService` above
  // (which reflects whichever producer's board a manager happens to be VIEWING via selectedProducer)
  // - logging always attributes activity to whoever is actually signed in, exactly like the main
  // Quick Actions dock's own wiring in app/dashboard/page.tsx.
  const handleLaunchLogger = () => {
    const params = new URLSearchParams({
      service: profile?.role === 'service' ? '1' : '0',
      agency: agencySettings?.name || 'Centravity',
    });
    // Sized generously enough to fit LogActivityModal's own max-w-md form (not just the compact
    // QuickActionsBar dock) without the user needing to manually resize the window first - the
    // modal internally scrolls (max-h-[90vh] overflow-y-auto) for anything taller than this.
    window.open(
      `/logger?${params.toString()}`,
      'CentravityLogger',
      'width=460,height=720,toolbar=no,location=no,status=no,menubar=no,scrollbars=yes,resizable=yes'
    );
  };

  // Mirrors the same owner/manager (or custom "office manager"-style role with an explicit
  // view_agency_dash permission) check used to gate every other team-wide view in the app, so the
  // Daily Production Roster - which surfaces every producer's numbers, not just the viewer's own -
  // is available to management roles rather than only whichever individual is looking at their own
  // personal dashboard.
  const rosterRoleConfig = agencySettings?.custom_roles?.find((r: any) => r.id === profile?.role);
  const canViewProductionRoster = rosterRoleConfig?.permissions?.view_agency_dash ?? isManagerLevelRole(profile?.role);

  const getTargets = () => {
    if (timeframe === 'daily') return { t: activeProfile.daily_target_touchpoints || 20, q: activeProfile.daily_target_quotes || 3, a: activeProfile.daily_target_bound || 1, p: (activeProfile.monthly_target_premium || 15000) / 20, cr: activeProfile.daily_target_quotes || 5, cs: activeProfile.daily_target_bound || 1 };
    if (timeframe === 'weekly') return { t: activeProfile.weekly_target_touchpoints || 100, q: activeProfile.weekly_target_quotes || 15, a: activeProfile.weekly_target_bound || 5, p: (activeProfile.monthly_target_premium || 15000) / 4, cr: activeProfile.weekly_target_quotes || 25, cs: activeProfile.weekly_target_bound || 5 };
    return { t: (activeProfile.weekly_target_touchpoints || 100) * 4, q: (activeProfile.weekly_target_quotes || 15) * 4, a: activeProfile.monthly_target_bound || 20, p: activeProfile.monthly_target_premium || 15000, cr: (activeProfile.weekly_target_quotes || 15) * 4, cs: activeProfile.monthly_target_bound || 20 };
  };
  const targets = getTargets();

  const getCurrents = () => {
    // For service accounts, "Cross-Sells" is an activity-based scoreboard metric (moves the instant
    // the cross_sell activity is logged), not a bound/issued policy count like production's "Apps".
    if (timeframe === 'daily') return { t: stats.todayTouches, q: stats.todayQuotes, a: stats.todayBound, p: stats.todayPotentialPremium, cr: stats.todayQuotes, cs: isService ? stats.todayCrossSell : stats.todayBound, inbound: stats.todayInbound, texts: stats.todayTexts || 0, contacts: stats.todayContacts || 0 };
    if (timeframe === 'weekly') return { t: stats.weekTouches, q: stats.weekQuotes, a: stats.weekBound, p: stats.weekPotentialPremium, cr: stats.weekQuotes, cs: isService ? stats.weekCrossSell : stats.weekBound, inbound: stats.weekInbound, texts: stats.weekTexts || 0, contacts: stats.weekContacts || 0 };
    return { t: stats.monthTouches, q: stats.monthQuotes, a: stats.monthTotalApps, p: stats.monthPotentialPremium, cr: stats.monthQuotes, cs: isService ? stats.monthCrossSell : stats.monthTotalApps, inbound: stats.monthInbound, texts: stats.monthTexts || 0, contacts: stats.monthContacts || 0 };
  };
  const currents = getCurrents();
  // Calls = Total Touches - Texts. Derived (not counted separately) so legacy touches with no
  // communication_method are Calls by default and Calls + Texts always equals the Total Touches
  // number that targets / streaks / pacing are built on.
  const touchTexts = Math.min(currents.texts || 0, currents.t || 0);
  const touchCalls = Math.max(0, (currents.t || 0) - touchTexts);
  // Funnel conversion (Touches -> Contacts -> Quotes -> Apps) for the Daily / MTD Conversion tiles.
  // 0 when the denominator is 0 so a brand-new day/month reads "0.0%" instead of NaN/Infinity.
  // Capped at 100% and 0% on a zero denominator (utils/ratioMath.ts) so a forgotten Contact log can't
  // produce an absurd "16600%".
  const funnelPct = formatConversionPct;

  // DYNAMIC STREAK AGGREGATION
  const getStreaks = () => {
    if (selectedProducer === 'all') {
      return {
        touches: agencySettings?.streak_touches || 0,
        quotes: agencySettings?.streak_quotes || 0,
        apps: agencySettings?.streak_apps || 0
      };
    }
    return {
      touches: activeProfile?.streak_touches || 0,
      quotes: activeProfile?.streak_quotes || 0,
      apps: activeProfile?.streak_apps || 0
    };
  };
  const streaks = getStreaks();

  const tfText = timeframe.toUpperCase();

  // DYNAMIC BONUS WIDGET CONFIGURATION
  // Team Bonus fields (team_bonus_active/target/metric/reward) are
  // configured exclusively per-office ("Branch Live Bonus Widget" in
  // Settings -> Office Locations, see components/SettingsTab.tsx) - nothing
  // in the app ever writes them onto `agencies`. selectedOffice defaults to
  // 'all' for every user (see app/dashboard/page.tsx), so without this
  // fallback the widget was silently invisible to everyone until they
  // manually picked their own branch from the office dropdown, even with it
  // correctly toggled on. Falling back to the caller's own office (rather
  // than the office filter alone) means a producer's default "all" view
  // still shows their branch's widget, exactly as configured.
  const activeOfficeObj = activeOfficeVal !== 'all' && offices
    ? offices.find((o: any) => o.id === activeOfficeVal)
    : (offices ? offices.find((o: any) => o.id === profile?.office_id) : null) || null;
  const bonusConfig = activeOfficeObj || agencySettings || {};
  // Scoreboard title must only switch to "{Office} Scoreboard" when the user has
  // EXPLICITLY picked a specific office from the dropdown above (activeOfficeVal !== 'all').
  // It must NOT reuse `activeOfficeObj`, which falls back to the caller's own office even
  // when "all" is selected (that fallback exists solely for the per-office bonus widget) -
  // doing so silently overrode the custom agencySettings.scoreboard_name for anyone with an
  // office_id, which is effectively everyone.
  const explicitOfficeObj = activeOfficeVal !== 'all' && offices
    ? offices.find((o: any) => o.id === activeOfficeVal)
    : null;
  const scoreboardName = explicitOfficeObj ? `${explicitOfficeObj.name} Scoreboard` : (agencySettings?.scoreboard_name || 'Team Scoreboard');
  const bonusMetric = bonusConfig.team_bonus_metric || 'total_apps';

  const getBonusProgress = () => {
    if (bonusMetric === 'total_premium') return { personal: stats.monthPotentialPremium, team: agencyStats?.monthPotentialPremium || stats.monthPotentialPremium };
    if (bonusMetric === 'total_apps') return { personal: stats.monthTotalApps, team: agencyStats?.monthTotalApps || stats.monthTotalApps };
    if (bonusMetric === 'total_quotes') return { personal: stats.monthQuotes, team: agencyStats?.monthQuotes || stats.monthQuotes };
    
    // Dynamic Custom Product Line Metric Evaluator
    if (bonusMetric.startsWith('line_apps_') || bonusMetric.startsWith('line_quotes_')) {
      const isApps = bonusMetric.startsWith('line_apps_');
      const targetLine = bonusMetric.replace('line_apps_', '').replace('line_quotes_', '');
      const currentMonth = new Date().getMonth();
      const currentYear = new Date().getFullYear();
      
      const teamMatches = (pipeline || []).filter((p: any) => {
         const d = new Date(p.logged_at);
         return d.getMonth() === currentMonth && d.getFullYear() === currentYear && 
                p.product_line === targetLine && 
                (isApps ? (p.status === 'bound' || p.status === 'issued') : p.status === 'quoted');
      });

      const personalMatches = teamMatches.filter((p: any) => selectedProducer === 'all' || p.user_id === selectedProducer);

      return { personal: personalMatches.length, team: teamMatches.length };
    }

    return { personal: 0, team: 0 };
  };
  const { personal: personalBonus, team: teamBonus } = getBonusProgress();

  const isPremiumBonus = bonusMetric === 'total_premium';
  const formatBonus = (val: number) => {
    const rounded = Math.round(val || 0).toLocaleString();
    return isPremiumBonus ? `$${rounded}` : rounded;
  };
  const getMetricLabel = () => {
    if (bonusMetric === 'total_premium') return 'Premium';
    if (bonusMetric === 'total_quotes') return 'Quotes';
    if (bonusMetric === 'total_apps') return 'Apps';
    if (bonusMetric.startsWith('line_apps_')) return `${bonusMetric.replace('line_apps_', '')} Apps`;
    if (bonusMetric.startsWith('line_quotes_')) return `${bonusMetric.replace('line_quotes_', '')} Quotes`;
    return 'Target';
  };

  const totalWeekRes = stats.weekPosRes + stats.weekNegRes;
  const weeklyResTarget = activeProfile.weekly_target_quotes || 25; 
  const netResolutions = stats.weekPosRes - stats.weekNegRes;
  
  const rawSliderPos = 50 + ((netResolutions / weeklyResTarget) * 50);
  const posRatio = Math.max(0, Math.min(100, rawSliderPos));

  const getSentimentEmoji = () => {
     if (totalWeekRes === 0) return '😐';
     if (posRatio <= 40) return '😔';
     if (posRatio >= 60) return '😄';
     return '😐';
  };

  const autoTrendDiff = (agencySettings?.ytd_lapse_cancel_auto || 0) - (agencySettings?.prev_month_lapse_auto || 0);
  const fireTrendDiff = (agencySettings?.ytd_lapse_cancel_fire || 0) - (agencySettings?.prev_month_lapse_fire || 0);

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300 pb-12">
      {/* GUIDED SETUP — dismissible checklist for the 3 things onboarding
          intentionally leaves for later (agency timezone, per-producer daily
          targets, comp plans). Sits at the very top, above everything else on
          the Scoreboard including the revenue/activity chart further down.
          Self-gates to owner/manager-level roles and to profiles.hide_setup_widget
          inside the component itself. */}
      <DashboardSetupWidget profile={profile} agencySettings={agencySettings} offices={offices} team={team} />

      {/* LOCATION FILTER — pinned above everything else on the Scoreboard so a
          multi-location owner's very first decision is "which office am I
          looking at". Defaults to All Locations (combined agency-wide), same
          `selectedOffice` state that already drives the stats/pipeline fetch
          in app/dashboard/page.tsx - this bar is just a more prominent home
          for that control than the button cluster it used to share with the
          Daily/Weekly/Monthly toggle. */}
      {isManagerLevelRole(profile?.role) && offices && offices.length > 1 && (
        <div className="flex items-center gap-3 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 dark:border-slate-700 rounded-xl px-5 py-3 shadow-sm">
          <MapPin size={16} className="text-blue-500 dark:text-blue-400 shrink-0" />
          <span className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider whitespace-nowrap">Viewing Location:</span>
          <select
            value={activeOfficeVal}
            onChange={(e) => {
              updateOffice(e.target.value);
              if (e.target.value !== 'all') setSelectedProducer('all');
            }}
            className="bg-gray-50 dark:bg-slate-800 dark:bg-slate-900 border border-gray-200 dark:border-slate-800 dark:border-slate-700 rounded-lg px-3 py-1.5 text-sm font-bold text-gray-900 dark:text-slate-100 outline-none cursor-pointer focus:ring-2 focus:ring-blue-500"
          >
            <option value="all">All Locations (Combined)</option>
            {offices.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
      )}

      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-4">
        <div>
          <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100 dark:text-white">{isManagerLevelRole(profile?.role) ? scoreboardName : 'My Scoreboard'}</h2>
          <p className="text-gray-500 dark:text-slate-400 dark:text-gray-400 mt-1">{isService ? 'Track retention and cross-sells.' : 'Track pacing and pipeline.'}</p>
        </div>

        <div className="flex flex-col sm:flex-row items-center gap-3">
          <button
            type="button"
            onClick={handleLaunchLogger}
            title="Pop out a compact Quick Actions window you can dock anywhere on your screen"
            className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 dark:border-slate-700 hover:border-blue-200 dark:hover:border-blue-700 hover:bg-blue-50 dark:hover:bg-blue-500/10 text-gray-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 px-3 py-1.5 rounded-xl shadow-sm h-[40px] text-xs font-bold transition-colors"
          >
            <ExternalLink size={14} />
            Pop Out Logger
          </button>

          <div className="flex bg-gray-50 dark:bg-slate-800 dark:bg-slate-900 border border-gray-200 dark:border-slate-800 dark:border-slate-700 p-1 rounded-xl shadow-sm h-[40px]">
            <button onClick={() => setTimeframe('daily')} className={`px-4 py-1 text-xs font-bold rounded-lg transition-colors ${timeframe === 'daily' ? 'bg-white dark:bg-slate-900 dark:bg-slate-800 shadow-sm text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 dark:hover:text-slate-200'}`}>Daily</button>
            <button onClick={() => setTimeframe('weekly')} className={`px-4 py-1 text-xs font-bold rounded-lg transition-colors ${timeframe === 'weekly' ? 'bg-white dark:bg-slate-900 dark:bg-slate-800 shadow-sm text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 dark:hover:text-slate-200'}`}>Weekly</button>
            <button onClick={() => setTimeframe('monthly')} className={`px-4 py-1 text-xs font-bold rounded-lg transition-colors ${timeframe === 'monthly' ? 'bg-white dark:bg-slate-900 dark:bg-slate-800 shadow-sm text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 dark:hover:text-slate-200'}`}>Monthly</button>
          </div>

          {isManagerLevelRole(profile?.role) && (
            <div className="flex gap-2">
              {/* UPDATED TEAM FILTER UI */}
              <div className="flex items-center gap-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 dark:border-slate-700 rounded-xl px-4 py-1.5 shadow-sm h-[40px]">
                <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 dark:text-slate-400 uppercase tracking-wider">TEAM:</span>
                <select 
                  value={selectedProducer} 
                  onChange={(e) => setSelectedProducer(e.target.value)}
                  className="bg-transparent text-sm font-bold text-gray-900 dark:text-slate-100 outline-none cursor-pointer"
                >
                  <option value="all">{activeOfficeVal === 'all' ? 'Entire Agency' : 'Office Team'}</option>
                  {team?.filter((t: any) => activeOfficeVal === 'all' || t.office_id === activeOfficeVal).map((t: any) => (
                    <option key={t.id} value={t.id}>{t.first_name} {t.last_name}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>
      </header>

      <SummitPack
        profile={profile}
        team={team}
        agencySettings={agencySettings}
        timeframe={timeframe}
        officeId={activeOfficeVal}
        selectedProducer={selectedProducer}
        refreshSignal={pipeline}
      />

      {isManagerLevelRole(profile?.role) && (
        <DashboardMetrics
          monthlyPremium={agencyStats?.monthPotentialPremium || 0}
          monthlyPremiumGoal={monthlyPremiumGoal}
          estimatedCommission={estimatedTeamCommission}
          ownerCommission={estimatedOwnerCommission}
        />
      )}

      {/* PREMIUM RESCUED (Owner/Manager) — sits right alongside the Sales Revenue cards above,
          its own row so retention $ isn't confused with sales premium/commission. Gated the same
          way DashboardMetrics is (isManagerLevelRole), since retention_events RLS only grants
          agency-wide SELECT to owner/admin/manager roles anyway (see the migration). */}
      {isManagerLevelRole(profile?.role) && (
        <RetentionMetricsTile agencyId={profile?.agency_id} officeId={activeOfficeVal} team={team} />
      )}

      {/* PREMIUM RESCUED LOGGER (Service & Retention) — deliberately keyed off the actual signed-in
          user's role (profile.role), not `isService`/activeProfile (which follows whichever
          producer a manager might be viewing via selectedProducer) - same convention as
          handleLaunchLogger above. Sits as the very first thing a service rep sees on their
          Scoreboard, ahead of the sales-oriented KPI tiles/chart below, since retention - not
          sales pacing - is their actual job. */}
      {profile?.role === 'service' && (
        <RetentionLoggingWidget profile={profile} agencySettings={agencySettings} />
      )}

      {/* PRIMARY ACTIVITY-LOGGING PAIR — "Log Activity" (opens the same four
          actions as the tile grid below, via a menu) sits front-and-center
          as the bold, unmissable primary action; "Log Past Data" rides right
          alongside it as an equally visible secondary button instead of the
          easy-to-miss text link it used to be. */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative" ref={logMenuRef}>
          <button
            type="button"
            onClick={() => setShowLogMenu(v => !v)}
            className="flex items-center gap-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white pl-4 pr-3 py-2.5 rounded-xl shadow-md text-sm font-bold transition-all"
          >
            <Plus size={16}/> Log Activity <ChevronDown size={14} className={`transition-transform ${showLogMenu ? 'rotate-180' : ''}`} />
          </button>
          {showLogMenu && (
            <div className="absolute z-20 mt-2 w-60 bg-white dark:bg-slate-900 border border-gray-100 dark:border-slate-800 dark:border-slate-700 rounded-xl shadow-xl py-1.5 animate-in fade-in zoom-in-95 duration-150 origin-top-left">
              <button onClick={() => { logInboundCall(); setShowLogMenu(false); }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold text-gray-700 dark:text-slate-200 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors">
                <PhoneIncoming size={15}/> Inbound Call
              </button>
              <button onClick={() => { logTouchpoint('call'); setShowLogMenu(false); }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold text-gray-700 dark:text-slate-200 dark:text-slate-300 hover:bg-blue-50 dark:hover:bg-blue-500/10 hover:text-blue-700 dark:hover:text-blue-400 transition-colors">
                <span aria-hidden>📞</span> Call
              </button>
              <button onClick={() => { logTouchpoint('text'); setShowLogMenu(false); }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold text-gray-700 dark:text-slate-200 dark:text-slate-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10 hover:text-indigo-700 dark:hover:text-indigo-400 transition-colors">
                <span aria-hidden>💬</span> Text
              </button>
              <button onClick={() => { logContact(); setShowLogMenu(false); }} title={CONVO_GUIDANCE} className="w-full flex items-start gap-2.5 px-4 py-2.5 text-sm font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50/70 dark:bg-emerald-500/10 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 transition-colors text-left">
                <span aria-hidden>🗣️</span>
                <span>
                  Convo
                  <span className="block text-[10px] font-semibold leading-snug text-emerald-700/80 dark:text-emerald-300/80">{CONVO_GUIDANCE}</span>
                </span>
              </button>
              <button onClick={() => { openLogModal(isService ? 'complex_res' : 'quote'); setShowLogMenu(false); }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold text-gray-700 dark:text-slate-200 dark:text-slate-300 hover:bg-purple-50 dark:hover:bg-purple-500/10 hover:text-purple-700 dark:hover:text-purple-400 transition-colors">
                {isService ? <RefreshCw size={15}/> : <FileText size={15}/>} {isService ? 'Complex Res.' : 'Quote'}
              </button>
              <button onClick={() => { openLogModal(isService ? 'cross_sell' : 'bound'); setShowLogMenu(false); }} className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold text-gray-700 dark:text-slate-200 dark:text-slate-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors">
                {isService ? <Users size={15}/> : <ShieldCheck size={15}/>} {isService ? 'Cross-Sell' : 'Bound'}
              </button>
            </div>
          )}
        </div>

        {openBackdateModal && (
          <button
            onClick={openBackdateModal}
            className="flex items-center gap-2 bg-white dark:bg-slate-900 border-2 border-blue-200 dark:border-blue-800/60 hover:border-blue-400 dark:hover:border-blue-600 hover:bg-blue-50 dark:hover:bg-blue-500/10 text-blue-700 dark:text-blue-400 pl-4 pr-4 py-2.5 rounded-xl shadow-sm text-sm font-bold transition-colors"
          >
            <Calendar size={16}/> Log Past Data
          </button>
        )}

        {/* PIVOT & ASK FOR REVIEW — deliberately the exact same size/shape as "Log Past Data"
            above (same padding/border/rounded classes), just their own accent color, so all three
            secondary actions read as one equally-weighted row. */}
        {openPivotModal && (
          <button
            onClick={openPivotModal}
            className="flex items-center gap-2 bg-white dark:bg-slate-900 border-2 border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-600 hover:bg-amber-50 dark:hover:bg-amber-500/10 text-amber-700 dark:text-amber-400 pl-4 pr-4 py-2.5 rounded-xl shadow-sm text-sm font-bold transition-colors"
          >
            <Shuffle size={16}/> Pivot
          </button>
        )}
        {openReviewModal && (
          <button
            onClick={openReviewModal}
            className="flex items-center gap-2 bg-white dark:bg-slate-900 border-2 border-teal-200 dark:border-teal-800/60 hover:border-teal-400 dark:hover:border-teal-600 hover:bg-teal-50 dark:hover:bg-teal-500/10 text-teal-700 dark:text-teal-400 pl-4 pr-4 py-2.5 rounded-xl shadow-sm text-sm font-bold transition-colors"
          >
            <MessageSquareHeart size={16}/> Ask for Review
          </button>
        )}

        {/* PEER ACTIVITY LOGGING — who the buttons above (and the tiles below) credit. Only rendered
            when canLogForOthers() put teammates in peerCreditOptions (see app/dashboard/page.tsx). */}
        {peerCreditOptions?.length > 1 && (
          <label className={`flex items-center gap-2 border-2 rounded-xl pl-3 pr-2 py-1.5 shadow-sm ${loggingForPeer ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-300 dark:border-emerald-500/40' : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700'}`}>
            <span className={`text-[10px] font-bold uppercase tracking-wider whitespace-nowrap ${loggingForPeer ? 'text-emerald-800 dark:text-emerald-300' : 'text-gray-500 dark:text-slate-400'}`}>Logging for</span>
            <select
              value={loggingForPeer ? logForUserId : profile.id}
              onChange={(e) => setLogForUserId(e.target.value === profile.id ? '' : e.target.value)}
              className="bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg px-2 py-1 text-sm font-bold text-gray-900 dark:text-slate-100 outline-none focus:ring-2 focus:ring-blue-500"
            >
              {peerCreditOptions.map((m: any) => (
                <option key={m.id} value={m.id}>{m.id === profile.id ? `Me (${memberName(m)})` : memberName(m)}{m.role === 'owner' ? ' · Owner' : ''}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* TILE METRICS SECTION */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        {/* Calls tile: top half = Outbound touches (counts toward the Touches target/streak), bottom
            half = Inbound calls (logged separately - see logInboundCall). Split so reps can distinguish
            activity they generated vs. activity that came to them. */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm flex flex-col overflow-hidden relative">
           <div className="p-5 pb-4 flex-1 flex flex-col justify-between border-b border-gray-100 dark:border-slate-800 group">
              <div className="flex justify-between items-start mb-4">
                 <div className="flex items-center gap-2">
                   <div className="bg-blue-50 dark:bg-blue-500/10 text-blue-500 dark:text-blue-400 p-2 rounded-lg group-hover:bg-blue-500 dark:group-hover:bg-blue-500 group-hover:text-white dark:group-hover:text-white transition-colors"><PhoneCall size={16}/></div>
                   <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 tracking-widest uppercase">Outbound</span>
                 </div>
                 <div className="flex items-center gap-2 z-10">
                   {streaks.touches > 0 && (
                     <div title={`${streaks.touches} Day Streak!`} className="flex items-center gap-1.5 bg-gradient-to-r from-orange-100 dark:from-orange-500/15 to-red-100 dark:to-red-500/15 text-orange-600 dark:text-orange-400 px-2.5 py-1 rounded-lg text-xs font-black border border-orange-200 dark:border-orange-500/30 shadow-sm hover:scale-105 transition-transform">
                       🔥 {streaks.touches}
                     </div>
                   )}
                   <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 tracking-widest uppercase bg-white/80 dark:bg-slate-800/80 px-1 rounded">{tfText}</span>
                 </div>
              </div>
              <div>
                 <div className="text-3xl font-black text-gray-900 dark:text-slate-100">{currents.t}</div>
                 <div className="text-[10px] font-bold text-gray-400 dark:text-slate-400 tracking-widest uppercase mt-0.5">Total Touches</div>
                 <div className="mt-1.5 mb-1 text-xs font-semibold text-gray-500 dark:text-slate-400" title="Calls + Texts = Total Touches. Touches logged before the Call/Text split count as Calls.">
                   <span aria-hidden>📞</span> Calls: <span className="font-black text-gray-700 dark:text-slate-200">{touchCalls}</span>
                   <span className="mx-1.5 text-gray-300 dark:text-slate-400">|</span>
                   <span aria-hidden>💬</span> Texts: <span className="font-black text-gray-700 dark:text-slate-200">{touchTexts}</span>
                 </div>
                 {/* Contacts sit between Touches and Quotes in the funnel: real conversations, tracked
                     separately (NOT part of Total Touches / the Touches target). */}
                 <div className="mb-3 text-xs font-semibold text-emerald-700 dark:text-emerald-400" title={`Convos = real 2-way quoting conversations. ${CONVO_GUIDANCE} Tracked separately from Touches.`}>
                   <span aria-hidden>🗣️</span> Convos: <span className="font-black">{currents.contacts || 0}</span>
                 </div>
                 <div className="flex justify-between text-xs font-semibold text-gray-500 dark:text-slate-400 mb-2"><span>Touches / {targets.t} Target</span></div>
                 <div className="w-full bg-gray-100 dark:bg-slate-800 rounded-full h-1.5"><div className="bg-blue-500 h-1.5 rounded-full transition-all duration-500" style={{width: `${Math.min(100, targets.t > 0 ? (currents.t/targets.t)*100 : 0)}%`}}></div></div>
                 <div className="grid grid-cols-2 gap-2 mt-4">
                   <button type="button" onClick={() => logTouchpoint('call')} className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold border border-blue-200 dark:border-blue-800/60 bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/20 active:scale-95 transition-all"><span aria-hidden>📞</span> Call</button>
                   <button type="button" onClick={() => logTouchpoint('text')} className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-bold border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 active:scale-95 transition-all"><span aria-hidden>💬</span> Text</button>
                   {/* Solid emerald gradient (vs. the pastel outbound Call/Text above) so a connection feels like a win. */}
                   <button type="button" onClick={logContact} title={CONVO_GUIDANCE} className="col-span-2 flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-black bg-gradient-to-r from-emerald-500 to-teal-500 text-white shadow-sm hover:from-emerald-600 hover:to-teal-600 active:scale-95 transition-all"><span aria-hidden>🗣️</span> Convo</button>
                 </div>
              </div>
           </div>
           <div onClick={logInboundCall} className="p-5 pt-4 flex-1 flex flex-col justify-between cursor-pointer hover:bg-emerald-50/40 dark:hover:bg-emerald-500/10 transition-colors group">
              <div className="flex items-center gap-2 mb-4">
                <div className="bg-emerald-50 dark:bg-emerald-500/10 text-emerald-500 dark:text-emerald-400 p-2 rounded-lg group-hover:bg-emerald-500 dark:group-hover:bg-emerald-500 group-hover:text-white dark:group-hover:text-white transition-colors"><PhoneIncoming size={16}/></div>
                <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 tracking-widest uppercase">Inbound</span>
              </div>
              <div>
                <div className="text-3xl font-black text-gray-900 dark:text-slate-100 mb-1">{currents.inbound}</div>
                <div className="text-xs font-semibold text-gray-500 dark:text-slate-400">Calls Logged ({tfText})</div>
              </div>
           </div>
        </div>

        <div onClick={() => openLogModal(isService ? 'complex_res' : 'quote')} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 flex flex-col justify-between cursor-pointer hover:border-purple-400 dark:hover:border-purple-500 hover:shadow-md transition-all group relative overflow-hidden">
           <div className="flex justify-between items-start mb-6">
              <div className="bg-purple-50 dark:bg-purple-500/10 text-purple-500 dark:text-purple-400 p-2.5 rounded-xl group-hover:bg-purple-500 dark:group-hover:bg-purple-500 group-hover:text-white dark:group-hover:text-white transition-colors">
                {isService ? <RefreshCw size={20}/> : <FileText size={20}/>}
              </div>
              <div className="flex items-center gap-2 z-10">
                {streaks.quotes > 0 && (
                  <div title={`${streaks.quotes} Day Streak!`} className="flex items-center gap-1.5 bg-gradient-to-r from-orange-100 dark:from-orange-500/15 to-red-100 dark:to-red-500/15 text-orange-600 dark:text-orange-400 px-2.5 py-1 rounded-lg text-xs font-black border border-orange-200 dark:border-orange-500/30 shadow-sm hover:scale-105 transition-transform">
                    🔥 {streaks.quotes}
                  </div>
                )}
                <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 tracking-widest uppercase bg-white/80 dark:bg-slate-800/80 px-1 rounded">{tfText}</span>
              </div>
           </div>
           <div>
              <div className="text-4xl font-black text-gray-900 dark:text-slate-100 mb-4">{isService ? currents.cr : currents.q}</div>
              <div className="flex justify-between text-xs font-semibold text-gray-500 dark:text-slate-400 mb-2"><span>{isService ? 'Complex Res.' : 'Quotes'} / {isService ? targets.cr : targets.q} Target</span></div>
              <div className="w-full bg-gray-100 dark:bg-slate-800 rounded-full h-1.5"><div className="bg-purple-500 h-1.5 rounded-full transition-all duration-500" style={{width: `${Math.min(100, (isService ? targets.cr : targets.q) > 0 ? ((isService ? currents.cr : currents.q)/(isService ? targets.cr : targets.q))*100 : 0)}%`}}></div></div>
           </div>
        </div>

        <div onClick={() => openLogModal(isService ? 'cross_sell' : 'bound')} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 flex flex-col justify-between cursor-pointer hover:border-emerald-400 dark:hover:border-emerald-500 hover:shadow-md transition-all group relative overflow-hidden">
           <div className="flex justify-between items-start mb-6">
              <div className="bg-emerald-50 dark:bg-emerald-500/10 text-emerald-500 dark:text-emerald-400 p-2.5 rounded-xl group-hover:bg-emerald-500 dark:group-hover:bg-emerald-500 group-hover:text-white dark:group-hover:text-white transition-colors">
                {isService ? <Users size={20}/> : <ShieldCheck size={20}/>}
              </div>
              <div className="flex items-center gap-2 z-10">
                {streaks.apps > 0 && (
                  <div title={`${streaks.apps} Day Streak!`} className="flex items-center gap-1.5 bg-gradient-to-r from-orange-100 dark:from-orange-500/15 to-red-100 dark:to-red-500/15 text-orange-600 dark:text-orange-400 px-2.5 py-1 rounded-lg text-xs font-black border border-orange-200 dark:border-orange-500/30 shadow-sm hover:scale-105 transition-transform">
                    🔥 {streaks.apps}
                  </div>
                )}
                <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 tracking-widest uppercase bg-white/80 dark:bg-slate-800/80 px-1 rounded">{tfText}</span>
              </div>
           </div>
           <div>
              <div className="text-4xl font-black text-gray-900 dark:text-slate-100 mb-4">{isService ? currents.cs : currents.a}</div>
              <div className="flex justify-between text-xs font-semibold text-gray-500 dark:text-slate-400 mb-2"><span>{isService ? 'Cross-Sells' : 'Apps'} / {isService ? targets.cs : targets.a} Target</span></div>
              <div className="w-full bg-gray-100 dark:bg-slate-800 rounded-full h-1.5"><div className="bg-emerald-500 h-1.5 rounded-full transition-all duration-500" style={{width: `${Math.min(100, (isService ? targets.cs : targets.a) > 0 ? ((isService ? currents.cs : currents.a)/(isService ? targets.cs : targets.a))*100 : 0)}%`}}></div></div>
           </div>
        </div>

        <div className="bg-gray-900 rounded-2xl border border-gray-800 shadow-xl p-6 flex flex-col justify-between text-white">
           <div className="flex justify-between items-start mb-6">
              <div className="bg-emerald-500/20 text-emerald-400 p-2.5 rounded-xl"><DollarSign size={20}/></div>
              <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 tracking-widest uppercase">{tfText}</span>
           </div>
           <div>
              <div className="text-4xl font-black text-white mb-4">${Math.round(currents.p).toLocaleString()}</div>
              <div className="flex justify-between text-xs font-semibold text-gray-400 dark:text-slate-400 mb-2"><span>Premium / ${Math.round(targets.p).toLocaleString()} Target</span></div>
              <div className="w-full bg-gray-800 rounded-full h-1.5 mb-6"><div className="bg-gray-500 h-1.5 rounded-full transition-all duration-500" style={{width: `${Math.min(100, targets.p > 0 ? (currents.p/targets.p)*100 : 0)}%`}}></div></div>

              <div className="flex justify-between items-end pt-4 border-t border-gray-800">
                 <div>
                   <div className="text-[9px] font-bold text-gray-500 dark:text-slate-400 tracking-wider mb-1 uppercase">Earned (Issued)</div>
                   <div className="text-lg font-black text-emerald-400">${Math.round(commissionData.issuedComm).toLocaleString()}</div>
                 </div>
                 <div className="text-right">
                   <div className="text-[9px] font-bold text-gray-500 dark:text-slate-400 tracking-wider mb-1 uppercase">Potential (All)</div>
                   <div className="text-lg font-black text-blue-400">${Math.round(commissionData.total).toLocaleString()}</div>
                 </div>
              </div>
           </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
            <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2"><BarChart3 size={18} className="text-gray-400 dark:text-slate-400"/> 7-Day Activity History</h3>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorTouches" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3}/><stop offset="95%" stopColor="#3b82f6" stopOpacity={0}/></linearGradient>
                    <linearGradient id="colorQuotes" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3}/><stop offset="95%" stopColor="#8b5cf6" stopOpacity={0}/></linearGradient>
                    <linearGradient id="colorBound" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/><stop offset="95%" stopColor="#10b981" stopOpacity={0}/></linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#9ca3af'}} dy={10} />
                  <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#9ca3af'}} />
                  <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                  <Area type="monotone" name="Touches" dataKey="Touches" stroke="#3b82f6" strokeWidth={3} fillOpacity={1} fill="url(#colorTouches)" />
                  <Area type="monotone" name={isService ? "Complex Res" : "Quotes"} dataKey="Quotes" stroke="#8b5cf6" strokeWidth={3} fillOpacity={1} fill="url(#colorQuotes)" />
                  <Area type="monotone" name={isService ? "Cross-Sells" : "Apps"} dataKey="Bound" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorBound)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
             {isService ? (
               <>
                 <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 flex flex-col justify-center">
                   <div className="flex justify-between items-center mb-6">
                     <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2"><Target size={18} className="text-blue-500"/> Weekly Sentiment</h3>
                     <span className="text-xs font-bold text-gray-500 dark:text-slate-300 bg-gray-100 dark:bg-slate-700 px-2 py-1 rounded">{totalWeekRes} Logged</span>
                   </div>
                   
                   <div className="relative pt-6 pb-2">
                     <div className="w-full h-3 bg-gradient-to-r from-red-400 via-yellow-400 to-emerald-400 rounded-full shadow-inner relative">
                        <div 
                           className="absolute top-1/2 -translate-y-1/2 -ml-4 w-8 h-8 flex items-center justify-center text-3xl drop-shadow-md transition-all duration-500 ease-out"
                           style={{ left: `${posRatio}%` }}
                        >
                           {getSentimentEmoji()}
                        </div>
                     </div>
                     <div className="flex justify-between mt-4">
                        <span className="text-[10px] font-bold text-red-500 uppercase tracking-widest">{stats.weekNegRes} Neg</span>
                        <span className="text-[10px] font-bold text-emerald-500 uppercase tracking-widest">{stats.weekPosRes} Pos</span>
                     </div>
                   </div>
                 </div>

                 <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 flex flex-col justify-center">
                   <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2"><RefreshCw size={18} className="text-purple-500"/> Month-to-Date (MTD) Lapse Trend</h3>
                   <div className="space-y-4">
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800">
                         <div>
                            <span className="block text-sm font-bold text-gray-500 dark:text-slate-400">Auto</span>
                            <span className="text-[10px] text-gray-400 dark:text-slate-400">{agencySettings?.prev_month_lapse_auto || 0}% Prev</span>
                         </div>
                         <div className="flex items-center gap-2">
                            <span className="font-black text-gray-900 dark:text-slate-100 text-lg">{agencySettings?.ytd_lapse_cancel_auto || 0}%</span>
                            {autoTrendDiff < 0 ? <TrendingDown className="text-emerald-500" size={20}/> : autoTrendDiff > 0 ? <TrendingUp className="text-red-500" size={20}/> : <span className="text-gray-300 font-bold">-</span>}
                         </div>
                      </div>
                      <div className="flex justify-between items-center">
                         <div>
                            <span className="block text-sm font-bold text-gray-500 dark:text-slate-400">Fire</span>
                            <span className="text-[10px] text-gray-400 dark:text-slate-400">{agencySettings?.prev_month_lapse_fire || 0}% Prev</span>
                         </div>
                         <div className="flex items-center gap-2">
                            <span className="font-black text-gray-900 dark:text-slate-100 text-lg">{agencySettings?.ytd_lapse_cancel_fire || 0}%</span>
                            {fireTrendDiff < 0 ? <TrendingDown className="text-emerald-500" size={20}/> : fireTrendDiff > 0 ? <TrendingUp className="text-red-500" size={20}/> : <span className="text-gray-300 font-bold">-</span>}
                         </div>
                      </div>
                   </div>
                 </div>
               </>
             ) : (
               <>
                 <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
                   <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-4 flex items-center gap-2"><TrendingUp size={18} className="text-blue-500"/> Daily Conversion</h3>
                   <div className="space-y-4">
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Touch to Convo</span><span className="font-black text-blue-600 dark:text-blue-400">{funnelPct(stats.todayContacts, stats.todayTouches)}%</span></div>
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Convo to Quote</span><span className="font-black text-indigo-600 dark:text-indigo-400">{funnelPct(stats.todayQuotes, stats.todayContacts)}%</span></div>
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Touch to Quote</span><span className="font-black text-sky-600 dark:text-sky-400">{funnelPct(stats.todayQuotes, stats.todayTouches)}%</span></div>
                      <div className="flex justify-between items-center"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Quote to Bind</span><span className="font-black text-emerald-600">{funnelPct(stats.todayBound, stats.todayQuotes)}%</span></div>
                   </div>
                 </div>
                 <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
                   <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-4 flex items-center gap-2"><Calendar size={18} className="text-purple-500"/> Month-to-Date (MTD) Conversion</h3>
                   <div className="space-y-4">
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Touch to Convo</span><span className="font-black text-purple-600 dark:text-purple-400">{funnelPct(stats.monthContacts, stats.monthTouches)}%</span></div>
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Convo to Quote</span><span className="font-black text-fuchsia-600 dark:text-fuchsia-400">{funnelPct(stats.monthQuotes, stats.monthContacts)}%</span></div>
                      <div className="flex justify-between items-center pb-3 border-b border-gray-50 dark:border-slate-800"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Touch to Quote</span><span className="font-black text-violet-600 dark:text-violet-400">{funnelPct(stats.monthQuotes, stats.monthTouches)}%</span></div>
                      <div className="flex justify-between items-center"><span className="text-sm font-bold text-gray-500 dark:text-slate-400">Quote to Bind</span><span className="font-black text-emerald-600">{funnelPct(stats.monthBound, stats.monthQuotes)}%</span></div>
                   </div>
                 </div>
               </>
             )}
          </div>

          {/* TEAM PIVOTS & REVIEWS — sits right below the Daily/MTD Conversion tiles (or Weekly
              Sentiment/Lapse Trend for Service). Lives in this left column (not alongside the
              What-If Machine/Live Goal on the right) specifically so it always has room: when the
              Live Goal card is active it fills the entire right column, but this column always has
              space below its 2-tile row regardless. */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
            <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-4 flex items-center gap-2"><Shuffle size={18} className="text-amber-500"/> Team Pivots &amp; Reviews Today</h3>
            <div className="grid grid-cols-2 gap-4">
              <div className="text-center p-4 bg-amber-50 dark:bg-amber-500/10 rounded-xl border border-amber-100 dark:border-amber-500/30">
                <div className="text-2xl font-black text-amber-600">{stats.todayPivots || 0}</div>
                <div className="text-[10px] font-bold text-amber-700 dark:text-amber-300 uppercase tracking-wider mt-1 flex items-center justify-center gap-1"><Shuffle size={11}/> Pivots</div>
              </div>
              <div className="text-center p-4 bg-teal-50 dark:bg-teal-500/10 rounded-xl border border-teal-100 dark:border-teal-500/30">
                <div className="text-2xl font-black text-teal-600">{stats.todayReviews || 0}</div>
                <div className="text-[10px] font-bold text-teal-700 dark:text-teal-300 uppercase tracking-wider mt-1 flex items-center justify-center gap-1"><MessageSquareHeart size={11}/> Reviews</div>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-6">
           <div className="bg-gray-900 rounded-2xl border border-gray-800 shadow-xl p-6 text-white flex flex-col justify-center">
              <h3 className="font-bold text-white mb-4 flex items-center gap-2"><Calculator size={18} className="text-gray-400 dark:text-slate-400"/> What-If Machine</h3>
              <p className="text-[11px] text-gray-400 dark:text-slate-400 mb-4 leading-relaxed">Enter your target extra commission. Based on your current Month-to-Date (MTD) rates, we calculate exactly what you need.</p>
              
              <div className="relative mb-6">
                <span className="absolute left-4 top-3.5 text-gray-400 dark:text-slate-400 font-bold">$</span>
                <input 
                  type="number" 
                  value={whatIfCommission} 
                  onChange={e => setWhatIfCommission(Number(e.target.value))}
                  className="w-full pl-8 p-3 bg-gray-800 border border-gray-700 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 font-black text-white text-lg"
                />
              </div>
              <p className="text-[10px] text-gray-500 dark:text-slate-400 mb-3 uppercase tracking-wider font-bold">You will need:</p>
              {whatIfLoading ? (
                // RACE-CONDITION GUARD: comp plans are still loading - show an explicit loading
                // state instead of a real-looking number that might briefly be wrong (see
                // personalWhatIf's guard in app/dashboard/page.tsx for the full rationale).
                <div className="bg-gray-800/80 border border-gray-700/50 p-3 rounded-xl text-center text-xs font-bold text-gray-400 dark:text-slate-400 animate-pulse">
                  Syncing comp plan data…
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-3">
                   <div className="bg-gray-800/80 border border-gray-700/50 p-3 rounded-xl text-center"><div className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Touches</div><div className="text-xl font-black text-blue-400">{isFinite(reqTouches) && reqTouches > 0 ? Math.ceil(reqTouches).toLocaleString() : '0'}</div></div>
                   <div className="bg-gray-800/80 border border-gray-700/50 p-3 rounded-xl text-center"><div className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">{isService ? 'Resolutions' : 'Quotes'}</div><div className="text-xl font-black text-purple-400">{isFinite(reqQuotes) && reqQuotes > 0 ? Math.ceil(reqQuotes).toLocaleString() : '0'}</div></div>
                   <div className="bg-gray-800/80 border border-gray-700/50 p-3 rounded-xl text-center"><div className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">{isService ? 'Cross-Sells' : 'Apps'}</div><div className="text-xl font-black text-emerald-400">{isFinite(reqApps) && reqApps > 0 ? Math.ceil(reqApps).toLocaleString() : '0'}</div></div>
                </div>
              )}
           </div>

           {bonusConfig?.team_bonus_active && (
             <div className="bg-gradient-to-br from-indigo-900 to-purple-900 rounded-2xl shadow-xl p-6 text-white relative overflow-hidden border border-indigo-700/50 animate-in fade-in zoom-in-95">
               <div className="absolute -right-4 -top-4 opacity-20"><Sparkles size={100} /></div>
               <div className="flex justify-between items-start relative z-10 mb-1">
                 <h3 className="font-black text-lg flex items-center gap-2"><Target size={18} className="text-indigo-400"/> Live Goal</h3>
                 <span className="text-[10px] font-bold bg-indigo-800/50 border border-indigo-500/30 px-2 py-1 rounded text-indigo-200 uppercase tracking-widest">Tracking: {getMetricLabel()}</span>
               </div>
               <p className="text-xs text-indigo-200 mb-6 font-medium relative z-10">Reward: {bonusConfig.team_bonus_reward}</p>
               
               <div className="relative z-10">
                 <div className="flex justify-between items-end mb-2">
                   <span className="text-3xl font-black text-white">{formatBonus(teamBonus)}</span>
                   <span className="text-sm font-bold text-indigo-300">/ {formatBonus(bonusConfig.team_bonus_target || 0)}</span>
                 </div>
                 
                 <div className="w-full bg-indigo-950 rounded-full h-3 shadow-inner mb-4">
                   <div className="bg-gradient-to-r from-blue-400 to-purple-400 h-3 rounded-full transition-all duration-1000" style={{width: `${Math.min(100, (teamBonus / (bonusConfig.team_bonus_target || 1)) * 100)}%`}}></div>
                 </div>
                 
                 <div className="flex justify-between items-center bg-indigo-950/50 rounded-lg p-3 border border-indigo-800/50">
                    <span className="text-[10px] font-bold text-indigo-300 uppercase tracking-wider">{selectedProducer === 'all' ? 'Your Output' : `${activeProfile.first_name}'s Output`}</span>
                    <span className="text-sm font-black text-emerald-400">{formatBonus(personalBonus)}</span>
                 </div>

                 <p className="text-[10px] font-bold text-indigo-300 uppercase tracking-widest mt-4 text-center">
                   {teamBonus >= (bonusConfig.team_bonus_target || 1) ? "🎉 GOAL CRUSHED!" : "Keep Pushing!"}
                 </p>
               </div>
             </div>
           )}
        </div>
      </div>

      {/* CUSTOM CORPORATE TARGETS (Settings -> Corporate Targets -> Custom Target Builder) -
          only the subset routed to display_location = 'scoreboard' ever reaches this component;
          owner-only targets live on the Revenue tab instead. */}
      {customTargets && customTargets.length > 0 && (
        <div className="mt-6">
          <h3 className="font-bold text-gray-500 dark:text-slate-400 text-xs uppercase tracking-wider mb-3 flex items-center gap-2"><Target size={14}/> Corporate Targets</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {customTargets.map((t: any) => (
              <div key={t.id} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-5">
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <h4 className="font-bold text-gray-900 dark:text-slate-100 text-sm">{t.name}</h4>
                    <p className="text-[10px] text-gray-400 dark:text-slate-400 font-semibold uppercase tracking-wide mt-0.5">{t.metricLabel} • {t.periodLabel} • {t.officeName}</p>
                  </div>
                  {t.pct >= 100 && <span className="text-[10px] font-bold uppercase bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-300 px-2 py-1 rounded-full shrink-0">Hit!</span>}
                </div>
                <div className="flex justify-between items-end mb-2">
                  <span className="text-2xl font-black text-gray-900 dark:text-slate-100">{t.isCurrency ? `$${Math.round(t.current).toLocaleString()}` : Math.round(t.current).toLocaleString()}</span>
                  <span className="text-xs font-bold text-gray-400 dark:text-slate-400">/ {t.isCurrency ? `$${Number(t.target_value).toLocaleString()}` : Number(t.target_value).toLocaleString()}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-700 h-2.5 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full transition-all duration-1000 ${t.pct >= 100 ? 'bg-green-500' : 'bg-indigo-500'}`} style={{ width: `${t.pct}%` }} />
                </div>
                {t.earnedCredits > 0 && (
                  <p className="text-[10px] font-bold text-cyan-600 mt-2">Base {t.isCurrency ? `$${Math.round(t.raw).toLocaleString()}` : Math.round(t.raw).toLocaleString()} + {t.isCurrency ? `$${Math.round(t.earnedCredits).toLocaleString()}` : Math.round(t.earnedCredits).toLocaleString()} bonus credits from linked promos</p>
                )}
                {Array.isArray(t.tiers) && t.tiers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2.5 pt-2.5 border-t border-gray-50 dark:border-slate-800">
                    {t.tiers.map((tier: any) => {
                      const hit = (t.tiersAchieved || []).some((a: any) => a.id === tier.id);
                      return (
                        <span key={tier.id} className={`text-[9px] font-bold uppercase px-2 py-1 rounded-full ${hit ? 'bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-300' : 'bg-gray-100 dark:bg-slate-700 text-gray-400 dark:text-slate-300'}`}>
                          {hit ? '✓ ' : ''}{tier.name}
                        </span>
                      );
                    })}
                  </div>
                )}
                {t.feedsIntoName && (
                  <p className="text-[10px] font-bold text-purple-500 dark:text-purple-400 mt-2 flex items-center gap-1">→ Feeds into &quot;{t.feedsIntoName}&quot;</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* DAILY PRODUCTION ROSTER - full-width, sits below the Activity/Conversion/What-If/Live Goal
          grid section above. Visible to owners/managers (or an equivalent custom "office manager"
          role with view_agency_dash permission) since it surfaces the whole team's production, not
          just the viewer's own. */}
      {canViewProductionRoster && <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden mt-6">
        <div className="p-4 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
          <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
            <Users size={18} className="text-emerald-500" /> {ROSTER_TIMEFRAME_LABELS[rosterTimeframe]}
            {rosterLoading && <RefreshCw size={13} className="text-gray-300 animate-spin" />}
          </h3>
          <div className="flex items-center gap-2">
            <select
              value={rosterTimeframe}
              onChange={(e) => setRosterTimeframe(e.target.value as RosterTimeframe)}
              className="text-xs font-bold text-gray-600 bg-white border border-gray-200 rounded-lg px-3 py-1.5 outline-none focus:border-blue-400 dark:focus:border-blue-400 cursor-pointer dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
            >
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="lastWeek">Last Week</option>
              <option value="month">Current Month</option>
            </select>
            <span className="text-xs font-bold text-gray-500 dark:text-slate-400 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 px-3 py-1 rounded-lg shadow-sm whitespace-nowrap">{producerProductionRows.length} {producerProductionRows.length === 1 ? 'Producer' : 'Producers'} On The Board</span>
          </div>
        </div>

        {/* OWNER PRODUCTION — pulled out of the ranked roster below (still rolls into agency-wide
            revenue everywhere else) so an owner's own numbers read as personal tracking, not a
            leaderboard entry the rest of the team is implicitly compared against. */}
        {ownerProductionRows.length > 0 && (
          <div className="p-4 bg-purple-50/50 dark:bg-purple-500/10 border-b border-purple-100 dark:border-purple-500/30">
            <p className="text-[10px] font-bold text-purple-500 dark:text-purple-400 uppercase tracking-wider mb-2">Owner Production (tracked separately)</p>
            <div className="flex flex-wrap gap-4">
              {ownerProductionRows.map((row: any) => (
                <div key={row.userId} className="flex items-start gap-2.5 bg-white dark:bg-slate-900 border border-purple-100 dark:border-purple-500/30 rounded-xl px-4 py-2.5 shadow-sm">
                  <ProfileAvatar src={row.avatarUrl} name={row.name} size="xs" />
                  <div>
                    <p className="text-sm font-bold text-gray-900 dark:text-slate-100">{row.name}</p>
                    <p className="text-xs text-gray-500 dark:text-slate-400 mb-2"><span className="font-black text-purple-600 dark:text-purple-400">{row.apps}</span> apps · <span className="font-bold text-gray-700 dark:text-slate-200">${Math.round(row.premium).toLocaleString()}</span> premium</p>
                    {/* Per-product-line breakdown - mirrors the Auto/Fire/Life/Health/Commercial
                        columns in the producer table below (row.counts.*), so the owner's own
                        production callout shows the exact same level of detail. */}
                    <div className="flex flex-wrap gap-1.5">
                      <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded px-1.5 py-0.5">Auto <span className="text-gray-800 dark:text-slate-200">{row.counts.Auto}</span></span>
                      <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded px-1.5 py-0.5">Fire <span className="text-gray-800 dark:text-slate-200">{row.counts.Fire}</span></span>
                      <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded px-1.5 py-0.5">Life <span className="text-gray-800 dark:text-slate-200">{row.counts.Life}</span></span>
                      <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded px-1.5 py-0.5">Health <span className="text-gray-800 dark:text-slate-200">{row.counts.Health}</span></span>
                      <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-800 rounded px-1.5 py-0.5">Commercial <span className="text-gray-800 dark:text-slate-200">{row.counts.Commercial}</span></span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {producerProductionRows.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-gray-400 dark:text-slate-400 font-bold">{rosterLoading ? 'Loading...' : "No production yet for this window. Let's get on the board! 🚀"}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-white dark:bg-slate-900 text-gray-400 dark:text-slate-400 text-xs uppercase font-semibold border-b border-gray-100 dark:border-slate-800">
                <tr>
                  <th className="px-6 py-3 w-8"></th>
                  <th className="px-6 py-3">Name</th>
                  <th className="px-6 py-3 text-center">Apps</th>
                  <th className="px-6 py-3 text-right">Premium</th>
                  <th className="px-6 py-3 text-center">Auto</th>
                  <th className="px-6 py-3 text-center">Fire</th>
                  <th className="px-6 py-3 text-center">Life</th>
                  <th className="px-6 py-3 text-center">Health</th>
                  <th className="px-6 py-3 text-center">Commercial</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-slate-800">
                {producerProductionRows.map((row: any) => (
                  <React.Fragment key={row.userId}>
                    <tr
                      onClick={() => setExpandedRosterUserId(prev => prev === row.userId ? null : row.userId)}
                      className="hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <td className="px-6 py-3 text-gray-400 dark:text-slate-400">
                        {expandedRosterUserId === row.userId ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </td>
                      <td className="px-6 py-3 font-bold text-gray-900 dark:text-slate-100">
                        <div className="flex items-center gap-2.5">
                          <ProfileAvatar src={row.avatarUrl} name={row.name} size="xs" />
                          {row.name}
                        </div>
                      </td>
                      <td className="px-6 py-3 text-center font-black text-emerald-600">{row.apps}</td>
                      <td className="px-6 py-3 text-right font-bold text-gray-700 dark:text-slate-200">${Math.round(row.premium).toLocaleString()}</td>
                      <td className="px-6 py-3 text-center font-medium text-gray-600 dark:text-slate-300">{row.counts.Auto}</td>
                      <td className="px-6 py-3 text-center font-medium text-gray-600 dark:text-slate-300">{row.counts.Fire}</td>
                      <td className="px-6 py-3 text-center font-medium text-gray-600 dark:text-slate-300">{row.counts.Life}</td>
                      <td className="px-6 py-3 text-center font-medium text-gray-600 dark:text-slate-300">{row.counts.Health}</td>
                      <td className="px-6 py-3 text-center font-medium text-gray-600 dark:text-slate-300">{row.counts.Commercial}</td>
                    </tr>
                    {expandedRosterUserId === row.userId && (
                      <tr>
                        <td colSpan={9} className="bg-gray-50 dark:bg-slate-800/70 px-6 py-4">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-gray-400 dark:text-slate-400 uppercase font-semibold">
                                <th className="text-left py-1.5">Identifier</th>
                                <th className="text-left py-1.5">Product Line</th>
                                <th className="text-right py-1.5">Premium</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                              {row.policies.map((p: any) => (
                                <tr key={p.id}>
                                  <td className="py-1.5 font-semibold text-gray-700 dark:text-slate-200"><IdentifierChip policyId={p.id} hash={p.client_identifier_hash} ciphertext={p.client_identifier_ciphertext} iv={p.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                                  <td className="py-1.5 text-gray-500 dark:text-slate-400">{p.product_line}</td>
                                  <td className="py-1.5 text-right font-bold text-gray-700 dark:text-slate-200">${Math.round(Number(p.premium_amount) || 0).toLocaleString()}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>}

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm overflow-hidden mt-6">
        {coachingErrorMsg && (
          <div className="px-4 py-2.5 bg-amber-50 dark:bg-amber-500/10 border-b border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-bold">{coachingErrorMsg}</div>
        )}
        <div className="p-4 border-b border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
           <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
             {showArchive ? <Archive size={20} className="text-gray-500 dark:text-slate-400" /> : <List size={20} className="text-blue-500" />}
             {showArchive ? 'Issued Archive' : 'Active Pipeline'}
           </h3>
           <div className="flex items-center gap-2 w-full sm:w-auto">
             <div className="relative flex-1 sm:w-64">
               <Search size={16} className="absolute left-3 top-2.5 text-gray-400 dark:text-slate-400" />
               <input
                 type="text"
                 placeholder="Search Identifier, Line, or Team Member..."
                 value={showArchive ? archiveSearch : activeSearch}
                 onChange={(e) => { setCurrentPage(1); if (showArchive) setArchiveSearch(e.target.value); else setActiveSearch(e.target.value); }}
                 title="Partial text matches any identifier logged/edited recently. Older identifiers (logged before partial search was added) still need the exact text as originally entered - see the note below the table when a search comes up empty."
                 className="w-full pl-9 pr-3 py-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-lg text-sm font-bold outline-none focus:border-gray-400 dark:focus:border-gray-400 dark:text-slate-100"
               />
             </div>
             <button onClick={() => { setShowArchive(!showArchive); setCurrentPage(1); }} className={`px-4 py-2 rounded-lg text-sm font-bold transition-colors whitespace-nowrap ${showArchive ? 'bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/25' : 'bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-slate-300 hover:bg-gray-200 dark:hover:bg-slate-700'}`}>
               {showArchive ? 'View Active Pipeline' : 'View Archive'}
             </button>
           </div>
          </div>

          {/* Pipeline Team Filter + Date Range - local/client-side only (see pipelineDateRange /
              matchesPipelineFilters above), applies to whichever of Active/Archive is showing. */}
          <div className="flex flex-wrap items-center gap-3">
            {isManagerLevelRole(profile?.role) && (
              <select
                value={pipelineProducerFilter}
                onChange={(e) => { setCurrentPage(1); setPipelineProducerFilter(e.target.value); }}
                className="p-2 bg-white border border-gray-200 rounded-lg text-sm font-bold outline-none focus:border-gray-400 dark:focus:border-gray-400 min-w-[160px] dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
              >
                <option value="all">All Team Members</option>
                <option value={profile.id}>Myself</option>
                {(team || []).map((t: any) => <option key={t.id} value={t.id}>{t.first_name} {t.last_name}</option>)}
              </select>
            )}

            <select
              value={pipelineDateFilter}
              onChange={(e) => { setCurrentPage(1); setPipelineDateFilter(e.target.value as DateRangeKey); }}
              className="p-2 bg-white border border-gray-200 rounded-lg text-sm font-bold outline-none focus:border-gray-400 dark:focus:border-gray-400 min-w-[140px] dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200"
            >
              {DATE_RANGE_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>

            {pipelineDateFilter === 'custom' && (
              <div className="flex gap-2 items-center">
                <input type="date" value={pipelineCustomStart} onChange={(e) => { setCurrentPage(1); setPipelineCustomStart(e.target.value); }} className="p-2 bg-white border border-gray-200 rounded-lg text-sm font-bold outline-none focus:border-gray-400 dark:focus:border-gray-400 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
                <span className="text-gray-400 dark:text-slate-400 font-bold">to</span>
                <input type="date" value={pipelineCustomEnd} onChange={(e) => { setCurrentPage(1); setPipelineCustomEnd(e.target.value); }} className="p-2 bg-white border border-gray-200 rounded-lg text-sm font-bold outline-none focus:border-gray-400 dark:focus:border-gray-400 dark:bg-slate-950 dark:border-slate-700 dark:text-slate-200" />
              </div>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-white dark:bg-slate-900 border-b border-gray-100 dark:border-slate-800 text-[10px] uppercase tracking-wider text-gray-400 dark:text-slate-400">
                <th className="p-4 font-bold cursor-pointer select-none hover:text-gray-600 dark:hover:text-slate-300" onClick={() => requestSort('logged_at')}>Date Logged<SortIcon column="logged_at" /></th>
                <th className="p-4 font-bold cursor-pointer select-none hover:text-gray-600 dark:hover:text-slate-300" onClick={() => requestSort('producer')}>Team Member<SortIcon column="producer" /></th>
                <th className="p-4 font-bold cursor-pointer select-none hover:text-gray-600 dark:hover:text-slate-300" onClick={() => requestSort('identifier')}>Identifier<SortIcon column="identifier" /></th>
                <th className="p-4 font-bold cursor-pointer select-none hover:text-gray-600 dark:hover:text-slate-300" onClick={() => requestSort('product_line')}>Line<SortIcon column="product_line" /></th>
                <th className="p-4 font-bold cursor-pointer select-none hover:text-gray-600 dark:hover:text-slate-300" onClick={() => requestSort('premium_amount')}>Premium<SortIcon column="premium_amount" /></th>
                <th className="p-4 font-bold text-right cursor-pointer select-none hover:text-gray-600 dark:hover:text-slate-300" onClick={() => requestSort('status')}>Status / Action<SortIcon column="status" /></th>
              </tr>
            </thead>
            <tbody>
              {sortedPipelineRows.length === 0 ? (
                <tr><td colSpan={6} className="p-8 text-center text-sm font-medium">
                  {(showArchive ? archiveSearch : activeSearch).trim() ? (
                    // A non-empty search came up empty. This is NOT a permissions/RLS problem -
                    // Owners/Managers already search the full agency/office pipeline here, not
                    // just their own rows. Partial/"contains" text now DOES match (see
                    // client_identifier_trigrams - 20260827030000_add_blind_trigram_search.sql),
                    // but ONLY for identifiers logged/edited after that migration shipped - there's
                    // no way to retroactively compute trigrams from an already one-way-hashed
                    // older row (see utils/crypto.ts). Spelling that out so a teammate's OLDER
                    // customer not turning up doesn't read as "search is broken."
                    <span className="text-gray-400 dark:text-slate-400">
                      No match for &ldquo;{(showArchive ? archiveSearch : activeSearch).trim()}&rdquo;. Partial text matches any identifier logged or edited recently - older identifiers (logged before partial search was added) still need the <span className="font-bold text-gray-500 dark:text-slate-400">exact text</span> as originally entered (case-insensitive). Try the full identifier, or search by product line/team member name instead.
                    </span>
                  ) : (
                    <span className="text-gray-400 dark:text-slate-400">{showArchive ? 'No issued policies match your search.' : 'Pipeline is empty. Time to hit the phones!'}</span>
                  )}
                </td></tr>
              ) : (
                paginatedPipelineRows.map((pol: any) => (
                  <tr key={pol.id} className={`border-b border-gray-50 dark:border-slate-800 hover:bg-gray-50 dark:hover:bg-slate-800/50 transition-colors ${pol.status === 'not_sold' ? 'bg-amber-50/60 dark:bg-amber-500/10 border-l-4 border-l-amber-400' : ''}`}>
                    <td className="p-4 text-sm font-semibold text-gray-500 dark:text-slate-400 whitespace-nowrap">{new Date(pol.logged_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                    <td className="p-4 text-sm font-bold text-gray-700 dark:text-slate-200 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <ProfileAvatar src={(team || []).find((t: any) => t.id === pol.user_id)?.avatar_url || (archivedTeam || []).find((t: any) => t.id === pol.user_id)?.avatar_url || null} name={nameForUser(pol.user_id)} size="xs" />
                        {nameForUser(pol.user_id)}
                      </div>
                    </td>
                    <td className="p-4 text-sm font-bold text-gray-900 dark:text-slate-100"><IdentifierChip policyId={pol.id} hash={pol.client_identifier_hash} ciphertext={pol.client_identifier_ciphertext} iv={pol.client_identifier_iv} agencyId={profile?.agency_id} /></td>
                    <td className="p-4 text-sm font-bold text-gray-600 dark:text-slate-300">
                       {pol.product_line === 'Complex Resolution' ? <span className="bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 px-2 py-1 rounded text-xs">Complex Res.</span> : pol.product_line}
                    </td>
                    <td className="p-4 text-sm font-black text-emerald-600 dark:text-emerald-400">
                       {pol.product_line === 'Complex Resolution' ? '-' : `$${Number(pol.premium_amount).toLocaleString()}`}
                    </td>
                    <td className="p-4 text-right">
                      {pol.product_line === 'Complex Resolution' ? (
                        <div className={`inline-flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-lg border ${pol.status === 'positive' ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-100 dark:border-emerald-500/30' : 'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 border-red-100 dark:border-red-500/30'}`}>
                           {pol.status === 'positive' ? <ThumbsUp size={14}/> : <ThumbsDown size={14}/>}
                           {pol.status === 'positive' ? 'Positive' : 'Negative'}
                        </div>
                      ) : editingPolicyId === pol.id ? (
                        <div className="flex items-center justify-end gap-2">
                           <FormattedNumberInput allowDecimal value={editPremium === "" ? "" : Number(editPremium)} onChange={v => setEditPremium(v === '' ? '' : String(v))} className="w-24 p-1.5 border border-gray-300 dark:border-slate-700 rounded text-sm font-bold outline-none dark:text-slate-100" placeholder="$ Final Prem" />
                           {/* A quoted policy becoming bound (or issued straight from quoted) is a new close,
                               so it must be attributed. An already-bound policy being issued keeps whatever
                               bound_origin it was bound with - no second prompt. */}
                           {pol.status === 'quoted' && <OriginSelect value={editOrigin} onChange={setEditOrigin} />}
                           {pol.status === 'quoted' && (
                             <ContactMethodPills inline value={editContact} onChange={(v) => { setEditContact(v); setEditContactTouched(true); }} hint={!editContactTouched && editContact ? 'from the quote' : null} />
                           )}
                           <button onClick={() => submitStatusUpdate(pol.id, 'bound', pol.status === 'quoted')} disabled={pol.status === 'quoted' && !editOrigin} title={pol.status === 'quoted' && !editOrigin ? 'Select an Origin first' : undefined} className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded disabled:opacity-50 disabled:cursor-not-allowed">Save Bound</button>
                           <button onClick={() => submitStatusUpdate(pol.id, 'issued', pol.status === 'quoted')} disabled={pol.status === 'quoted' && !editOrigin} title={pol.status === 'quoted' && !editOrigin ? 'Select an Origin first' : undefined} className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded disabled:opacity-50 disabled:cursor-not-allowed">Save Issued</button>
                           <button onClick={() => setEditingPolicyId(null)} className="px-3 py-1.5 bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-gray-300 text-gray-700 dark:text-slate-200 text-xs font-bold rounded">Cancel</button>
                        </div>
                      ) : notSoldPolicyId === pol.id ? (
                        <div className="flex items-center justify-end gap-2">
                           <input
                             type="text"
                             autoFocus
                             value={notSoldNotes}
                             onChange={(e) => setNotSoldNotes(e.target.value)}
                             placeholder="Why didn't they buy? (optional)"
                             className="w-56 p-1.5 border border-gray-300 dark:border-slate-600 rounded text-sm outline-none dark:text-slate-100"
                           />
                           <button onClick={() => submitNotSoldUpdate(pol.id)} className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded">Save</button>
                           <button onClick={() => { setNotSoldPolicyId(null); setNotSoldNotes(""); }} className="px-3 py-1.5 bg-gray-200 dark:bg-slate-700 hover:bg-gray-300 dark:hover:bg-gray-300 text-gray-700 dark:text-slate-200 text-xs font-bold rounded">Cancel</button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-end gap-2">
                          {pol.status === 'not_sold' ? (
                            // Always actionable, never collapses into an inert "Sent" badge - even
                            // if this exact deal was already flagged earlier (e.g. while it was
                            // still `quoted`), the producer can still jump into a fresh Sparring
                            // Ring session for it.
                            <button
                              onClick={() => handleSendToCoaching(pol)}
                              disabled={sendingToCoachingId === pol.id}
                              title="Jump into a live Sparring Ring session seeded with this exact lost deal so you can practice it right now"
                              className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 hover:bg-amber-100 dark:hover:bg-amber-500/25 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <GraduationCap size={13} /> {coachingFlaggedIds.has(pol.id) ? "Practice This Objection" : "Send to Coaching"}
                            </button>
                          ) : pol.status === 'quoted' && (
                            coachingFlaggedIds.has(pol.id) ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-100 dark:border-indigo-500/30 whitespace-nowrap">
                                <GraduationCap size={13} /> Sent
                              </span>
                            ) : (
                              <button
                                onClick={() => handleSendToCoaching(pol)}
                                disabled={sendingToCoachingId === pol.id}
                                title="Flag this deal in the Coaching tab so you can log the objection and get an AI talk-path"
                                className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-1.5 rounded-lg bg-gray-50 dark:bg-slate-800 text-gray-500 dark:text-slate-400 border border-gray-200 dark:border-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 hover:text-indigo-600 dark:hover:text-indigo-400 hover:border-indigo-100 dark:hover:border-indigo-500/50 disabled:opacity-50 transition-colors whitespace-nowrap"
                              >
                                <GraduationCap size={13} /> Send to Coaching
                              </button>
                            )
                          )}
                          <select 
                            value={pol.status} 
                            onChange={(e) => handleStatusUpdate(pol.id, e.target.value, pol.premium_amount)}
                            className={`text-xs font-bold px-3 py-1.5 rounded-lg outline-none cursor-pointer border ${pol.status === 'quoted' ? 'bg-purple-50 dark:bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-100 dark:border-purple-500/30' : pol.status === 'bound' ? 'bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-100 dark:border-blue-500/30' : pol.status === 'not_taken' ? 'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 border-red-100 dark:border-red-500/30' : pol.status === 'not_sold' ? 'bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-100 dark:border-amber-500/30' : 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-100 dark:border-emerald-500/30'}`}
                          >
                            <option value="quoted">Quoted</option>
                            <option value="bound">Bound (Pending)</option>
                            <option value="issued">Issued</option>
                            <option value="not_taken">Not Taken / Declined by Underwriting</option>
                            <option value="not_sold">Not Sold</option>
                          </select>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {sortedPipelineRows.length > PIPELINE_PAGE_SIZE && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-gray-100 dark:border-slate-800 bg-gray-50 dark:bg-slate-800">
            <span className="text-xs font-bold text-gray-400 dark:text-slate-400">
              Showing {(safePage - 1) * PIPELINE_PAGE_SIZE + 1}-{Math.min(safePage * PIPELINE_PAGE_SIZE, sortedPipelineRows.length)} of {sortedPipelineRows.length}
            </span>
            <div className="flex items-center gap-1">
              <button
                disabled={safePage === 1}
                onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                className="p-1.5 rounded-lg border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-gray-500 dark:text-slate-400 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-100 dark:hover:bg-slate-700"
              >
                <ChevronLeft size={14} />
              </button>
              {getPipelinePageNumbers().map((p, i) => p === '...' ? (
                <span key={`ellipsis-${i}`} className="px-2 text-xs font-bold text-gray-400 dark:text-slate-400">...</span>
              ) : (
                <button
                  key={p}
                  onClick={() => setCurrentPage(p as number)}
                  className={`w-7 h-7 rounded-lg text-xs font-bold transition-colors ${p === safePage ? 'bg-blue-600 text-white' : 'bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 text-gray-600 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700'}`}
                >
                  {p}
                </button>
              ))}
              <button
                disabled={safePage === totalPipelinePages}
                onClick={() => setCurrentPage(Math.min(totalPipelinePages, safePage + 1))}
                className="p-1.5 rounded-lg border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-gray-500 dark:text-slate-400 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-100 dark:hover:bg-slate-700"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}