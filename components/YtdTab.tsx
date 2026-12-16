import React from "react";
import { Mountain, Compass, Award, Trophy, AlertCircle, TrendingUp, Target, Briefcase } from "lucide-react";

// Percent of a goal, or null when no goal is set (a new year before its plan exists) - never NaN/Infinity.
const goalPct = (value: number, goal: number): number | null => (Number(goal) > 0 && Number.isFinite(Number(value)) ? (Number(value) / Number(goal)) * 100 : null);
const barWidth = (value: number, goal: number) => `${Math.max(0, Math.min(100, goalPct(value, goal) ?? 0))}%`;

export default function YtdTab({ ytdOverviewData, agencySettings, ipsRoamEnabled }: any) {
  // Corporate Targets toggle (Settings -> Corporate Targets, agencies.target_roam_active) -
  // defaults off for carrier-agnostic compliance; an owner opts in explicitly.
  const roamActive = !!agencySettings?.target_roam_active;
  const premiumGoalPct = goalPct(ytdOverviewData.global.netYtdPremium, ytdOverviewData.global.targets.totalPremium);

  return (
    <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-300 pb-12">
      <header>
        <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-3"><Mountain size={32} className="text-indigo-600 dark:text-indigo-400" /> The Mountain: Year-to-Date (YTD) Projections</h2>
        <p className="text-gray-500 dark:text-slate-400 mt-1">Day {ytdOverviewData.global.daysPassed} of {ytdOverviewData.global.daysInYear}. Tracking Year-to-Date net run rates against corporate benchmarks.</p>
      </header>

      {!roamActive && (
        <div className="bg-gray-50 dark:bg-slate-800/50 border border-dashed border-gray-200 dark:border-slate-800 rounded-2xl p-6 text-center">
          <p className="text-sm font-semibold text-gray-400">Roam Target Tracking is currently disabled for this agency.</p>
          <p className="text-xs text-gray-400 mt-1">An owner can turn it on under Settings → Corporate Targets.</p>
        </div>
      )}

      {/* MAP OVER LOCATIONS FOR ROAM QUALIFIER */}
      {roamActive && ytdOverviewData.locations.map((locData: any, idx: number) => (
        <div key={`roam-${idx}`} className="bg-white dark:bg-slate-900 rounded-3xl border border-gray-100 dark:border-slate-800 shadow-sm p-8 overflow-hidden relative mb-8">
          <div className="absolute top-0 right-0 bg-blue-50 dark:bg-blue-500/10 w-64 h-full skew-x-12 translate-x-10 z-0"></div>
          <div className="relative z-10 flex flex-col lg:flex-row gap-10">
            <div className="flex-1">
              <div className="flex items-center gap-3 mb-2"><Compass size={28} className="text-blue-600" /><h3 className="text-2xl font-black text-gray-900 dark:text-slate-100">{locData.name} Roam Qualifier</h3></div>
              <p className="text-gray-500 dark:text-slate-400 mb-8 max-w-lg">Track progress towards the annual Roam milestone levels. See current issued status and your potential pipeline &quot;What-If&quot; boost.</p>
              <div className="flex gap-4 mb-8">
                <div className="bg-gray-900 text-white px-5 py-3 rounded-xl shadow-md border border-gray-800"><p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">Current Status</p><p className="text-2xl font-black text-green-400">{locData.roamStatus.currentTierName}</p></div>
                <div className="bg-blue-50 dark:bg-blue-500/10 text-blue-900 dark:text-blue-300 px-5 py-3 rounded-xl border border-blue-100 dark:border-blue-500/30"><p className="text-[10px] font-bold uppercase tracking-wider text-blue-400 mb-1">Next Milestone</p><p className="text-2xl font-black">{locData.roamStatus.targetTierName}</p></div>
              </div>
              <div className="space-y-6 max-w-2xl">
                <div>
                  <div className="flex justify-between items-end mb-2"><span className="text-sm font-bold text-gray-700 dark:text-slate-300">Total Life Apps</span><div className="text-right"><span className="text-sm font-black text-gray-900 dark:text-slate-100">{locData.roamStatus.issuedLifeApps}</span><span className="text-xs font-semibold text-gray-400 mx-1">/ {locData.roamStatus.targetLifeApps}</span>{locData.roamStatus.pendingLifeApps > 0 && <span className="text-xs font-bold text-green-600 bg-green-50 dark:bg-green-500/10 px-2 py-0.5 rounded-full ml-2">+{locData.roamStatus.pendingLifeApps} Pipeline</span>}</div></div>
                  <div className="w-full bg-gray-100 dark:bg-slate-800 h-2.5 rounded-full flex overflow-hidden"><div className="bg-blue-600 h-full transition-all duration-1000" style={{ width: barWidth(locData.roamStatus.issuedLifeApps, locData.roamStatus.targetLifeApps) }}></div><div className="bg-blue-300 h-full transition-all duration-1000" style={{ width: barWidth(locData.roamStatus.pendingLifeApps, locData.roamStatus.targetLifeApps) }}></div></div>
                </div>
                <div>
                  <div className="flex justify-between items-end mb-2"><span className="text-sm font-bold text-gray-700 dark:text-slate-300">Minimum Life Credits</span><div className="text-right"><span className="text-sm font-black text-gray-900 dark:text-slate-100">${Math.round(locData.roamStatus.issuedLifeCred).toLocaleString()}</span><span className="text-xs font-semibold text-gray-400 mx-1">/ ${locData.roamStatus.targetLifeCred.toLocaleString()}</span>{locData.roamStatus.pendingLifeCred > 0 && <span className="text-xs font-bold text-green-600 bg-green-50 dark:bg-green-500/10 px-2 py-0.5 rounded-full ml-2">+${Math.round(locData.roamStatus.pendingLifeCred).toLocaleString()} Pipeline</span>}</div></div>
                  <div className="w-full bg-gray-100 dark:bg-slate-800 h-2.5 rounded-full flex overflow-hidden"><div className="bg-purple-600 h-full transition-all duration-1000" style={{ width: barWidth(locData.roamStatus.issuedLifeCred, locData.roamStatus.targetLifeCred) }}></div><div className="bg-purple-300 h-full transition-all duration-1000" style={{ width: barWidth(locData.roamStatus.pendingLifeCred, locData.roamStatus.targetLifeCred) }}></div></div>
                </div>
                <div>
                  <div className="flex justify-between items-end mb-2"><span className="text-sm font-bold text-gray-700 dark:text-slate-300">Total Credits (Life + Health{ipsRoamEnabled ? " + IPS" : ""})</span><div className="text-right"><span className="text-sm font-black text-gray-900 dark:text-slate-100">${Math.round(locData.roamStatus.issuedTotalCred).toLocaleString()}</span><span className="text-xs font-semibold text-gray-400 mx-1">/ ${locData.roamStatus.targetTotalCred.toLocaleString()}</span>{locData.roamStatus.pendingTotalCred > 0 && <span className="text-xs font-bold text-green-600 bg-green-50 dark:bg-green-500/10 px-2 py-0.5 rounded-full ml-2">+${Math.round(locData.roamStatus.pendingTotalCred).toLocaleString()} Pipeline</span>}</div></div>
                  <div className="w-full bg-gray-100 dark:bg-slate-800 h-2.5 rounded-full flex overflow-hidden"><div className="bg-emerald-500 h-full transition-all duration-1000" style={{ width: barWidth(locData.roamStatus.issuedTotalCred, locData.roamStatus.targetTotalCred) }}></div><div className="bg-emerald-300 h-full transition-all duration-1000" style={{ width: barWidth(locData.roamStatus.pendingTotalCred, locData.roamStatus.targetTotalCred) }}></div></div>
                </div>
                {ipsRoamEnabled && locData.roamStatus.ipsRoam && (
                  <div className="flex flex-wrap justify-between items-center gap-2 rounded-xl ui-tint-emerald border px-4 py-3">
                    <span className="text-sm font-bold">
                      IPS New Money
                      <span className="block text-[11px] font-semibold opacity-80">
                        ${Math.round(locData.roamStatus.ipsRoam.ytdNewMoney).toLocaleString()} eligible × {locData.roamStatus.ipsRoam.multiplier} credits per $1
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="text-sm font-black">${Math.round(locData.roamStatus.ipsRoam.earned).toLocaleString()} earned</span>
                      <span className="block text-[11px] font-semibold opacity-80">Projected full year: ${Math.round(locData.roamStatus.ipsRoam.projected).toLocaleString()}</span>
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="w-full lg:w-72 mt-8 lg:mt-0 flex flex-col gap-4">
              <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 p-6 rounded-2xl shadow-lg relative overflow-hidden flex-1 flex flex-col justify-center">
                <div className="absolute top-0 right-0 p-4 opacity-5 pointer-events-none"><Award size={100} /></div>
                <h4 className="text-sm font-bold text-gray-800 dark:text-slate-200 flex items-center gap-2 mb-6"><Award size={16} className="text-blue-600"/> Next Year&apos;s Carry-Over</h4>
                <div className="mb-4">
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1">Secured Balance</p>
                  <p className="text-3xl font-black text-gray-900 dark:text-slate-100">${Math.round(locData.roamStatus.carryOverCred).toLocaleString()}</p>
                  <p className="text-xs text-gray-500 dark:text-slate-400 font-medium leading-tight mt-1">From pro-rated monthly life policies already issued.</p>
                  {/* Same Secured Balance above, unchanged - this just also folds in 'bound' (carrier
                      hasn't issued yet, but the sale is made) monthly-pay Life policies, since those
                      dollars are effectively locked in even before the issued paperwork clears. */}
                  <p className="text-xs font-bold text-blue-600 dark:text-blue-400 mt-2">Incl. Bound Policies: ${Math.round(locData.roamStatus.carryOverCredWithBound).toLocaleString()}</p>
                </div>
                <div className="pt-4 border-t border-gray-100 dark:border-slate-800"><p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1">Pipeline Potential</p><p className="text-xl font-bold text-green-600">+${Math.round(locData.roamStatus.pendingCarryOver).toLocaleString()}</p><p className="text-[10px] text-gray-400 font-medium leading-tight mt-1">If all active pipeline policies issue today.</p></div>
              </div>
            </div>
          </div>
        </div>
      ))}

      {/* GLOBAL MACRO CARDS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-sm font-bold text-gray-500 dark:text-slate-400 mb-4 uppercase tracking-wider">{ytdOverviewData.global.name} Premium (YTD)</h3>
            <div className="flex items-end gap-3 mb-2"><span className="text-5xl font-black text-gray-900 dark:text-slate-100">${ytdOverviewData.global.totals.ytdPremium.toLocaleString()}</span></div>
            <p className="text-sm text-gray-500 dark:text-slate-400 font-medium mb-6">{ytdOverviewData.global.targets.totalPremium > 0 ? <>of ${ytdOverviewData.global.targets.totalPremium.toLocaleString()} Agency Goal</> : <>No premium goal set for this year yet</>}</p>
          </div>
          <div className="bg-indigo-50 dark:bg-indigo-500/10 rounded-xl p-4 border border-indigo-100 dark:border-indigo-500/30">
            <div className="flex justify-between items-center mb-2"><span className="text-indigo-800 dark:text-indigo-300 font-bold text-sm flex items-center gap-2"><AlertCircle size={16}/> YTD Lap/Can Rate</span><span className="text-indigo-900 dark:text-indigo-300 font-black text-lg">{ytdOverviewData.global.targets.lapseRateGlobal}%</span></div>
            <div className="flex justify-between items-center mb-2"><span className="text-indigo-800 dark:text-indigo-300 font-bold text-sm flex items-center gap-2"><TrendingUp size={16}/> Current Run Rate</span><span className="text-indigo-900 dark:text-indigo-300 font-black text-lg">${Math.round(ytdOverviewData.global.runRateTotalPremium).toLocaleString()} / yr</span></div>
            <div className="w-full bg-indigo-200 dark:bg-indigo-500/25 h-2 rounded-full overflow-hidden"><div className="bg-indigo-600 h-full rounded-full transition-all duration-1000" style={{ width: barWidth(ytdOverviewData.global.totals.ytdPremium, ytdOverviewData.global.targets.totalPremium) }} /></div>
          </div>
        </div>

        <div className="bg-gradient-to-br from-gray-900 to-gray-800 p-6 rounded-2xl border border-gray-700 shadow-lg flex flex-col justify-between text-white">
          <div>
            <h3 className="text-sm font-bold text-gray-400 mb-4 uppercase tracking-wider">{ytdOverviewData.global.name} Life Insurance (YTD)</h3>
            <div className="grid grid-cols-2 gap-4 mb-6">
              <div><span className="block text-4xl font-black text-white">{ytdOverviewData.global.totals.ytdLifeApps} <span className="text-sm text-gray-400 font-normal">Gross Apps</span></span><span className="text-sm text-gray-400 font-medium">Net YTD Apps: <strong>{ytdOverviewData.global.netYtdLifeApps}</strong></span></div>
              <div><span className="block text-4xl font-black text-white">${ytdOverviewData.global.totals.ytdLifePremium.toLocaleString()}</span><span className="text-sm text-gray-400">Total Premium</span></div>
            </div>
          </div>
          {roamActive && (
          <div className="bg-gray-800/50 rounded-xl p-4 border border-gray-600">
            <div className="flex justify-between items-center mb-2"><span className="text-gray-300 font-bold text-sm flex items-center gap-2"><Target size={16}/> Annual Life Goal</span><span className="text-white font-black text-lg">{ytdOverviewData.global.targets.lifeApps > 0 ? `${ytdOverviewData.global.targets.lifeApps} Apps` : "Not set"}</span></div>
            <div className="w-full bg-gray-700 h-2 rounded-full overflow-hidden mb-2"><div className={`h-full rounded-full transition-all duration-1000 ${ytdOverviewData.global.netYtdLifeApps >= ytdOverviewData.global.targets.lifeApps ? 'bg-green-500' : 'bg-red-500'}`} style={{ width: barWidth(ytdOverviewData.global.netYtdLifeApps, ytdOverviewData.global.targets.lifeApps) }} /></div>
            <p className="text-xs text-gray-400 text-right">Net Run Rate: <strong>{ytdOverviewData.global.runRateLifeApps} Apps / yr</strong></p>
          </div>
          )}
        </div>
      </div>

      {/* MAP OVER LOCATIONS FOR LINE OF BUSINESS */}
      {ytdOverviewData.locations.map((locData: any, idx: number) => (
        <div key={`lob-${idx}`} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-8 mt-6">
          <h3 className="text-lg font-bold text-gray-900 dark:text-slate-100 mb-6 flex items-center gap-2"><Briefcase size={20} className="text-gray-500" /> {locData.name} Projections (Apps)</h3>
          {/* Run Rate below is GROSS production pacing (locData.runRateGross*Apps - raw apps
              written, lapse/cancellation completely ignored) against the total production goal.
              This intentionally differs from the Lap/Can-adjusted "Net YTD Apps" shown just above
              it, and from the 2027 AEC Pacing Scorecard in RevenueTab.tsx (which still uses the net
              "gain pacing" runRate*Apps fields, unchanged, since AEC bonus eligibility is meant to
              track net policy growth, not raw production). */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-6">
            <div className="p-5 bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 flex flex-col justify-between">
              <div><h4 className="font-bold text-gray-700 dark:text-slate-300 mb-1 flex justify-between items-center">Auto <span className="text-xs font-semibold text-gray-400 bg-white dark:bg-slate-900 px-2 py-1 rounded border border-gray-200 dark:border-slate-800">-{locData.targets.lapseAuto}% Lap/Can</span></h4><div className="mt-4 mb-2"><span className="text-3xl font-black text-blue-600">{locData.totals.ytdAutoApps} <span className="text-sm font-medium text-gray-400">Gross</span></span></div><p className="text-sm text-gray-600 dark:text-slate-400 mb-6">Net YTD Apps: <strong>{locData.netYtdAutoApps}</strong></p></div>
              <div><div className="flex justify-between text-xs font-bold text-gray-500 dark:text-slate-400 mb-1"><span>Run Rate: {locData.runRateGrossAutoApps}</span><span>Goal: {locData.targets.autoApps > 0 ? locData.targets.autoApps : "Not set"}</span></div><div className="w-full bg-gray-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden"><div className="bg-blue-500 h-full rounded-full transition-all duration-1000" style={{ width: barWidth(locData.runRateGrossAutoApps, locData.targets.autoApps) }} /></div></div>
            </div>
            <div className="p-5 bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 flex flex-col justify-between">
              <div><h4 className="font-bold text-gray-700 dark:text-slate-300 mb-1 flex justify-between items-center">Fire <span className="text-xs font-semibold text-gray-400 bg-white dark:bg-slate-900 px-2 py-1 rounded border border-gray-200 dark:border-slate-800">-{locData.targets.lapseFire}% Lap/Can</span></h4><div className="mt-4 mb-2"><span className="text-3xl font-black text-red-500">{locData.totals.ytdFireApps} <span className="text-sm font-medium text-gray-400">Gross</span></span></div><p className="text-sm text-gray-600 dark:text-slate-400 mb-6">Net YTD Apps: <strong>{locData.netYtdFireApps}</strong></p></div>
              <div><div className="flex justify-between text-xs font-bold text-gray-500 dark:text-slate-400 mb-1"><span>Run Rate: {locData.runRateGrossFireApps}</span><span>Goal: {locData.targets.fireApps > 0 ? locData.targets.fireApps : "Not set"}</span></div><div className="w-full bg-gray-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden"><div className="bg-red-500 h-full rounded-full transition-all duration-1000" style={{ width: barWidth(locData.runRateGrossFireApps, locData.targets.fireApps) }} /></div></div>
            </div>
            <div className="p-5 bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 flex flex-col justify-between">
              <div><h4 className="font-bold text-gray-700 dark:text-slate-300 mb-1 flex justify-between items-center">Commercial <span className="text-xs font-semibold text-gray-400 bg-white dark:bg-slate-900 px-2 py-1 rounded border border-gray-200 dark:border-slate-800">-{locData.targets.lapseCommercial}% Lap/Can</span></h4><div className="mt-4 mb-2"><span className="text-3xl font-black text-amber-500">{locData.totals.ytdCommercialApps} <span className="text-sm font-medium text-gray-400">Gross</span></span></div><p className="text-sm text-gray-600 dark:text-slate-400 mb-6">Net YTD Apps: <strong>{locData.netYtdCommercialApps}</strong></p></div>
              <div><div className="flex justify-between text-xs font-bold text-gray-500 dark:text-slate-400 mb-1"><span>Run Rate: {locData.runRateGrossCommercialApps}</span><span>Goal: {locData.targets.commercialApps > 0 ? locData.targets.commercialApps : "Not set"}</span></div><div className="w-full bg-gray-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden"><div className="bg-amber-500 h-full rounded-full transition-all duration-1000" style={{ width: barWidth(locData.runRateGrossCommercialApps, locData.targets.commercialApps) }} /></div></div>
            </div>
            <div className="p-5 bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 flex flex-col justify-between">
              <div><h4 className="font-bold text-gray-700 dark:text-slate-300 mb-1 flex justify-between items-center">Health <span className="text-xs font-semibold text-gray-400 bg-white dark:bg-slate-900 px-2 py-1 rounded border border-gray-200 dark:border-slate-800">-{locData.targets.lapseHealth}% Lap/Can</span></h4><div className="mt-4 mb-2"><span className="text-3xl font-black text-emerald-500">{locData.totals.ytdHealthApps} <span className="text-sm font-medium text-gray-400">Gross</span></span></div><p className="text-sm text-gray-600 dark:text-slate-400 mb-6">Net YTD Apps: <strong>{locData.netYtdHealthApps}</strong></p></div>
              <div><div className="flex justify-between text-xs font-bold text-gray-500 dark:text-slate-400 mb-1"><span>Run Rate: {locData.runRateGrossHealthApps}</span><span>Goal: {locData.targets.healthApps > 0 ? locData.targets.healthApps : "Not set"}</span></div><div className="w-full bg-gray-200 dark:bg-slate-700 h-1.5 rounded-full overflow-hidden"><div className="bg-emerald-500 h-full rounded-full transition-all duration-1000" style={{ width: barWidth(locData.runRateGrossHealthApps, locData.targets.healthApps) }} /></div></div>
            </div>
          </div>
        </div>
      ))}

      {/* GLOBAL PACING LINE */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-8 text-center relative overflow-hidden mt-6">
         <div className="absolute top-0 right-0 p-4 opacity-5 pointer-events-none"><Mountain size={200} /></div>
         
         {/* UPDATED TITLE & DESCRIPTION TO EXPLICITLY CALL OUT NET PREMIUM */}
         <h3 className="text-2xl font-black text-gray-900 dark:text-slate-100 mb-1">The Ascent (Net Premium Tracker)</h3>
         <p className="text-gray-500 dark:text-slate-400 mb-8 max-w-2xl mx-auto">Tracking your cumulative <strong className="text-gray-700 dark:text-slate-300">Net YTD Premium</strong> progression toward the annual premium summit. If your premium run rate falls behind the calendar pacing line, you'll need to increase daily inputs to catch up.</p>
         
         <div className="relative pt-10 pb-4 px-4">
            <div className="absolute right-0 top-0 flex flex-col items-center translate-x-4"><Trophy className="text-yellow-500 mb-1" size={28}/><span className="text-xs font-bold text-gray-600 dark:text-slate-400 bg-gray-100 dark:bg-slate-800 px-2 py-1 rounded-md">SUMMIT</span></div>
            <div className="h-4 w-full bg-gray-100 dark:bg-slate-800 rounded-full relative overflow-hidden shadow-inner">
              <div className="absolute top-0 left-0 h-full bg-gradient-to-r from-blue-500 to-indigo-600 rounded-full transition-all duration-1000 ease-out" style={{ width: barWidth(ytdOverviewData.global.netYtdPremium, ytdOverviewData.global.targets.totalPremium) }} />
            </div>
            <div className="absolute top-8 w-0.5 h-10 bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.8)] z-10 transition-all duration-1000" style={{ left: `${(ytdOverviewData.global.daysPassed / ytdOverviewData.global.daysInYear) * 100}%` }}>
              <div className="absolute -top-6 -translate-x-1/2 whitespace-nowrap bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300 text-[10px] font-bold px-2 py-0.5 rounded-full dark:ring-1 dark:ring-red-500/40">Today ({Math.round((ytdOverviewData.global.daysPassed / ytdOverviewData.global.daysInYear) * 100)}% of Year)</div>
            </div>
         </div>

         {/* UPDATED STATS ROW TO SHOW ACTUAL NET DOLLARS */}
         <div className="mt-8 grid grid-cols-3 gap-4 border-t border-gray-100 dark:border-slate-800 pt-6">
           <div><span className="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Time Elapsed</span><span className="text-xl font-black text-gray-800 dark:text-slate-200">{Math.round((ytdOverviewData.global.daysPassed / ytdOverviewData.global.daysInYear) * 100)}%</span></div>
           <div>
             <span className="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Net Premium to Goal</span>
             <span className="text-xl font-black text-indigo-600 dark:text-indigo-400">
               ${Math.round(ytdOverviewData.global.netYtdPremium).toLocaleString()} 
               <span className="text-sm font-bold text-gray-400 ml-2">{premiumGoalPct === null ? "(no goal set)" : `(${Math.round(premiumGoalPct)}%)`}</span>
             </span>
           </div>
           <div><span className="block text-xs font-bold text-gray-400 uppercase tracking-wider mb-1">Pacing Status</span>{premiumGoalPct === null ? <span className="text-xl font-black text-gray-500 dark:text-slate-400">NO GOAL SET</span> : premiumGoalPct >= ((ytdOverviewData.global.daysPassed / ytdOverviewData.global.daysInYear) * 100) ? <span className="text-xl font-black text-green-500">AHEAD OF PACE</span> : <span className="text-xl font-black text-red-500">BEHIND PACE</span>}</div>
         </div>
      </div>
    </div>
  );
}