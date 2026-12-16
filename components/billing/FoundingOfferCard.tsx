"use client";

import { Check, Sparkles } from "lucide-react";
import { currentOffer, OFFER_DISPLAY, type Beta2Availability, type BillingInterval } from "../../utils/billingPlans";

const usd = (n: number) => `$${n.toLocaleString()}`;

/** "X of 20 Founding Spots Left" — or a full / retail state. */
export function FoundingSpotsBadge({ availability, onDark = false }: { availability: Beta2Availability | null; onDark?: boolean }) {
  if (!availability) return null;
  const offer = currentOffer(availability);
  const label =
    offer === "beta_2"
      ? `${availability.remaining} of ${availability.cap} Founding Spots Left`
      : availability.active_cohort === "retail"
      ? "Standard Pricing"
      : "Founding Cohort Full";
  const tone =
    offer === "beta_2"
      ? onDark
        ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
        : "bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
      : onDark
      ? "bg-amber-500/15 border-amber-500/30 text-amber-300"
      : "bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${tone}`}>
      <Sparkles size={12} aria-hidden /> {label}
    </span>
  );
}

/**
 * The Beta 2.0 founding offer (or the standard retail offer once it's active). Display only — Stripe charges
 * the configured Price ids, chosen server-side.
 */
export default function FoundingOfferCard({
  availability,
  interval,
  onIntervalChange,
  onDark = false,
}: {
  availability: Beta2Availability | null;
  interval: BillingInterval;
  onIntervalChange?: (next: BillingInterval) => void;
  onDark?: boolean;
}) {
  const offer = currentOffer(availability);
  const trialDays = availability?.trial_days ?? 60;
  const retail = offer === "retail";
  const annual = !retail && interval === "year";

  const ink = onDark ? "text-white" : "text-gray-900 dark:text-slate-100";
  const muted = onDark ? "text-slate-400" : "text-gray-500 dark:text-slate-400";
  const strike = onDark ? "text-slate-400 line-through" : "text-gray-500 dark:text-slate-400 line-through";
  const accent = onDark ? "text-emerald-300" : "text-emerald-700 dark:text-emerald-300";
  const frame = onDark
    ? "border-slate-700 bg-slate-900/60"
    : "border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900";

  const features = [
    "Unlimited team members",
    `1 office included, +${usd(annual ? OFFER_DISPLAY.officeAnnual : OFFER_DISPLAY.officeMonthly)}/${annual ? "yr" : "mo"} per extra office`,
    retail ? "Full platform access" : "Price locked for life",
  ];

  return (
    <div className={`rounded-2xl border p-5 ${frame}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <p className={`text-xs font-bold uppercase tracking-wider ${muted}`}>{retail ? "Centravity" : "Beta 2.0 Founding Offer"}</p>
        <FoundingSpotsBadge availability={availability} onDark={onDark} />
      </div>

      {!retail && onIntervalChange && (
        <div className={`mb-4 inline-flex rounded-lg p-1 ${onDark ? "bg-slate-800" : "bg-gray-100 dark:bg-slate-800"}`} role="group" aria-label="Billing interval">
          {(["month", "year"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => onIntervalChange(value)}
              aria-pressed={interval === value}
              className={`rounded-md px-3 py-1.5 text-xs font-bold transition-colors ${
                interval === value
                  ? onDark
                    ? "bg-slate-700 text-white"
                    : "bg-white dark:bg-slate-700 text-gray-900 dark:text-slate-100 shadow-sm"
                  : onDark
                  ? "text-slate-400 hover:text-slate-200"
                  : "text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200"
              }`}
            >
              {value === "month" ? "Monthly" : "Annual (2 months free)"}
            </button>
          ))}
        </div>
      )}

      {retail ? (
        <div className="space-y-1">
          <p className={`text-3xl font-black ${ink}`}>
            {usd(OFFER_DISPLAY.retailMonthly)}<span className={`text-base font-bold ${muted}`}>/mo</span>
          </p>
          <p className={`text-sm font-semibold ${muted}`}>+ {usd(OFFER_DISPLAY.retailSetup)} one-time setup</p>
        </div>
      ) : (
        <div className="space-y-1.5">
          <p className={`text-sm font-bold ${strike}`}>{annual ? `${usd(OFFER_DISPLAY.retailMonthly * 12)}/yr` : `${usd(OFFER_DISPLAY.retailMonthly)}/mo`}</p>
          <p className={`text-3xl font-black ${ink}`}>
            {annual ? usd(OFFER_DISPLAY.beta2Annual) : usd(OFFER_DISPLAY.beta2Monthly)}
            <span className={`text-base font-bold ${muted}`}>/{annual ? "yr" : "mo"}</span>
            <span className={`ml-2 text-sm font-bold ${accent}`}>Locked for Life</span>
          </p>
          <p className={`text-sm font-semibold ${ink}`}>
            <span className={strike}>{usd(OFFER_DISPLAY.retailSetup)} Setup</span> <span className={accent}>$0 Setup</span>
          </p>
          {trialDays > 0 && <p className={`text-sm font-bold ${accent}`}>{trialDays} Days Free ($0 Due Today)</p>}
        </div>
      )}

      <ul className="mt-4 space-y-1.5">
        {features.map((f) => (
          <li key={f} className={`flex items-start gap-2 text-sm ${onDark ? "text-slate-300" : "text-gray-600 dark:text-slate-300"}`}>
            <Check size={16} className={`mt-0.5 shrink-0 ${accent}`} aria-hidden /> {f}
          </li>
        ))}
      </ul>
    </div>
  );
}
