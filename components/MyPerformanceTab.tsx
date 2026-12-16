import React, { useState } from 'react';
import { Target, Calendar, Award, Mountain, Activity, TrendingUp, Compass, PhoneCall } from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { isManagerLevelRole } from '../utils/roles';
import { formatConversionPct } from '../utils/ratioMath';
import TeamPremiumRankCard from './performance/TeamPremiumRankCard';

export default function MyPerformanceTab({ 
  profile, stats, chartData, agencySettings, team, selectedProducer, setSelectedProducer,
  offices, selectedOffice, setSelectedOffice, // <-- NEW PROPS ADDED
  teamRankPolicies, rankYear, teamRankLoading,
}: any) {
  const [localOffice, setLocalOffice] = useState<string>('all');
  const activeOfficeVal = selectedOffice !== undefined ? selectedOffice : localOffice;
  const updateOffice = setSelectedOffice || setLocalOffice;

  if (!profile) return null;

  // No goal (e.g. a new year before its targets are entered) is an empty bar and "no goal set", not 100%.
  const calcProgress = (current: number, target: number) => {
    if (!target || target <= 0 || isNaN(target)) return 0;
    if (!current || current < 0 || isNaN(current)) return 0;
    return Math.min(100, Math.round((current / target) * 100));
  };

  // Every conversion ratio on this page: 0.0% on a zero denominator, never above 100.0% (a quote logged
  // without its Contact must not render as "16600%") - see utils/ratioMath.ts.
  const safePercent = formatConversionPct;
  const goalText = (target: number, format: (n: number) => string = (n) => n.toLocaleString()) => (target > 0 ? format(target) : 'no goal set');
  const money = (n: number) => `$${n.toLocaleString()}`;

  const isAgencyView = selectedProducer === 'all' && isManagerLevelRole(profile.role);

  // DYNAMIC AGGREGATION: Respects the selected physical branch
  const activeProfile = React.useMemo(() => {
    if (!isAgencyView) {
      return team?.find((t: any) => t.id === selectedProducer) || profile;
    }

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
      annual_target_life_apps: acc.annual_target_life_apps + (Number(curr.annual_target_life_apps) || 0),
      annual_target_life_premium: acc.annual_target_life_premium + (Number(curr.annual_target_life_premium) || 0),
    }), {
      daily_target_touchpoints: 0, daily_target_quotes: 0, daily_target_bound: 0,
      weekly_target_touchpoints: 0, weekly_target_quotes: 0, weekly_target_bound: 0,
      monthly_target_bound: 0, monthly_target_premium: 0,
      annual_target_life_apps: 0, annual_target_life_premium: 0
    }) || {};

    return { ...profile, ...teamSum };
  }, [isAgencyView, selectedProducer, activeOfficeVal, team, profile]);

  let monthlyPremTarget = 0, monthlyAppTarget = 0, annualLifeAppTarget = 0, annualLifePremTarget = 0;
  let autoTarget = 0, fireTarget = 0, commTarget = 0, healthTarget = 0;

  const productionTeam = team?.filter((t: any) => {
    if (t.role === 'service') return false;
    if (activeOfficeVal !== 'all' && t.office_id !== activeOfficeVal) return false;
    return true;
  }) || [];

  if (isAgencyView) {
    const activeOfficeData = (activeOfficeVal !== 'all' && offices) ? offices.find((o: any) => o.id === activeOfficeVal) : null;

    if (activeOfficeData) {
      // 1A. OFFICE VIEW: Pull targets directly from that specific branch
      monthlyPremTarget = Math.round((activeOfficeData.annual_target_premium || 0) / 12);
      autoTarget = activeOfficeData.annual_target_auto_apps || 0;
      fireTarget = activeOfficeData.annual_target_fire_apps || 0;
      commTarget = activeOfficeData.annual_target_commercial_apps || 0;
      healthTarget = activeOfficeData.annual_target_health_apps || 0;
      annualLifeAppTarget = activeOfficeData.annual_target_life_apps || 0;
      
      monthlyAppTarget = Math.round((autoTarget + fireTarget + commTarget + healthTarget + annualLifeAppTarget) / 12);
      annualLifePremTarget = productionTeam.reduce((sum: number, m: any) => sum + (Number(m.annual_target_life_premium) || 0), 0) || 0;
    } else {
      // 1B. GLOBAL VIEW ("All Locations"): the live, actually-edited goals live
      // per-office (Settings → Office Locations writes annual_target_* onto
      // `offices`, never onto `agencies`). Sum across every office instead of
      // reading agencySettings, which is only ever a stale onboarding-time
      // snapshot — mirrors the exact convention app/dashboard/page.tsx's
      // ytdOverviewData already uses for targetAuto/targetFire/etc.
      const officeList = offices || [];
      monthlyPremTarget = Math.round(officeList.reduce((sum: number, o: any) => sum + (Number(o.annual_target_premium) || 0), 0) / 12);
      autoTarget = officeList.reduce((sum: number, o: any) => sum + (Number(o.annual_target_auto_apps) || 0), 0);
      fireTarget = officeList.reduce((sum: number, o: any) => sum + (Number(o.annual_target_fire_apps) || 0), 0);
      commTarget = officeList.reduce((sum: number, o: any) => sum + (Number(o.annual_target_commercial_apps) || 0), 0);
      healthTarget = officeList.reduce((sum: number, o: any) => sum + (Number(o.annual_target_health_apps) || 0), 0);
      annualLifeAppTarget = officeList.reduce((sum: number, o: any) => sum + (Number(o.annual_target_life_apps) || 0), 0);

      monthlyAppTarget = Math.round((autoTarget + fireTarget + commTarget + healthTarget + annualLifeAppTarget) / 12);
      annualLifePremTarget = productionTeam.reduce((sum: number, m: any) => sum + (Number(m.annual_target_life_premium) || 0), 0) || 0;
    }
  } else {
    // 2. INDIVIDUAL VIEW: Pull strictly from the Producer's profile settings
    monthlyPremTarget = activeProfile.monthly_target_premium || 0;
    monthlyAppTarget = activeProfile.monthly_target_bound || 0;
    annualLifeAppTarget = activeProfile.annual_target_life_apps || 0;
    annualLifePremTarget = activeProfile.annual_target_life_premium || 0;

    const annualizedTotalApps = monthlyAppTarget * 12;
    const remainingAppsForPnC = Math.max(0, annualizedTotalApps - annualLifeAppTarget);
    
    autoTarget = Math.round(remainingAppsForPnC * 0.60);
    fireTarget = Math.round(remainingAppsForPnC * 0.40);
    
    // Commercial/Health targets aren't set per-producer, so split the office-level
    // (not agency-level — see 1B above) goal evenly across the producer's office team.
    const producerShare = Math.max(1, productionTeam.length);
    const officeForTarget = activeOfficeVal !== 'all' && offices ? offices.find((o: any) => o.id === activeOfficeVal) : null;
    const commAgencyTarget = officeForTarget
      ? (Number(officeForTarget.annual_target_commercial_apps) || 0)
      : (offices || []).reduce((sum: number, o: any) => sum + (Number(o.annual_target_commercial_apps) || 0), 0);
    const healthAgencyTarget = officeForTarget
      ? (Number(officeForTarget.annual_target_health_apps) || 0)
      : (offices || []).reduce((sum: number, o: any) => sum + (Number(o.annual_target_health_apps) || 0), 0);
    commTarget = Math.round(commAgencyTarget / producerShare);
    healthTarget = Math.round(healthAgencyTarget / producerShare);
  }

  // Overall line progress: each line's apps count up to its own goal, so one over-delivering line
  // can't mask another that is behind.
  const lineGoals: [number, number][] = [
    [stats.ytdAutoApps, autoTarget], [stats.ytdFireApps, fireTarget], [stats.ytdCommApps, commTarget],
    [stats.ytdLifeApps, annualLifeAppTarget], [stats.ytdHealthApps, healthTarget],
  ];
  const lineGoalTarget = lineGoals.reduce((sum, [, target]) => sum + (Number(target) || 0), 0);
  const lineGoalApps = lineGoals.reduce((sum, [apps, target]) => sum + Math.min(Number(apps) || 0, Number(target) || 0), 0);

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-in fade-in duration-300 pb-12">
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-8">
        <div>
          <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-3">
            <Award className="text-indigo-500" size={32} /> 
            {isManagerLevelRole(profile?.role) ? 'Team Performance' : 'My Performance'}
          </h2>
          <p className="text-gray-500 dark:text-slate-400 mt-1">Detailed breakdown of conversion and activity.</p>
        </div>

        {isManagerLevelRole(profile?.role) && (
          <div className="flex gap-2">
            {offices && offices.length > 0 && (
              <div className="flex items-center gap-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl px-4 py-1.5 shadow-sm h-[40px]">
                <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">OFFICE:</span>
                <select 
                  value={activeOfficeVal} 
                  onChange={(e) => {
                    updateOffice(e.target.value);
                    if (e.target.value !== 'all') setSelectedProducer('all');
                  }}
                  className="bg-transparent text-sm font-bold text-gray-900 dark:text-slate-100 outline-none cursor-pointer"
                >
                  <option value="all">All Locations</option>
                  {offices.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              </div>
            )}

            <div className="flex items-center gap-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl px-4 py-1.5 shadow-sm h-[40px]">
              <span className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider">TEAM:</span>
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
      </header>

      {/* --- TOP ROW: PACING & TARGETS --- */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Monthly Pacing */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
          <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2">
            <Calendar className="text-blue-500" size={20}/> Monthly Targets {isAgencyView && "(Global Pace)"}
          </h3>
          <div className="space-y-6">
            <div>
              <div className="flex justify-between text-sm font-bold mb-2">
                <span className="text-gray-700 dark:text-slate-200">Premium Pacing</span>
                <span className="text-blue-600 dark:text-blue-400">${stats.monthPremium.toLocaleString()} / {goalText(monthlyPremTarget, money)}</span>
              </div>
              <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-3 overflow-hidden">
                <div className="bg-blue-500 h-3 rounded-full transition-all duration-1000" style={{ width: `${calcProgress(stats.monthPremium, monthlyPremTarget)}%` }}></div>
              </div>
            </div>
            <div>
              <div className="flex justify-between text-sm font-bold mb-2">
                <span className="text-gray-700 dark:text-slate-200">Total Apps</span>
                <span className="text-emerald-600">{stats.monthTotalApps} / {goalText(monthlyAppTarget)}</span>
              </div>
              <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-3 overflow-hidden">
                <div className="bg-emerald-500 h-3 rounded-full transition-all duration-1000" style={{ width: `${calcProgress(stats.monthTotalApps, monthlyAppTarget)}%` }}></div>
              </div>
            </div>
          </div>
        </div>

        {/* Annual Life Pacing */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
          <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2">
            <Mountain className="text-amber-500" size={20}/> Annual Life Targets {isAgencyView && "(Global Pace)"}
          </h3>
          <div className="space-y-6">
            <div>
              <div className="flex justify-between text-sm font-bold mb-2">
                <span className="text-gray-700 dark:text-slate-200">Life Premium</span>
                <span className="text-amber-600">${(stats.ytdLifePremium || 0).toLocaleString()} / {goalText(annualLifePremTarget, money)}</span>
              </div>
              <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-3 overflow-hidden">
                <div className="bg-amber-400 h-3 rounded-full transition-all duration-1000" style={{ width: `${calcProgress(stats.ytdLifePremium || 0, annualLifePremTarget)}%` }}></div>
              </div>
            </div>
            <div>
              <div className="flex justify-between text-sm font-bold mb-2">
                <span className="text-gray-700 dark:text-slate-200">Life Apps</span>
                <span className="text-red-500">{stats.ytdLifeApps || 0} / {goalText(annualLifeAppTarget)}</span>
              </div>
              <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-3 overflow-hidden">
                <div className="bg-red-400 h-3 rounded-full transition-all duration-1000" style={{ width: `${calcProgress(stats.ytdLifeApps || 0, annualLifeAppTarget)}%` }}></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* --- MIDDLE ROW: CONVERSION RATES --- */}
      <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-4 gap-6">
        
        {/* Conversion cards: Touch-to-Contact, Contact-to-Quote, Touch-to-Quote, then Quote-to-Bind below. All
            ratios are zero-guarded and capped at 100% (utils/ratioMath.ts). */}
        {([
          { key: 'touchToContact', title: 'Touch-to-Convo Conversion', icon: <PhoneCall className="text-blue-500" size={20}/>, bar: 'bg-blue-500', ytdText: 'text-blue-700 dark:text-blue-300',
            num: { week: stats.weekContacts, month: stats.monthContacts, qtd: stats.qtdContacts, ytd: stats.ytdContacts }, numLabel: 'Convos',
            den: { week: stats.weekTouches, month: stats.monthTouches, qtd: stats.qtdTouches, ytd: stats.ytdTouches }, denLabel: 'Touches' },
          { key: 'contactToQuote', title: 'Convo-to-Quote Conversion', icon: <Activity className="text-emerald-500" size={20}/>, bar: 'bg-emerald-500', ytdText: 'text-emerald-700 dark:text-emerald-300',
            num: { week: stats.weekQuotes, month: stats.monthQuotes, qtd: stats.qtdQuotes, ytd: stats.ytdQuotes }, numLabel: 'Quotes',
            den: { week: stats.weekContacts, month: stats.monthContacts, qtd: stats.qtdContacts, ytd: stats.ytdContacts }, denLabel: 'Convos' },
          { key: 'touchToQuote', title: 'Touch-to-Quote Conversion', icon: <TrendingUp className="text-sky-500" size={20}/>, bar: 'bg-sky-500', ytdText: 'text-sky-700 dark:text-sky-300',
            num: { week: stats.weekQuotes, month: stats.monthQuotes, qtd: stats.qtdQuotes, ytd: stats.ytdQuotes }, numLabel: 'Quotes',
            den: { week: stats.weekTouches, month: stats.monthTouches, qtd: stats.qtdTouches, ytd: stats.ytdTouches }, denLabel: 'Touches' },
        ] as const).map((card) => (
          <div key={card.key} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
            <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2">
                {card.icon} {card.title}
            </h3>
            <div className="grid grid-cols-2 gap-4">
              {([['week', 'This Week'], ['month', 'This Month'], ['qtd', 'Quarter to Date'], ['ytd', 'Year to Date']] as const).map(([period, label]) => {
                const n = card.num[period] || 0;
                const d = card.den[period] || 0;
                const isYtd = period === 'ytd';
                return (
                  <div key={period} className={`p-4 bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-slate-800 rounded-xl ${isYtd ? 'relative overflow-hidden' : ''}`}>
                    {isYtd && <div className={`absolute right-0 top-0 h-full w-1.5 ${card.bar}`}></div>}
                    <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">{label}</p>
                    <p className={`text-2xl font-black mb-2 ${isYtd ? card.ytdText : 'text-gray-900 dark:text-slate-100'}`}>{safePercent(n, d)}%</p>
                    <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{n} {card.numLabel} / {d} {card.denLabel}</p>
                  </div>
                );
              })}
            </div>
          </div>
        ))}

        {/* Quote-to-Bind Conversion */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
          <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2">
              <TrendingUp className="text-indigo-500" size={20}/> Quote-to-Bind Conversion
          </h3>
          <div className="grid grid-cols-2 gap-4">
             <div className="p-4 bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-slate-800 rounded-xl">
                <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">This Week</p>
                <p className="text-2xl font-black text-gray-900 dark:text-slate-100 mb-2">{safePercent(stats.weekBound, stats.weekQuotes)}%</p>
                <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{stats.weekBound} Bound / {stats.weekQuotes} Quotes</p>
             </div>
             
             <div className="p-4 bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-slate-800 rounded-xl">
                <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">This Month</p>
                <p className="text-2xl font-black text-gray-900 dark:text-slate-100 mb-2">{safePercent(stats.monthBound, stats.monthQuotes)}%</p>
                <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{stats.monthBound} Bound / {stats.monthQuotes} Quotes</p>
             </div>

             <div className="p-4 bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-slate-800 rounded-xl">
                <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Quarter to Date</p>
                <p className="text-2xl font-black text-gray-900 dark:text-slate-100 mb-2">{safePercent(stats.qtdBound, stats.qtdQuotes)}%</p>
                <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{stats.qtdBound} Bound / {stats.qtdQuotes} Quotes</p>
             </div>

             <div className="p-4 bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-slate-800 rounded-xl relative overflow-hidden">
                <div className="absolute right-0 top-0 h-full w-1.5 bg-indigo-500"></div>
                <p className="text-[10px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider mb-1">Year to Date</p>
                <p className="text-2xl font-black text-indigo-700 dark:text-indigo-300 mb-2">{safePercent(stats.ytdBound, stats.ytdQuotes)}%</p>
                <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">{stats.ytdBound} Bound / {stats.ytdQuotes} Quotes</p>
             </div>
          </div>
        </div>
      </div>

      {/* --- BOTTOM ROW: LOB PACING & TRENDS --- */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* YTD Pacing By Line of Business */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6">
          <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
            <h3 className="font-bold text-gray-900 dark:text-slate-100 flex items-center gap-2">
                <Compass className="text-emerald-500" size={20}/> YTD Line of Business Progress {isAgencyView && "(Global)"}
            </h3>
            <div className="text-right">
              <p className="text-2xl font-black text-gray-900 dark:text-slate-100 leading-none">{Number(stats.ytdBound || 0).toLocaleString()}</p>
              <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400 mt-1">Total YTD Policies / Apps</p>
              {lineGoalTarget > 0 && (
                <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                  {lineGoalApps.toLocaleString()} / {lineGoalTarget.toLocaleString()} line goals · {calcProgress(lineGoalApps, lineGoalTarget)}%
                </p>
              )}
            </div>
          </div>
          <div className="space-y-5">
             <div>
                <div className="flex justify-between items-end mb-1.5">
                   <span className="text-xs font-bold text-gray-800 dark:text-slate-200">Auto Apps</span>
                   <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400">{stats.ytdAutoApps} / {goalText(autoTarget)}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                   <div className="bg-blue-500 h-2 rounded-full" style={{ width: `${calcProgress(stats.ytdAutoApps, autoTarget)}%` }}></div>
                </div>
             </div>
             <div>
                <div className="flex justify-between items-end mb-1.5">
                   <span className="text-xs font-bold text-gray-800 dark:text-slate-200">Fire Apps</span>
                   <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400">{stats.ytdFireApps} / {goalText(fireTarget)}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                   <div className="bg-red-500 h-2 rounded-full" style={{ width: `${calcProgress(stats.ytdFireApps, fireTarget)}%` }}></div>
                </div>
             </div>
             <div>
                <div className="flex justify-between items-end mb-1.5">
                   <span className="text-xs font-bold text-gray-800 dark:text-slate-200">Commercial Apps</span>
                   <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400">{stats.ytdCommApps} / {goalText(commTarget)}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                   <div className="bg-indigo-500 h-2 rounded-full" style={{ width: `${calcProgress(stats.ytdCommApps, commTarget)}%` }}></div>
                </div>
             </div>
             <div>
                <div className="flex justify-between items-end mb-1.5">
                   <span className="text-xs font-bold text-gray-800 dark:text-slate-200">Life Apps</span>
                   <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400">{stats.ytdLifeApps} / {goalText(annualLifeAppTarget)}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                   <div className="bg-amber-500 h-2 rounded-full" style={{ width: `${calcProgress(stats.ytdLifeApps, annualLifeAppTarget)}%` }}></div>
                </div>
             </div>
             <div>
                <div className="flex justify-between items-end mb-1.5">
                   <span className="text-xs font-bold text-gray-800 dark:text-slate-200">Health Apps</span>
                   <span className="text-[10px] font-bold text-gray-500 dark:text-slate-400">{stats.ytdHealthApps} / {goalText(healthTarget)}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-700 rounded-full h-2 overflow-hidden">
                   <div className="bg-emerald-500 h-2 rounded-full" style={{ width: `${calcProgress(stats.ytdHealthApps, healthTarget)}%` }}></div>
                </div>
             </div>
          </div>
        </div>

        {/* 7-Day Trend */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-6 flex flex-col">
          <h3 className="font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2">
              <Activity className="text-purple-500" size={20}/> 7-Day Trend
          </h3>
          <div className="flex-1 w-full min-h-[200px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorQuotes" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.3}/>
                    <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0}/>
                  </linearGradient>
                  <linearGradient id="colorBound" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.3}/>
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0}/>
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f3f4f6" />
                <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#9ca3af'}} dy={10} />
                <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#9ca3af'}} />
                <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                <Area type="monotone" name="Quotes" dataKey="Quotes" stroke="#8b5cf6" strokeWidth={3} fillOpacity={1} fill="url(#colorQuotes)" />
                <Area type="monotone" name="Apps" dataKey="Bound" stroke="#10b981" strokeWidth={3} fillOpacity={1} fill="url(#colorBound)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {teamRankPolicies && (
        <TeamPremiumRankCard
          policies={teamRankPolicies}
          team={team || []}
          year={rankYear || new Date().getFullYear()}
          officeId={activeOfficeVal}
          officeLabel={activeOfficeVal === 'all' ? 'All Locations' : offices?.find((o: any) => o.id === activeOfficeVal)?.name || 'Selected Location'}
          agencySettings={agencySettings}
          profile={profile}
          loading={teamRankLoading}
        />
      )}

    </div>
  );
}