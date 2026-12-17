'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Repeat, Save, Shield, XCircle } from 'lucide-react';
import { supabase } from '../../utils/supabase';
import { getBillingDiagnostics } from '../../app/actions/billing';
import type { BillingDiagnostics } from '../../app/actions/billing.types';
import { COHORT_LABELS, COHORT_TIERS, type CohortTier } from '../../utils/billingPlans';

// Super-admin only. Every read and write goes through a SECURITY DEFINER RPC that re-checks
// is_godmode_admin() and raises 42501 for anyone else (migration 20261216020000), so hiding this card is a
// convenience, not the boundary.

interface Overview {
  settings: { active_cohort: 'beta_2' | 'retail'; beta_2_cap: number; trial_days: number; require_card_upfront: boolean; overflow_behavior: 'waitlist' | 'retail'; updated_at: string };
  claimed: number;
  counts: { beta_1: number; beta_2: number; beta_2_reserved: number; vip_comp: number; retail: number; internal: number };
  agencies: { id: string; name: string; cohort_tier: CohortTier; subscription_status: string | null; trial_ends_at: string | null; checkout_reserved_until: string | null; created_at: string }[];
}

const inputCls = 'w-full rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm font-semibold text-gray-900 dark:text-slate-100 placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500 outline-none';

export default function CohortControlCard({
  showToast,
  onAgencyTierChanged,
}: {
  showToast: (message: string, type?: 'success' | 'error') => void;
  /** Lets the page refresh its own agency's billing view when a super-admin re-tiers it. */
  onAgencyTierChanged?: (agencyId: string, tier: CohortTier) => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ cap: '20', trialDays: '60', requireCard: true, overflow: 'waitlist' as 'waitlist' | 'retail' });
  const [saving, setSaving] = useState(false);
  const [flipping, setFlipping] = useState(false);
  const [tierBusy, setTierBusy] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<BillingDiagnostics | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_get_cohort_overview');
    if (error) {
      setLoadError(error.code === '42501' ? 'Super-admin only.' : 'Could not load cohort settings. Is migration 20261216020000 applied?');
      return;
    }
    const o = data as Overview;
    setLoadError(null);
    setOverview(o);
    setDraft({ cap: String(o.settings.beta_2_cap), trialDays: String(o.settings.trial_days), requireCard: o.settings.require_card_upfront, overflow: o.settings.overflow_behavior });
  }, []);

  useEffect(() => {
    load();
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (!session?.access_token) return;
      const result = await getBillingDiagnostics({ accessToken: session.access_token });
      if (result.success) setDiagnostics(result.diagnostics);
    });
  }, [load]);

  const save = async () => {
    const cap = Number(draft.cap), trialDays = Number(draft.trialDays);
    if (!Number.isInteger(cap) || cap < 0 || !Number.isInteger(trialDays) || trialDays < 0 || trialDays > 730) {
      showToast('Cap must be a whole number and trial days 0-730.', 'error');
      return;
    }
    setSaving(true);
    const { error } = await supabase.rpc('admin_update_cohort_settings', {
      p_beta_2_cap: cap, p_trial_days: trialDays, p_require_card_upfront: draft.requireCard, p_overflow_behavior: draft.overflow,
    });
    setSaving(false);
    if (error) showToast(error.code === '42501' ? 'Super-admin only.' : 'Could not save cohort settings.', 'error');
    else { showToast('Cohort settings saved.', 'success'); load(); }
  };

  const flip = async () => {
    if (!overview) return;
    const next = overview.settings.active_cohort === 'beta_2' ? 'retail' : 'beta_2';
    if (!window.confirm(next === 'retail' ? 'Switch new signups to Standard Retail ($129/mo + $199 setup)?' : 'Switch new signups back to the Beta 2.0 founding offer ($79/mo)?')) return;
    setFlipping(true);
    const { error } = await supabase.rpc('admin_update_cohort_settings', { p_active_cohort: next });
    setFlipping(false);
    if (error) showToast('Could not change the active offer.', 'error');
    else { showToast(next === 'retail' ? 'Active offer: Standard Retail.' : 'Active offer: Beta 2.0.', 'success'); load(); }
  };

  const setTier = async (agencyId: string, tier: CohortTier) => {
    setTierBusy(agencyId);
    const { error } = await supabase.rpc('admin_set_agency_cohort', { p_agency_id: agencyId, p_cohort_tier: tier });
    setTierBusy(null);
    if (error) showToast('Could not change that agency\'s cohort.', 'error');
    else { showToast(`Cohort set to ${COHORT_LABELS[tier]}.`, 'success'); onAgencyTierChanged?.(agencyId, tier); load(); }
  };

  if (loadError) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 p-6 flex items-center gap-3 text-sm text-red-700 dark:text-red-300">
        <AlertCircle size={18} /> {loadError}
      </div>
    );
  }
  if (!overview) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 p-6 flex items-center gap-3 text-sm text-gray-500 dark:text-slate-400">
        <Loader2 size={18} className="animate-spin" /> Loading cohort controls...
      </div>
    );
  }

  const { settings, counts } = overview;
  const cap = settings.beta_2_cap;
  const claimed = overview.claimed;
  const remaining = Math.max(cap - claimed, 0);
  const pct = cap > 0 ? Math.min(100, Math.round((claimed / cap) * 100)) : 100;
  const retailActive = settings.active_cohort === 'retail';
  const missingEnv = diagnostics?.prices.filter((p) => !p.configured || p.reusesLegacyPrice) ?? [];

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 shadow-sm overflow-hidden">
      <div className="p-6 border-b border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-purple-100 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 rounded-lg"><Shield size={20} /></div>
          <div>
            <h3 className="font-bold text-gray-900 dark:text-slate-100">Beta 2.0 Cohort Control</h3>
            <p className="text-xs text-gray-500 dark:text-slate-400">Super-admin only. Founding seats, trial terms and the active public offer.</p>
          </div>
        </div>
        <button type="button" onClick={load} className="text-xs font-bold text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-slate-100 flex items-center gap-1.5">
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      <div className="p-6 space-y-6">
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
            <p className="text-sm font-bold text-gray-900 dark:text-slate-100">
              Beta 2.0 Founding Seats: {claimed} / {cap} Claimed ({remaining} Remaining)
            </p>
            {counts.beta_2_reserved > 0 && (
              <span className="text-xs font-semibold text-amber-700 dark:text-amber-300">{counts.beta_2_reserved} held by open checkouts</span>
            )}
          </div>
          <div className="h-3 w-full rounded-full bg-gray-200 dark:bg-slate-800 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={claimed}>
            <div className={`h-full rounded-full ${pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {([['Beta 1.0 ($50)', counts.beta_1], ['Beta 2.0 ($79)', counts.beta_2], ['VIP Comp', counts.vip_comp], ['Retail ($129)', counts.retail]] as const).map(([label, n]) => (
            <div key={label} className="rounded-xl border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 p-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-slate-400">{label}</p>
              <p className="text-2xl font-black text-gray-900 dark:text-slate-100">{n}</p>
            </div>
          ))}
        </div>

        <div className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${retailActive ? 'border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10' : 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10'}`}>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-gray-600 dark:text-slate-300">Active Offer</p>
            <p className={`text-sm font-bold ${retailActive ? 'text-amber-800 dark:text-amber-200' : 'text-emerald-800 dark:text-emerald-200'}`}>
              {retailActive ? 'Standard Retail ($129/mo + $199 setup)' : 'Beta 2.0 Founding ($79/mo, $0 setup, free trial)'}
            </p>
          </div>
          <button type="button" onClick={flip} disabled={flipping}
            className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-2">
            {flipping ? <Loader2 size={16} className="animate-spin" /> : <Repeat size={16} />}
            Flip to {retailActive ? 'Beta 2.0 ($79)' : 'Standard Retail ($129 + $199)'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="block text-xs font-bold text-gray-600 dark:text-slate-300 mb-1">Max Founding Seats</span>
            <input type="number" min={0} value={draft.cap} onChange={(e) => setDraft((d) => ({ ...d, cap: e.target.value }))} className={inputCls} />
          </label>
          <label className="block">
            <span className="block text-xs font-bold text-gray-600 dark:text-slate-300 mb-1">Trial Days</span>
            <input type="number" min={0} max={730} value={draft.trialDays} onChange={(e) => setDraft((d) => ({ ...d, trialDays: e.target.value }))} className={inputCls} />
          </label>
          <label className="block">
            <span className="block text-xs font-bold text-gray-600 dark:text-slate-300 mb-1">When Full</span>
            <select value={draft.overflow} onChange={(e) => setDraft((d) => ({ ...d, overflow: e.target.value as 'waitlist' | 'retail' }))} className={inputCls}>
              <option value="waitlist">Show Waitlist</option>
              <option value="retail">Auto-Flip to Retail ($129/mo + $199 setup)</option>
            </select>
          </label>
          <label className="flex items-center gap-3 rounded-lg border border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800 px-3 py-2 self-end cursor-pointer">
            <input type="checkbox" checked={draft.requireCard} onChange={(e) => setDraft((d) => ({ ...d, requireCard: e.target.checked }))} className="h-4 w-4 accent-indigo-600" />
            <span className="text-sm font-semibold text-gray-900 dark:text-slate-100">Require Card Upfront</span>
          </label>
        </div>
        <button type="button" onClick={save} disabled={saving}
          className="bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white px-5 py-2.5 rounded-lg text-sm font-bold flex items-center gap-2">
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />} Save Cohort Settings
        </button>

        {diagnostics && (
          <div className={`rounded-xl border p-4 ${missingEnv.length || !diagnostics.stripeSecretKey || !diagnostics.webhookSecret ? 'border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10' : 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10'}`}>
            <p className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-slate-300 mb-2">Stripe Configuration</p>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs font-mono">
              {[{ env: 'STRIPE_SECRET_KEY', ok: diagnostics.stripeSecretKey, note: '' }, { env: 'STRIPE_WEBHOOK_SECRET', ok: diagnostics.webhookSecret, note: '' },
                ...diagnostics.prices.map((p) => ({ env: p.env, ok: p.configured && !p.reusesLegacyPrice, note: p.reusesLegacyPrice ? ' (reuses a Beta 1.0 price)' : '' }))].map((row) => (
                <li key={row.env} className={`flex items-center gap-1.5 ${row.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                  {row.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />} {row.env}{row.note}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-slate-300 mb-2">Per-Agency Cohort / VIP Override</p>
          <div className="rounded-xl border border-gray-200 dark:border-slate-800 divide-y divide-gray-200 dark:divide-slate-800">
            {overview.agencies.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-gray-900 dark:text-slate-100 truncate">{a.name}</p>
                  <p className="text-xs text-gray-500 dark:text-slate-400">
                    {a.subscription_status || 'no subscription'}
                    {a.trial_ends_at ? ` · trial ends ${new Date(a.trial_ends_at).toLocaleDateString()}` : ''}
                    {a.checkout_reserved_until && new Date(a.checkout_reserved_until) > new Date() ? ' · checkout open' : ''}
                  </p>
                </div>
                <select
                  aria-label={`Cohort for ${a.name}`}
                  value={a.cohort_tier}
                  disabled={tierBusy === a.id}
                  onChange={(e) => setTier(a.id, e.target.value as CohortTier)}
                  className="rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1.5 text-xs font-bold text-gray-900 dark:text-slate-100 focus:ring-2 focus:ring-blue-500 outline-none"
                >
                  {COHORT_TIERS.map((t) => <option key={t} value={t}>{COHORT_LABELS[t]}</option>)}
                </select>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
