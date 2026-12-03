import React from "react";
import { DollarSign, RefreshCw, TrendingUp, Target } from "lucide-react";
import InfoTooltip from "./ui/InfoTooltip";
import { formatDollars } from "../utils/formatNumber";
import Aec2PacingScorecard from "./aec/Aec2PacingScorecard";
import type { Aec2OfficeScorecard } from "../utils/aec2Math";

// aec2Scorecards is non-null from calendar year 2027 (AEC 2.0); through Dec 31, 2026 the legacy 3-bucket
// scorecard below stays exactly as it was.
export default function RevenueTab({ revenueOverviewData, agencySettings, primaryOffice, customTargets, aec2Scorecards, ipsLicensing }: any) {
  const ipsOn = !!ipsLicensing?.productionUnlocked;
  const vulOn = !!ipsLicensing?.vulSplit;
  const isAec2 = Array.isArray(aec2Scorecards);
  const money = (n: any) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.round(v).toLocaleString() : "0";
  };

  // vc_min_*/vc_max_*/current_vc_rate are per-office settings (Settings → Office Locations
  // writes them onto `offices`, never onto `agencies`) — fall back to the primary office's
  // live values before the perpetually-stale/unset agencySettings columns, so these display
  // labels never drift from the actual $ math driving the numbers above.
  const rate = (field: string, fallback = 0) => primaryOffice?.[field] ?? agencySettings?.[field] ?? fallback;

  // Explicit mapping to the exact keys calculateRev()/calculateEnterpriseBookAndRenewals()
  // emit on the `global` node — destructuring (with safe defaults) instead of deep property
  // access on `revenueOverviewData.global.*` avoids silently rendering blank/undefined if the
  // shape ever shifts, and makes the prop → UI contract explicit at a glance.
  const {
    name: enterpriseName = "Enterprise Global",
    totalBookPremium = 0,
    totalNbRev = 0,
    // "Net Renewals" below is strictly isolated to the Auto/Fire/Commercial (P&C) book so it
    // can be sanity-checked directly against Book Premium × (Base + VC) rate — Life/Health
    // renewal revenue is real and still counted in the grand total, just surfaced in its own
    // "Life/Health Renewals" tile instead of being silently blended in and looking like an
    // unexplained overage.
    pncRenRev = 0,
    lifeHealthRenRev = 0,
    totalAgencyRev = 0,
    pncRev = 0,
    lifeRev = 0,
    vulRev = 0,
    ipsUpfrontRev = 0,
    ipsOngoingRev = 0,
    ipsExistingBookRev = 0,
  } = revenueOverviewData?.global || {};

  return (
    <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-300 pb-12">
      <header>
        <h2 className="text-3xl font-bold text-gray-900 dark:text-slate-100 flex items-center gap-3">
          <DollarSign size={32} className="text-emerald-600" /> Revenue &amp; Additional Earned Comp
        </h2>
        <p className="text-gray-500 dark:text-slate-400 mt-1">Track actual agency cash flow, renewal book decay, and your pace toward next year&apos;s Additional Earned Comp (AEC) tier.</p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="md:col-span-2 bg-gradient-to-br from-emerald-900 to-gray-900 rounded-2xl shadow-lg border border-emerald-800 p-8 flex flex-col justify-center text-white relative overflow-hidden">
          <div className="absolute top-0 right-0 p-6 opacity-10 pointer-events-none"><DollarSign size={150} /></div>
          <h3 className="text-sm font-bold text-emerald-400 mb-2 uppercase tracking-wider">{enterpriseName} Estimated Revenue</h3>
          <div className="text-6xl font-black mb-4">${money(totalAgencyRev)}</div>
          <div className="flex flex-wrap gap-6 mt-2 border-t border-emerald-800/50 pt-4">
             <div>
               <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase">Annual Book Premium</p>
               <p className="text-xl font-bold">${money(totalBookPremium)}</p>
             </div>
             <div>
               <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase">New Business</p>
               <p className="text-xl font-bold">${money(totalNbRev)}</p>
             </div>
             <div>
               <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase flex items-center gap-1">
                 Net Renewals (P&amp;C)
                 <InfoTooltip text="Renewal commission from the Property & Casualty (P&C) book only - Auto, Fire, and Commercial. Life/Health renewal revenue is tracked separately in the tile to the right." />
               </p>
               <p className="text-xl font-bold">${money(pncRenRev)}</p>
             </div>
             <div>
               <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase">Life/Health Renewals</p>
               <p className="text-xl font-bold">${money(lifeHealthRenRev)}</p>
             </div>
          </div>
          {(ipsOn || vulOn) && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-4 border-t border-emerald-800/50 pt-4">
              <div>
                <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase">P&amp;C</p>
                <p className="text-lg font-bold">${money(pncRev)}</p>
              </div>
              <div>
                <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase flex items-center gap-1">
                  Life &amp; Health{vulOn ? " (incl. VUL)" : ""}
                  {vulOn && <InfoTooltip text={`VUL is paid on the target / excess split as premium is collected: $${money(vulRev)} so far this year. It's excluded from the base Life rate so it's never counted twice.`} />}
                </p>
                <p className="text-lg font-bold">${money(lifeRev)}</p>
              </div>
              {ipsOn && (
                <>
                  <div>
                    <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase flex items-center gap-1">
                      IPS Upfront
                      <InfoTooltip text="Year-to-date upfront commission on IPS purchases (lump sums and monthly drafts), from Settings → IPS & Securities." />
                    </p>
                    <p className="text-lg font-bold">${money(ipsUpfrontRev)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-emerald-300 font-semibold mb-1 uppercase flex items-center gap-1">
                      IPS Ongoing &amp; Advisory
                      <InfoTooltip text={`Year-to-date trails and advisory fees on IPS accounts logged here, plus $${money(ipsExistingBookRev)}/yr from the existing books in Settings → IPS & Securities. Each dollar is counted once.`} />
                    </p>
                    <p className="text-lg font-bold">${money(ipsOngoingRev)}</p>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {agencySettings?.target_vc_active && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-100 dark:border-slate-800 p-6 flex flex-col justify-center text-center">
           <h3 className="text-sm font-bold text-gray-500 dark:text-slate-400 mb-4 uppercase tracking-wider flex items-center justify-center gap-1.5">
             {isAec2 ? "Current Base AEC Rate" : "Current Additional Earned Comp (AEC) Rate"}
             <InfoTooltip
               text={
                 isAec2
                   ? "The AEC rate currently applied to Auto & Fire base commissions in the revenue estimate. The AEC 2.0 scorecard below shows what this year's production is earning toward next year's rate."
                   : "Additional Earned Comp is the extra 0-3% commission bump earned on top of base rates, based on Auto/Fire app growth plus Financial Services commission. See the pacing scorecard below for the breakdown."
               }
             />
           </h3>
           
           {/* If Multiple Locations, stack them */}
           {revenueOverviewData.locations.length > 1 ? (
             <div className="flex flex-col gap-2">
               {revenueOverviewData.locations.map((loc: any, i: number) => (
                 <div key={i} className="flex justify-between items-center bg-gray-50 dark:bg-slate-800/50 p-2.5 rounded-lg border border-gray-200 dark:border-slate-800">
                    <span className="text-xs font-bold text-gray-600 dark:text-slate-400">{loc.name}</span>
                    <span className="text-xl font-black text-gray-900 dark:text-slate-100">{rate('current_vc_rate')}%</span>
                 </div>
               ))}
             </div>
           ) : (
             <>
               <div className="text-5xl font-black text-gray-900 dark:text-slate-100 mb-2">{rate('current_vc_rate')}%</div>
               <p className="text-sm text-gray-500 dark:text-slate-400 font-medium">Applied to Auto & Fire base commissions.</p>
             </>
           )}
        </div>
        )}
      </div>

      {/* Corporate Targets toggle (Settings -> Corporate Targets, agencies.target_vc_active) -
          defaults off for carrier-agnostic compliance; an owner opts in explicitly. */}
      {agencySettings?.target_vc_active && isAec2 && (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-8">
         <h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 mb-2 flex items-center gap-2">
           <RefreshCw size={24} className="text-blue-600"/> AEC 2.0 Pacing Scorecard
           <InfoTooltip text="Each row earns along a straight line from its Min to its Max, up to its Available Rate. The FS P&C Production gate must be met before the Life and IPS rows pay out. The total is capped at the Max Total Rate Cap." />
         </h3>
         <p className="text-gray-500 dark:text-slate-400 mb-8 max-w-3xl">Where each office stands today (Earned YTD) and where its current run rate lands by December 31st (Year-End Pace). Benchmarks come from Settings → Office Locations → Additional Earned Comp, or a deployed Annual Plan.</p>
         <div className="space-y-6">
           {(aec2Scorecards as Aec2OfficeScorecard[]).map((s) => (
             <Aec2PacingScorecard key={s.officeId} data={s} />
           ))}
         </div>
      </div>
      )}

      {agencySettings?.target_vc_active && !isAec2 && (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-8">
         <h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 mb-2 flex items-center gap-2">
           <RefreshCw size={24} className="text-blue-600"/> 2027 Additional Earned Comp (AEC) Pacing Scorecard
           <InfoTooltip text="Shows how close each office is to the 3% Additional Earned Comp cap, both where you stand today (AEC Earned YTD) and where your current run rate projects you to land by December 31st (Year-End Pace)." />
         </h3>
         <p className="text-gray-500 dark:text-slate-400 mb-8 max-w-3xl">Your projected Additional Earned Comp for next year is based on Year-to-Date (YTD) Net Gain. Auto and Fire contribute up to 1% each. Financial Services (FS) Commission (Life, Health, IPS) contributes up to 2%. Max total cap is 3%.</p>

         <div className="space-y-6">
            {/* MAP OVER LOCATIONS FOR INDIVIDUAL SCORECARDS */}
            {revenueOverviewData.locations.map((locData: any, idx: number) => (
              <div key={`vc-${idx}`} className="bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 p-6">
                <h4 className="text-lg font-bold text-gray-800 dark:text-slate-200 mb-4">{locData.name} Pacing</h4>
                <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
                  
                  {/* Projected VC Module with RUN RATE */}
                  <div className="lg:col-span-1 bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 p-5 text-center flex flex-col justify-center shadow-sm relative overflow-hidden">
                    <p className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-2">AEC Earned Year-to-Date</p>
                    <div className={`text-4xl font-black ${locData.projectedVc >= 3.0 ? 'text-green-500' : 'text-gray-900 dark:text-slate-100'}`}>+{locData.projectedVc.toFixed(2)}%</div>
                    
                    <div className="mt-5 pt-5 border-t border-gray-100 dark:border-slate-800">
                      <p className="text-[10px] font-bold text-blue-500 uppercase tracking-wider mb-1 flex items-center justify-center gap-1"><TrendingUp size={12}/> Year-End Pace</p>
                      <div className={`text-2xl font-black ${locData.runRateProjectedVc >= 3.0 ? 'text-green-500' : 'text-blue-600 dark:text-blue-400'}`}>+{locData.runRateProjectedVc.toFixed(2)}%</div>
                      {locData.runRateProjectedVc >= 3.0 && <p className="text-[9px] font-bold text-green-600 mt-1 uppercase bg-green-50 dark:bg-green-500/10 rounded py-0.5 border border-green-100 dark:border-green-500/30">Pacing to Max Cap!</p>}
                    </div>
                  </div>

                  {/* LOB Gain Calculators with RUN RATES */}
                  <div className="lg:col-span-3 grid grid-cols-1 md:grid-cols-3 gap-4">
                      
                      <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                        <div>
                          <div className="flex justify-between items-center mb-2"><span className="font-bold text-sm text-gray-800 dark:text-slate-200">Auto Gain</span><span className="text-base font-black text-gray-900 dark:text-slate-100">+{locData.autoVc.toFixed(2)}%</span></div>
                          <div className="w-full bg-gray-100 dark:bg-slate-800 h-2 rounded-full mb-3 overflow-hidden">
                            <div className="bg-blue-500 h-full rounded-full transition-all duration-1000" style={{width: `${(locData.autoVc / 1.0) * 100}%`}}></div>
                          </div>
                          <div className="flex justify-between text-[10px] font-bold text-gray-400 mb-4"><span>Min: {rate('vc_min_auto_gain')}</span><span className="text-gray-900 dark:text-slate-100">YTD: {locData.netYtdAutoApps}</span><span>Max: {rate('vc_max_auto_gain', 100)}</span></div>
                        </div>
                        <div className="bg-blue-50 dark:bg-blue-500/10 border border-blue-100 dark:border-blue-500/30 rounded-lg p-2 text-center">
                          <span className="text-[10px] font-bold text-blue-700 dark:text-blue-300 uppercase">Pacing: {locData.runRateAutoApps} Apps <span className="font-black opacity-70">(+{locData.runRateAutoVc.toFixed(2)}%)</span></span>
                        </div>
                      </div>

                      <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                        <div>
                          <div className="flex justify-between items-center mb-2"><span className="font-bold text-sm text-gray-800 dark:text-slate-200">Fire Gain</span><span className="text-base font-black text-gray-900 dark:text-slate-100">+{locData.fireVc.toFixed(2)}%</span></div>
                          <div className="w-full bg-gray-100 dark:bg-slate-800 h-2 rounded-full mb-3 overflow-hidden">
                            <div className="bg-red-500 h-full rounded-full transition-all duration-1000" style={{width: `${(locData.fireVc / 1.0) * 100}%`}}></div>
                          </div>
                          <div className="flex justify-between text-[10px] font-bold text-gray-400 mb-4"><span>Min: {rate('vc_min_fire_gain')}</span><span className="text-gray-900 dark:text-slate-100">YTD: {locData.netYtdFireApps}</span><span>Max: {rate('vc_max_fire_gain', 100)}</span></div>
                        </div>
                        <div className="bg-red-50 dark:bg-red-500/10 border border-red-100 dark:border-red-500/30 rounded-lg p-2 text-center">
                          <span className="text-[10px] font-bold text-red-700 dark:text-red-300 uppercase">Pacing: {locData.runRateFireApps} Apps <span className="font-black opacity-70">(+{locData.runRateFireVc.toFixed(2)}%)</span></span>
                        </div>
                      </div>

                      <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                        <div>
                          <div className="flex justify-between items-center mb-2"><span className="font-bold text-sm text-gray-800 dark:text-slate-200">Financial Services (FS) Commission</span><span className="text-base font-black text-gray-900 dark:text-slate-100">+{locData.fsVc.toFixed(2)}%</span></div>
                          <div className="w-full bg-gray-100 dark:bg-slate-800 h-2 rounded-full mb-3 overflow-hidden">
                            <div className="bg-emerald-500 h-full rounded-full transition-all duration-1000" style={{width: `${(locData.fsVc / 2.0) * 100}%`}}></div>
                          </div>
                          <div className="flex justify-between text-[10px] font-bold text-gray-400 mb-4"><span>Min: {formatDollars(rate('vc_min_fs_comm'))}</span><span className="text-gray-900 dark:text-slate-100">YTD: {formatDollars(locData.ytdFsComm)}</span><span>Max: {formatDollars(rate('vc_max_fs_comm', 10000))}</span></div>
                        </div>
                        <div className="bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-100 dark:border-emerald-500/30 rounded-lg p-2 text-center">
                          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 uppercase">Pacing: ${Math.round(locData.runRateFsComm).toLocaleString()} <span className="font-black opacity-70">(+{locData.runRateFsVc.toFixed(2)}%)</span></span>
                        </div>
                      </div>

                  </div>
                </div>
              </div>
            ))}
         </div>
      </div>
      )}

      {!agencySettings?.target_vc_active && (
        <div className="bg-gray-50 dark:bg-slate-800/50 border border-dashed border-gray-200 dark:border-slate-800 rounded-2xl p-10 text-center">
          <p className="text-sm font-semibold text-gray-400">Additional Earned Comp (AEC) Target Tracking is currently disabled for this agency.</p>
          <p className="text-xs text-gray-400 mt-1">An owner can turn it on under Settings → Corporate Targets.</p>
        </div>
      )}

      {/* CUSTOM CORPORATE TARGETS (Settings -> Corporate Targets -> Custom Target Builder) -
          only the owner-only subset routed to display_location = 'revenue' ever reaches this
          component; team-visible targets render on the Scoreboard tab instead. This section is
          independent of the target_vc_active toggle above - it always shows if any exist. */}
      {customTargets && customTargets.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-100 dark:border-slate-800 shadow-sm p-8">
          <h3 className="text-xl font-bold text-gray-900 dark:text-slate-100 mb-1 flex items-center gap-2"><Target size={22} className="text-indigo-600 dark:text-indigo-400"/> Custom Targets</h3>
          <p className="text-gray-500 dark:text-slate-400 mb-6 max-w-3xl text-sm">Owner-only goals defined in Settings → Corporate Targets. Not visible to the team on the Scoreboard.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {customTargets.map((t: any) => (
              <div key={t.id} className="bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 p-5">
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <h4 className="font-bold text-gray-900 dark:text-slate-100 text-sm">{t.name}</h4>
                    <p className="text-[10px] text-gray-400 font-semibold uppercase tracking-wide mt-0.5">{t.metricLabel} • {t.periodLabel} • {t.officeName}</p>
                  </div>
                  {t.pct >= 100 && <span className="text-[10px] font-bold uppercase bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-300 px-2 py-1 rounded-full shrink-0">Hit!</span>}
                </div>
                <div className="flex justify-between items-end mb-2">
                  <span className="text-2xl font-black text-gray-900 dark:text-slate-100">{t.isCurrency ? `$${Math.round(t.current).toLocaleString()}` : Math.round(t.current).toLocaleString()}</span>
                  <span className="text-xs font-bold text-gray-400">/ {t.isCurrency ? `$${Number(t.target_value).toLocaleString()}` : Number(t.target_value).toLocaleString()}</span>
                </div>
                <div className="w-full bg-gray-100 dark:bg-slate-800 h-2.5 rounded-full overflow-hidden">
                  <div className={`h-full rounded-full transition-all duration-1000 ${t.pct >= 100 ? 'bg-green-500' : 'bg-indigo-500'}`} style={{ width: `${t.pct}%` }} />
                </div>
                {t.earnedCredits > 0 && (
                  <p className="text-[10px] font-bold text-cyan-600 dark:text-cyan-400 mt-2">Base {t.isCurrency ? `$${Math.round(t.raw).toLocaleString()}` : Math.round(t.raw).toLocaleString()} + {t.isCurrency ? `$${Math.round(t.earnedCredits).toLocaleString()}` : Math.round(t.earnedCredits).toLocaleString()} bonus credits from linked promos</p>
                )}
                {Array.isArray(t.tiers) && t.tiers.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2.5 pt-2.5 border-t border-gray-200 dark:border-slate-800">
                    {t.tiers.map((tier: any) => {
                      const hit = (t.tiersAchieved || []).some((a: any) => a.id === tier.id);
                      return (
                        <span key={tier.id} className={`text-[9px] font-bold uppercase px-2 py-1 rounded-full ${hit ? 'bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-300' : 'bg-gray-200 dark:bg-slate-700 text-gray-500 dark:text-slate-200'}`}>
                          {hit ? '✓ ' : ''}{tier.name}
                        </span>
                      );
                    })}
                  </div>
                )}
                {t.feedsIntoName && (
                  <p className="text-[10px] font-bold text-purple-500 dark:text-purple-400 mt-2">→ Feeds into &quot;{t.feedsIntoName}&quot;</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}