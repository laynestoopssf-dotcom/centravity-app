"use client";

import React, { useEffect, useState, FormEvent } from "react";
import { Loader2, AlertCircle, CheckCircle2, Users, Sparkles } from "lucide-react";
import Link from "next/link";
import { supabase } from "../../utils/supabase";
import { verifyWaitlistInvite, joinWaitlist } from "../actions/waitlist";
import { getSelfServeSignupGate } from "../actions/signup";
import FoundingOfferCard from "../../components/billing/FoundingOfferCard";
import { currentOffer, type Beta2Availability, type SignupGate } from "../../utils/billingPlans";
import PasswordInput from "../../components/ui/PasswordInput";

const shellCls = "flex min-h-screen items-center justify-center bg-slate-900 px-4 py-12";
const cardCls = "w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-800/90 p-8 shadow-2xl shadow-black/40";
const labelCls = "mb-1.5 block text-sm font-medium text-slate-300";
const inputCls =
  "block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white dark:text-slate-100 placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60";
const passwordCls =
  "block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60";
const primaryBtnCls =
  "flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-60";

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div role="alert" className="mb-6 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
      {message}
    </div>
  );
}

function SecondaryLinks() {
  return (
    <div className="mt-6 flex items-center justify-center gap-4 text-sm">
      <Link href="/" className="font-medium text-slate-300 transition hover:text-white">Sign in</Link>
      <span className="text-slate-400" aria-hidden>•</span>
      <a href="/demo" className="font-medium text-blue-300 transition hover:text-blue-200">Explore the live demo</a>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Cohort full: the next-cohort waitlist (service-role insert in joinWaitlist).
// -----------------------------------------------------------------------------
function CohortFullWaitlist({ notice }: { notice?: string }) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    const result = await joinWaitlist(email);
    setSubmitting(false);
    if (!result.success) {
      setError(result.error || "Couldn't join the waitlist. Please try again.");
      return;
    }
    setDone(true);
  };

  return (
    <div className={shellCls}>
      <div className={cardCls}>
        <div className="mb-6 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/10">
            <Users className="h-6 w-6 text-amber-300" aria-hidden />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Beta 2.0 Cohort Full — Join the Next Cohort Waitlist</h1>
          <p className="mt-2 text-sm text-slate-400">
            Every founding seat is taken. Leave your email and we&apos;ll send your signup link the moment the next cohort opens.
          </p>
        </div>
        {notice ? <p className="mb-4 text-center text-sm text-amber-300">{notice}</p> : null}
        {done ? (
          <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-center text-sm font-medium text-emerald-300">
            You&apos;re on the list. We&apos;ll email you when the next cohort opens.
          </p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <FormError message={error} />
            <div>
              <label htmlFor="waitlist-email" className={labelCls}>Work email</label>
              <input
                id="waitlist-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
                placeholder="you@agency.com"
                className={inputCls}
              />
            </div>
            <button type="submit" disabled={submitting} className={primaryBtnCls}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {submitting ? "Joining…" : "Join the Next Cohort Waitlist"}
            </button>
          </form>
        )}
        <SecondaryLinks />
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Self-serve owner signup (no token, seats open or retail).
// -----------------------------------------------------------------------------
function SelfServeSignup({ offer, availability, onCohortFull }: { offer: "beta_2" | "retail"; availability: Beta2Availability | null; onCohortFull: () => void }) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [agencyName, setAgencyName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState("");
  const [checkEmail, setCheckEmail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const trialDays = availability?.trial_days || 60;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (password.length < 6) return setFormError("Password must be at least 6 characters.");
    if (password !== confirmPassword) return setFormError("Passwords don't match.");

    setIsSubmitting(true);
    try {
      const latest = await getSelfServeSignupGate();
      if (latest.gate.mode !== "self_serve") {
        onCohortFull();
        return;
      }
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { first_name: firstName.trim(), last_name: lastName.trim(), agency_name: agencyName.trim(), signup_source: "self_serve", signup_offer: latest.gate.offer },
        },
      });
      if (error) throw error;
      if (!data.session) {
        setCheckEmail(true);
        setIsSubmitting(false);
        return;
      }
      // Hard navigation so proxy.ts sees the fresh auth cookie (see app/page.tsx handleSubmit).
      window.location.href = "/onboarding";
    } catch (err: unknown) {
      const message = errorText(err, "Unable to create your account. Please try again.");
      setFormError(/already registered|already exists/i.test(message) ? "That email already has an account. Sign in instead." : message);
      setIsSubmitting(false);
    }
  };

  if (checkEmail) {
    return (
      <div className={shellCls}>
        <div className={`${cardCls} text-center`}>
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10">
            <CheckCircle2 className="h-6 w-6 text-emerald-400" aria-hidden />
          </div>
          <h1 className="text-xl font-bold text-white">Check your email</h1>
          <p className="mt-2 text-sm text-slate-400">Confirm your address to finish creating your account, then sign in to set up your agency.</p>
          <SecondaryLinks />
        </div>
      </div>
    );
  }

  return (
    <div className={shellCls}>
      <div className={cardCls}>
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-blue-500/10">
            <Sparkles className="h-6 w-6 text-blue-300" aria-hidden />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            {offer === "beta_2" ? `Start Your ${trialDays}-Day Free Trial` : "Create Your Agency"}
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            {offer === "beta_2"
              ? availability
                ? `${availability.remaining} of ${availability.cap} Beta 2.0 founding seats left. $0 today.`
                : "Beta 2.0 founding seats are open. $0 today."
              : "Create your owner account, then set up your agency."}
          </p>
        </div>

        <FormError message={formError} />

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="signup-first" className={labelCls}>First name</label>
              <input id="signup-first" required autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} disabled={isSubmitting} className={inputCls} />
            </div>
            <div>
              <label htmlFor="signup-last" className={labelCls}>Last name</label>
              <input id="signup-last" required autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} disabled={isSubmitting} className={inputCls} />
            </div>
          </div>
          <div>
            <label htmlFor="signup-agency" className={labelCls}>Agency name</label>
            <input id="signup-agency" required autoComplete="organization" value={agencyName} onChange={(e) => setAgencyName(e.target.value)} disabled={isSubmitting} className={inputCls} />
          </div>
          <div>
            <label htmlFor="signup-email" className={labelCls}>Work email</label>
            <input id="signup-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={isSubmitting} placeholder="you@agency.com" className={inputCls} />
          </div>
          <div>
            <label htmlFor="signup-password" className={labelCls}>Create a Password</label>
            <PasswordInput
              id="signup-password"
              autoComplete="new-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isSubmitting}
              className={passwordCls}
              iconClassName="text-slate-400 hover:text-slate-300"
              placeholder="••••••••"
            />
          </div>
          <div>
            <label htmlFor="signup-confirm-password" className={labelCls}>Confirm Password</label>
            <PasswordInput
              id="signup-confirm-password"
              autoComplete="new-password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              disabled={isSubmitting}
              className={passwordCls}
              iconClassName="text-slate-400 hover:text-slate-300"
              placeholder="••••••••"
            />
          </div>
          <button type="submit" disabled={isSubmitting} className={primaryBtnCls}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {isSubmitting ? "Creating account…" : "Create Account & Continue"}
          </button>
        </form>

        {availability ? (
          <div className="mt-8">
            <FoundingOfferCard availability={availability} interval="month" onDark />
            <p className="mt-3 text-center text-xs text-slate-400">You&apos;ll start your subscription after setting up your agency.</p>
          </div>
        ) : null}
        <SecondaryLinks />
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Waitlist invite (?token=...) — unchanged behavior.
// -----------------------------------------------------------------------------
interface VerifiedInvite {
  email: string;
  firstName: string;
  lastName: string;
  agencyName: string;
}

function InviteSignup({ token, fallbackGate, availability }: { token: string; fallbackGate: SignupGate; availability: Beta2Availability | null }) {
  const [status, setStatus] = useState<"checking" | "invalid" | "valid">("checking");
  const [invite, setInvite] = useState<VerifiedInvite | null>(null);
  const [inviteError, setInviteError] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [formError, setFormError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let mounted = true;
    verifyWaitlistInvite(token).then((result) => {
      if (!mounted) return;
      if (!result.valid || !result.email) {
        setInviteError(result.error || "Invalid or expired invite link.");
        setStatus("invalid");
        return;
      }
      setInvite({ email: result.email, firstName: result.firstName || "", lastName: result.lastName || "", agencyName: result.agencyName || "" });
      setStatus("valid");
    });
    return () => {
      mounted = false;
    };
  }, [token]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!invite) return;
    if (password.length < 6) return setFormError("Password must be at least 6 characters.");
    if (password !== confirmPassword) return setFormError("Passwords don't match.");

    setIsSubmitting(true);
    try {
      // Bare signUp: only the auth.users row. /onboarding treats "authenticated but no profile" as "run the wizard".
      const { error: signUpError } = await supabase.auth.signUp({ email: invite.email, password });
      if (signUpError) throw signUpError;
      window.location.href = `/onboarding?token=${encodeURIComponent(token)}`;
    } catch (err: unknown) {
      setFormError(errorText(err, "Unable to create your account. Please try again."));
      setIsSubmitting(false);
    }
  };

  if (status === "checking") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900">
        <Loader2 className="h-8 w-8 animate-spin text-blue-500" aria-label="Verifying your invite" />
      </div>
    );
  }

  if (status === "invalid") {
    if (fallbackGate.mode === "cohort_full") return <CohortFullWaitlist notice={inviteError} />;
    return (
      <div className={shellCls}>
        <div className={`${cardCls} text-center`}>
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-500/10">
            <AlertCircle className="h-6 w-6 text-red-400" aria-hidden />
          </div>
          <h1 className="text-xl font-bold text-white">Invalid or Expired Invite</h1>
          <p className="mt-2 text-sm text-slate-400">{inviteError}</p>
          <a href="/signup" className={`mt-6 ${primaryBtnCls}`}>
            {fallbackGate.mode === "self_serve" && fallbackGate.offer === "beta_2" ? `Start Your ${availability?.trial_days || 60}-Day Free Trial Instead` : "Create Your Agency Instead"}
          </a>
          <SecondaryLinks />
        </div>
      </div>
    );
  }

  return (
    <div className={shellCls}>
      <div className={cardCls}>
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10">
            <CheckCircle2 className="h-6 w-6 text-emerald-400" aria-hidden />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white">You&apos;re Approved!</h1>
          <p className="mt-2 text-sm text-slate-400">
            {invite?.agencyName ? `Set a password to finish setting up ${invite.agencyName}.` : "Set a password to finish creating your account."}
          </p>
        </div>

        <FormError message={formError} />

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label htmlFor="signup-email" className={labelCls}>Email</label>
            <input
              id="signup-email"
              type="email"
              value={invite?.email || ""}
              readOnly
              disabled
              className="block w-full rounded-lg border border-slate-700 bg-slate-900/50 px-3.5 py-2.5 text-sm text-slate-400 outline-none dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="signup-password" className={labelCls}>Create a Password</label>
            <PasswordInput
              id="signup-password"
              autoComplete="new-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={isSubmitting}
              className={passwordCls}
              iconClassName="text-slate-400 hover:text-slate-300"
              placeholder="••••••••"
            />
          </div>
          <div>
            <label htmlFor="signup-confirm-password" className={labelCls}>Confirm Password</label>
            <PasswordInput
              id="signup-confirm-password"
              autoComplete="new-password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              disabled={isSubmitting}
              className={passwordCls}
              iconClassName="text-slate-400 hover:text-slate-300"
              placeholder="••••••••"
            />
          </div>
          <button type="submit" disabled={isSubmitting} className={primaryBtnCls}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {isSubmitting ? "Creating account…" : "Create Account & Continue"}
          </button>
        </form>

        {availability && currentOffer(availability) !== "waitlist" && (
          <div className="mt-8">
            <FoundingOfferCard availability={availability} interval="month" onDark />
            <p className="mt-3 text-center text-xs text-slate-400">You&apos;ll start your subscription after setting up your agency.</p>
          </div>
        )}
      </div>
    </div>
  );
}

export default function SignupFlow({ token, gate, availability }: { token: string; gate: SignupGate; availability: Beta2Availability | null }) {
  const [cohortFull, setCohortFull] = useState(false);
  if (token) return <InviteSignup token={token} fallbackGate={gate} availability={availability} />;
  if (cohortFull || gate.mode !== "self_serve") {
    return <CohortFullWaitlist notice={cohortFull ? "The last founding seat was just claimed." : undefined} />;
  }
  return <SelfServeSignup offer={gate.offer} availability={availability} onCohortFull={() => setCohortFull(true)} />;
}
