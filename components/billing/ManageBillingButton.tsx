"use client";

import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { supabase } from "../../utils/supabase";
import { createBillingPortalSession } from "../../app/actions/billing";

/** Opens the Stripe Customer Portal (owner only; the server re-checks). */
export default function ManageBillingButton({ className = "", onError }: { className?: string; onError?: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        onError?.("Your session expired — please refresh and try again.");
        return;
      }
      const result = await createBillingPortalSession({ accessToken: session.access_token, returnUrl: `${window.location.origin}/dashboard` });
      if (!result.success || !result.url) {
        onError?.(result.success ? "Couldn't open billing management." : result.error);
        return;
      }
      window.location.href = result.url;
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={open}
      disabled={busy}
      className={`inline-flex items-center justify-center gap-2 rounded-xl border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-5 py-2.5 text-sm font-bold text-gray-900 dark:text-slate-100 hover:bg-gray-50 dark:hover:bg-slate-700 disabled:opacity-60 transition-colors ${className}`}
    >
      {busy ? <Loader2 size={16} className="animate-spin" /> : <ExternalLink size={16} />}
      {busy ? "Opening..." : "Manage Billing"}
    </button>
  );
}
