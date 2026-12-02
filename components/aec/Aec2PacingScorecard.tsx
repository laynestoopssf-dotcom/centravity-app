import React from "react";
import { Lock, LockOpen, TrendingUp, Gauge } from "lucide-react";
import InfoTooltip from "../ui/InfoTooltip";
import { formatDollars, formatNumber } from "../../utils/formatNumber";
import {
  AEC2_EARNING_ROWS,
  AEC2_ROW_BY_KEY,
  type Aec2OfficeScorecard,
  type Aec2RowSpec,
} from "../../utils/aec2Math";

type Tone = "light" | "dark";

const TONES = {
  light: {
    panel: "bg-gray-50 dark:bg-slate-800/50 rounded-xl border border-gray-200 dark:border-slate-800 p-6",
    card: "bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-xl shadow-sm",
    title: "text-gray-800 dark:text-slate-200",
    strong: "text-gray-900 dark:text-slate-100",
    muted: "text-gray-400",
    sub: "text-gray-500 dark:text-slate-400",
    track: "bg-gray-100 dark:bg-slate-800",
    divider: "border-gray-100 dark:border-slate-800",
    lockedCard: "bg-gray-50 dark:bg-slate-800/50 border border-dashed border-gray-300 dark:border-slate-700 rounded-xl",
  },
  dark: {
    panel: "bg-slate-900/60 rounded-xl border border-slate-800 p-5",
    card: "bg-slate-900 border border-slate-800 rounded-xl",
    title: "text-slate-100",
    strong: "text-white",
    muted: "text-slate-500 dark:text-slate-400",
    sub: "text-slate-400",
    track: "bg-slate-800",
    divider: "border-slate-800",
    lockedCard: "bg-slate-900/40 border border-dashed border-slate-700 rounded-xl",
  },
} as const;

const pct = (v: number) => `${v.toFixed(2)}%`;
const fmt = (spec: Aec2RowSpec, v: number | null | undefined) =>
  v == null ? "-" : spec.unit === "dollars" ? formatDollars(v) : formatNumber(v);
const position = (v: number, min: number, max: number) => Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));

export default function Aec2PacingScorecard({ data, tone = "light" }: { data: Aec2OfficeScorecard; tone?: Tone }) {
  const t = TONES[tone];
  const { scorecard } = data;
  const { config, ytd, pace } = scorecard;
  const cap = config.max_rate_cap;
  const gateSpec = AEC2_ROW_BY_KEY.fs_pc_production;
  const gateMin = ytd.gate.min;

  return (
    <div className={t.panel}>
      <h4 className={`text-lg font-bold mb-4 ${t.title}`}>{data.officeName} · AEC 2.0 Pacing</h4>

      {!scorecard.configured && (
        <p className={`text-xs font-semibold mb-4 ${t.sub}`}>
          No AEC 2.0 benchmarks are set for this office yet - every row shows 0.00% until a Min and Max are entered in Settings → Office Locations (or a 2027 Annual Plan is pushed live).
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Summary */}
        <div className={`${t.card} lg:col-span-1 p-5 text-center flex flex-col justify-center`}>
          <p className={`text-xs font-bold uppercase tracking-wider mb-2 ${t.sub}`}>AEC 2.0 Earned YTD</p>
          <div className={`text-4xl font-black ${ytd.capped ? "text-green-500" : t.strong}`}>+{pct(ytd.total)}</div>
          <div className={`mt-5 pt-5 border-t ${t.divider}`}>
            <p className="text-[10px] font-bold text-blue-500 uppercase tracking-wider mb-1 flex items-center justify-center gap-1">
              <TrendingUp size={12} /> Year-End Pace
            </p>
            <div className={`text-2xl font-black ${pace.capped ? "text-green-500" : "text-blue-500"}`}>+{pct(pace.total)}</div>
          </div>
          <div className={`mt-4 text-[10px] font-bold uppercase rounded py-1 px-2 flex items-center justify-center gap-1 ${pace.capped || ytd.capped ? "bg-green-50 dark:bg-green-500/10 text-green-700 dark:text-green-300 border border-green-100 dark:border-green-500/30" : `${t.sub} border ${t.divider}`}`}>
            <Gauge size={12} />
            {ytd.capped ? `Capped at ${pct(cap)}` : pace.capped ? `Pacing to ${pct(cap)} cap` : `Cap ${pct(cap)} · Max attainable ${pct(scorecard.maxAttainable)}`}
          </div>
          {(ytd.rawTotal > cap || pace.rawTotal > cap) && (
            <p className={`text-[10px] font-semibold mt-2 ${t.muted}`}>
              Rows sum to {pct(Math.max(ytd.rawTotal, pace.rawTotal))} before the cap.
            </p>
          )}
        </div>

        <div className="lg:col-span-3 space-y-4">
          {/* Gate */}
          <div className={`${t.card} p-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <span className={`font-bold text-sm flex items-center gap-1.5 ${t.title}`}>
                {ytd.gate.unlocked ? <LockOpen size={14} className="text-green-500" /> : <Lock size={14} className="text-amber-500" />}
                {gateSpec.label}
                <InfoTooltip text={`${gateSpec.source}. While locked, Life PIF Gain, Net Paid Life Policies, Life Premium Credits and IPS New Money earn 0% (their would-be rate is shown).`} />
              </span>
              <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${ytd.gate.unlocked ? "bg-green-50 dark:bg-green-500/10 text-green-700 dark:text-green-300" : "bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300"}`}>
                {gateMin == null ? "No gate set" : ytd.gate.unlocked ? "Unlocked" : "Locked"}
              </span>
            </div>
            <div className={`w-full h-2 rounded-full overflow-hidden ${t.track}`}>
              <div
                className={`h-full rounded-full transition-all duration-1000 ${ytd.gate.unlocked ? "bg-green-500" : "bg-amber-500"}`}
                style={{ width: `${gateMin == null || gateMin <= 0 ? 100 : Math.min(100, (ytd.gate.actual / gateMin) * 100)}%` }}
              />
            </div>
            <div className={`flex justify-between text-[10px] font-bold mt-2 ${t.muted}`}>
              <span className={t.strong}>YTD: {formatNumber(ytd.gate.actual)} apps</span>
              <span>Pacing: {formatNumber(pace.gate.actual)} {gateMin != null && (pace.gate.unlocked ? "(unlocks)" : "(short)")}</span>
              <span>Min: {gateMin == null ? "-" : formatNumber(gateMin)}</span>
            </div>
          </div>

          {/* Earning rows */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {AEC2_EARNING_ROWS.map((spec) => {
              const b = config.benchmarks[spec.key];
              const y = ytd.rows[spec.key];
              const p = pace.rows[spec.key];
              const rate = b.available_rate ?? 0;
              const ranged = b.min != null && b.max != null && b.max > b.min;
              return (
                <div key={spec.key} className={`${y.locked ? t.lockedCard : t.card} p-4 flex flex-col justify-between`}>
                  <div>
                    <div className="flex justify-between items-center mb-2 gap-2">
                      <span className={`font-bold text-sm flex items-center gap-1.5 ${t.title}`}>
                        {spec.label}
                        <InfoTooltip text={spec.source} />
                      </span>
                      <span className={`text-base font-black ${y.locked ? t.muted : t.strong}`}>+{pct(y.earned)}</span>
                    </div>
                    <div className={`relative w-full h-2 rounded-full mb-3 ${t.track}`}>
                      {ranged && (
                        <div
                          className={`h-full rounded-full transition-all duration-1000 ${y.locked ? "bg-gray-400" : "bg-indigo-500"}`}
                          style={{ width: `${position(y.actual, b.min!, b.max!)}%` }}
                        />
                      )}
                      {ranged && spec.hasTarget && b.target != null && (
                        <div
                          className="absolute -top-1 h-4 w-0.5 bg-amber-500"
                          style={{ left: `${position(b.target, b.min!, b.max!)}%` }}
                          title={`Target: ${fmt(spec, b.target)}`}
                        />
                      )}
                    </div>
                    <div className={`flex justify-between text-[10px] font-bold mb-3 ${t.muted}`}>
                      <span>Min: {fmt(spec, b.min)}</span>
                      {spec.hasTarget && <span className="text-amber-500">Target: {fmt(spec, b.target)}</span>}
                      <span className={t.strong}>YTD: {fmt(spec, y.actual)}</span>
                      <span>Max: {fmt(spec, b.max)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={`text-[10px] font-bold uppercase ${t.sub}`}>Available {pct(rate)}</span>
                    {y.locked ? (
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-300 flex items-center gap-1">
                        <Lock size={10} /> Locked · unlocks +{pct(y.previewRate ?? 0)}
                      </span>
                    ) : y.status === "unset" ? (
                      <span className={`text-[10px] font-bold uppercase ${t.muted}`}>Not configured</span>
                    ) : (
                      <span className="text-[10px] font-bold uppercase text-blue-500">
                        Pacing: {fmt(spec, p.actual)} (+{pct(p.locked ? 0 : p.earned)})
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
