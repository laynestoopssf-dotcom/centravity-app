"use client";

import React from "react";
import FormattedNumberInput from "../ui/FormattedNumberInput";
import InfoTooltip from "../ui/InfoTooltip";
import {
  IPS_COMP_SCHEDULE_LABELS,
  compSchedulesForLicensing,
  type IpsCompSchedule,
  type IpsLicensing,
} from "../../utils/ipsCommissionMath";

const IPS_CONTROL_CLS =
  "w-full p-2.5 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 rounded-lg outline-none focus:ring-2 focus:ring-teal-600 text-sm font-bold text-gray-900 dark:text-slate-100 dark:placeholder:text-slate-400";
const IPS_LABEL_CLS = "flex items-center gap-1 text-[10px] font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider mb-1";

export interface IpsCompDraft {
  schedule: IpsCompSchedule;
  /** Percent; "" = use the schedule. */
  customUpfront: number | "";
  /** Percent per year; "" = use the schedule. */
  customTrail: number | "";
  nonCommissionable: number | "";
}

export const toNullableRate = (v: number | "") => (v === "" ? null : Number(v));

/** Commission schedule + per-account overrides, shared by Log New IPS Account and Edit Commission. */
export default function IpsCompFields({
  accountType,
  licensing,
  value,
  onChange,
}: {
  accountType: string;
  licensing: IpsLicensing;
  value: IpsCompDraft;
  onChange: (next: IpsCompDraft) => void;
}) {
  const schedules = compSchedulesForLicensing(accountType, licensing);
  const set = <K extends keyof IpsCompDraft>(k: K, v: IpsCompDraft[K]) => onChange({ ...value, [k]: v });
  const isAdvisory = value.schedule === "advisory_aum";
  const isZero = value.schedule === "zero_comp";

  return (
    <div className="rounded-xl border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800/40 p-3 space-y-3">
      <div>
        <label className={IPS_LABEL_CLS}>
          Commission Schedule
          <InfoTooltip text="Defaults from the account type. Rates come from Settings → IPS & Securities." />
        </label>
        <select value={value.schedule} onChange={(e) => set("schedule", e.target.value as IpsCompSchedule)} className={IPS_CONTROL_CLS}>
          {schedules.map((s) => (
            <option key={s} value={s}>
              {IPS_COMP_SCHEDULE_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      {!isZero && (
        <div className="grid grid-cols-2 gap-3">
          {!isAdvisory && (
            <div>
              <label className={IPS_LABEL_CLS}>
                Custom Upfront %
                <InfoTooltip text="Overrides the breakpoint tier for every purchase on this account (e.g. 0 for a NAV transfer). Leave blank to use the schedule." />
              </label>
              <FormattedNumberInput allowDecimal prefix="" value={value.customUpfront} onChange={(v) => set("customUpfront", v)} placeholder="Schedule" className={IPS_CONTROL_CLS} />
            </div>
          )}
          <div className={isAdvisory ? "col-span-2" : ""}>
            <label className={IPS_LABEL_CLS}>
              {isAdvisory ? "Custom Annual Advisory Fee %" : "Custom Annual Trail %"}
              <InfoTooltip text="Leave blank to use the schedule." />
            </label>
            <FormattedNumberInput allowDecimal prefix="" value={value.customTrail} onChange={(v) => set("customTrail", v)} placeholder="Schedule" className={IPS_CONTROL_CLS} />
          </div>
        </div>
      )}
      <div>
        <label className={IPS_LABEL_CLS}>
          Non-Commissionable Amount
          <InfoTooltip text="Dollars (e.g. a NAV transfer) that earn $0 commission and never count toward IPS New Money or Roam Credits. Applied to the account's earliest purchases first." />
        </label>
        <FormattedNumberInput allowDecimal value={value.nonCommissionable} onChange={(v) => set("nonCommissionable", v)} placeholder="$0" className={IPS_CONTROL_CLS} />
      </div>
    </div>
  );
}
