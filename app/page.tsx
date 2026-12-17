"use client";

import React, { useEffect, useRef, useState, FormEvent } from "react";
import { Loader2, CheckCircle2 } from "lucide-react";
import { supabase } from "../utils/supabase";
import { joinAgencyWithInviteCode } from "./actions/joinAgency";
import { joinWaitlist } from "./actions/waitlist";
import PasswordInput from "../components/ui/PasswordInput";
import FoundingOfferCard from "../components/billing/FoundingOfferCard";
import { useBeta2Availability } from "../components/billing/useBeta2Availability";
import { currentOffer } from "../utils/billingPlans";

// =============================================================================
// "/" — standard login / signup page ONLY.
// -----------------------------------------------------------------------------
// This page never renders OnboardingWizard directly, and never decides on its
// own whether a user needs onboarding — it just gets them authenticated and
// hands off to /dashboard, which owns the "is this account fully set up?"
// gatekeeper check (see app/dashboard/page.tsx fetchProfile). If it isn't,
// /dashboard redirects to /onboarding itself. Keeping that decision in one
// place (the dashboard's gatekeeper) means both this page AND the dashboard's
// own legacy inline registration form funnel through the same check.
// =============================================================================

export default function LoginPage() {
  // Every redirect on this page is a hard `window.location.href` navigation,
  // never next/navigation's router — see the mount effect below for why. No
  // Next router instance is needed as a result.
  // "forgot" is intentionally not one of the 3 visible tabs below — it's only
  // reachable via the "Forgot your password?" link inside the sign-in form,
  // same way it's a link rather than a tab in most consumer auth UIs.
  const [mode, setMode] = useState<"signin" | "signup" | "join" | "forgot">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [forgotSent, setForgotSent] = useState(false);
  // Set by proxy.ts / app/dashboard/layout.tsx after signing out an archived seat (`/?deactivated=1`).
  const [deactivated, setDeactivated] = useState(false);
  const availability = useBeta2Availability();
  const signupOffer = currentOffer(availability);
  // New-agency registration is paused — the "Create Agency" tab (still shown
  // so existing users know the option exists) is replaced with a simple
  // waitlist capture instead of the real signup form. See handleJoinWaitlist
  // and app/actions/waitlist.ts's joinWaitlist.
  const [waitlistEmail, setWaitlistEmail] = useState("");
  const [waitlistSubmitted, setWaitlistSubmitted] = useState(false);
  const [waitlistError, setWaitlistError] = useState("");
  const [isJoiningWaitlist, setIsJoiningWaitlist] = useState(false);
  // supabase.auth.signUp() (still used by handleJoinSubmit's "Join a Team"
  // flow) fires its own SIGNED_IN event once the session is established —
  // same as signInWithPassword. Without this flag, that event would race the
  // explicit window.location.href navigation in the calling handler against
  // this listener's own redirect, since both fire almost simultaneously. Set
  // right before either auth call, so the listener knows "this SIGNED_IN came
  // from our own form submit, which already owns routing for it" and should
  // stay hands-off.
  const submittingRef = useRef(false);

  useEffect(() => {
    let mounted = true;

    // Safety net: if getSession() below never resolves (a stalled network
    // request, a browser extension interfering, etc.) this page must never
    // trap the user on the spinner with zero way to interact — fall through
    // to rendering the form after a few seconds no matter what.
    const stuckTimer = setTimeout(() => {
      if (mounted) setCheckingSession(false);
    }, 4000);

    if (new URLSearchParams(window.location.search).get("deactivated") === "1") {
      setDeactivated(true);
      clearTimeout(stuckTimer);
      supabase.auth.signOut({ scope: "local" }).finally(() => {
        if (mounted) setCheckingSession(false);
      });
      return () => {
        mounted = false;
      };
    }

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!mounted) return;
      clearTimeout(stuckTimer);
      if (session) {
        // Hard navigation, not router.replace(): /dashboard is gated by
        // proxy.ts, which re-validates the session server-side (getUser())
        // against real request cookies. A client-side SPA transition can
        // fire a beat before a just-written auth cookie is fully attached to
        // the next request, so proxy.ts bounces it back to "/" — which
        // immediately sees a session again via this same getSession() call
        // and retries, producing a rapid "/" <-> "/dashboard" loop that
        // looks exactly like an infinite spinner. A full navigation always
        // carries whatever cookies are actually in the jar at request time,
        // so there's no window for that race to exist in the first place.
        window.location.href = "/dashboard";
        return;
      }
      setCheckingSession(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session && !submittingRef.current) {
        window.location.href = "/dashboard";
      }
    });

    return () => {
      mounted = false;
      clearTimeout(stuckTimer);
      subscription.unsubscribe();
    };
  }, []);

  // Sign-in only now — new-agency self-signup was removed from this form when
  // the "Create Agency" tab became a waitlist capture (see handleJoinWaitlist
  // below). Kept as its own handler (rather than folding into
  // handleJoinWaitlist) since it's still shared with nothing else changing:
  // same session-listener race-avoidance concerns as every other hard
  // navigation on this page.
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);
    submittingRef.current = true;

    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (signInError) throw signInError;

      window.location.href = "/dashboard";
    } catch (err: unknown) {
      // Failed — we're not navigating away, so let the listener resume normal
      // behavior for any future auth events (e.g. a stray session restore).
      submittingRef.current = false;
      const message =
        err instanceof Error ? err.message : "Unable to continue. Please try again.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);
    submittingRef.current = true;

    try {
      const trimmedInviteCode = inviteCode.trim();
      if (!trimmedInviteCode) {
        throw new Error("Please enter your agency's invite code.");
      }

      // Reuse an existing session if this is a retry after an earlier failed
      // invite code (e.g. a typo) — supabase.auth.signUp() would otherwise
      // error out on "already registered" for the account we already created
      // on the first attempt.
      const {
        data: { session: existingSession },
      } = await supabase.auth.getSession();
      let accessToken = existingSession?.access_token;

      if (!accessToken) {
        const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpError) throw signUpError;
        accessToken = signUpData.session?.access_token;
      }

      if (!accessToken) {
        throw new Error("Account created, but we couldn't establish your session. Please try signing in.");
      }

      const result = await joinAgencyWithInviteCode({
        accessToken,
        inviteCode: trimmedInviteCode,
        fullName: fullName.trim(),
      });

      if (!result.success) {
        throw new Error(result.error || "That invite code didn't work. Please double-check it and try again.");
      }

      // Hard navigation — see the mount effect's comment above.
      window.location.href = "/dashboard";
    } catch (err: unknown) {
      // Failed — the account may already exist (created on this attempt or a
      // prior one) with a live session but no profile row yet, which is
      // exactly the same "not fully set up" shape /dashboard's own gatekeeper
      // already knows how to handle. Let the listener resume normal behavior
      // so nothing here fights that if the user navigates away instead of
      // retrying the code.
      submittingRef.current = false;
      const message =
        err instanceof Error ? err.message : "Unable to continue. Please try again.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleForgotPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);
    try {
      // redirectTo points at the standalone /reset-password catcher (NOT this
      // page or /dashboard) — see that route's header comment for why it has
      // to be its own unauthenticated route rather than reusing this page's
      // own onAuthStateChange listener, which would otherwise race the
      // recovery session straight into a hard redirect to /dashboard before
      // the user ever gets to set a new password.
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (resetError) throw resetError;
      setForgotSent(true);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Unable to send reset email. Please try again.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoinWaitlist = async (e: FormEvent) => {
    e.preventDefault();
    setWaitlistError("");
    setIsJoiningWaitlist(true);
    try {
      const result = await joinWaitlist(waitlistEmail.trim());
      if (!result.success) {
        throw new Error(result.error || "Unable to join the waitlist. Please try again.");
      }
      setWaitlistSubmitted(true);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Unable to join the waitlist. Please try again.";
      setWaitlistError(message);
    } finally {
      setIsJoiningWaitlist(false);
    }
  };

  if (checkingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900">
        <Loader2 className="h-8 w-8 animate-spin text-blue-500" aria-label="Loading" />
      </div>
    );
  }

  const isSignup = mode === "signup";
  const isJoin = mode === "join";
  const isForgot = mode === "forgot";

  const switchMode = (next: "signin" | "signup" | "join" | "forgot") => {
    setMode(next);
    setError("");
    setForgotSent(false);
    setWaitlistSubmitted(false);
    setWaitlistEmail("");
    setWaitlistError("");
  };

  const tabs: { id: "signin" | "signup" | "join"; label: string }[] = [
    { id: "signin", label: "Sign In" },
    { id: "signup", label: "Create Agency" },
    { id: "join", label: "Join a Team" },
  ];

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-900 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-700/80 bg-slate-800/90 p-8 shadow-2xl shadow-black/40">
        <div className="mb-8 text-center">
          <h1 className="text-3xl font-bold tracking-tight text-white">Centravity</h1>
          <p className="mt-2 text-sm text-slate-400">
            {isForgot
              ? "Reset your password"
              : isSignup
              ? "New agency waitlist"
              : isJoin
              ? "Join your agency's existing scoreboard"
              : "Sign in to your agency scoreboard"}
          </p>
        </div>

        {!isForgot && (
        <div className="mb-6 grid grid-cols-3 gap-1 rounded-lg bg-slate-900/80 p-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => switchMode(tab.id)}
              disabled={isLoading}
              className={`rounded-md px-2 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm ${
                mode === tab.id
                  ? "bg-blue-600 text-white shadow"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        )}

        {deactivated && (
          <div role="alert" className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            Your agency account access has been deactivated. Contact your agency administrator.
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-6 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300"
          >
            {error}
          </div>
        )}

        {isForgot ? (
          forgotSent ? (
            <div className="text-center">
              <p className="text-sm text-slate-300">
                If an account exists for <span className="font-semibold text-white">{email}</span>, a password reset link is on its way. Check your inbox.
              </p>
              <button
                type="button"
                onClick={() => switchMode("signin")}
                className="mt-6 inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500"
              >
                Back to Sign In
              </button>
            </div>
          ) : (
            <form onSubmit={handleForgotPassword} className="space-y-5">
              <div>
                <label htmlFor="forgot-email" className="mb-1.5 block text-sm font-medium text-slate-300">
                  Email
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={isLoading}
                  className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                  placeholder="you@agency.com"
                />
                <p className="mt-1.5 text-xs text-slate-400">We&apos;ll email you a link to reset your password.</p>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                    Sending…
                  </>
                ) : (
                  "Send Reset Link"
                )}
              </button>

              <button
                type="button"
                onClick={() => switchMode("signin")}
                className="w-full text-center text-xs font-medium text-slate-400 hover:text-slate-200 transition"
              >
                Back to Sign In
              </button>
            </form>
          )
        ) : isJoin ? (
          <form onSubmit={handleJoinSubmit} className="space-y-5">
            <div>
              <label htmlFor="fullName" className="mb-1.5 block text-sm font-medium text-slate-300">
                Full Name
              </label>
              <input
                id="fullName"
                type="text"
                autoComplete="name"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                disabled={isLoading}
                className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                placeholder="Jane Producer"
              />
            </div>

            <div>
              <label htmlFor="join-email" className="mb-1.5 block text-sm font-medium text-slate-300">
                Email
              </label>
              <input
                id="join-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={isLoading}
                className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                placeholder="you@agency.com"
              />
            </div>

            <div>
              <label htmlFor="join-password" className="mb-1.5 block text-sm font-medium text-slate-300">
                Password
              </label>
              <PasswordInput
                id="join-password"
                autoComplete="new-password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={isLoading}
                className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                iconClassName="text-slate-400 hover:text-slate-300"
                placeholder="••••••••"
              />
            </div>

            <div>
              <label htmlFor="inviteCode" className="mb-1.5 block text-sm font-medium text-slate-300">
                Invite Code
              </label>
              <input
                id="inviteCode"
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                disabled={isLoading}
                className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60 font-mono"
                placeholder="Ask your agency admin for this code"
              />
              <p className="mt-1.5 text-xs text-slate-400">
                Your agency admin can find this under Settings → Team.
              </p>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Joining team…
                </>
              ) : (
                "Join Team"
              )}
            </button>
          </form>
        ) : isSignup ? (
          waitlistSubmitted ? (
            <div className="text-center">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10">
                <CheckCircle2 className="h-6 w-6 text-emerald-400" aria-hidden />
              </div>
              <h2 className="text-lg font-bold text-white">You&apos;re on the list!</h2>
              <p className="mt-2 text-sm text-slate-400">
                We&apos;ll email <span className="font-semibold text-white">{waitlistEmail}</span> as soon as a
                spot opens up for new agencies.
              </p>
            </div>
          ) : signupOffer !== "waitlist" ? (
            <div className="space-y-4">
              <div className="text-center">
                <h2 className="text-lg font-bold text-white">
                  {signupOffer === "beta_2" ? "Claim a Beta 2.0 founding spot" : "Bring Centravity to your agency"}
                </h2>
                <p className="mt-2 text-sm text-slate-400">
                  {signupOffer === "beta_2"
                    ? `Create your owner account now. ${availability?.trial_days || 60}-day free trial, $0 today.`
                    : "Create your owner account now and set up your agency in minutes."}
                </p>
              </div>
              {availability ? <FoundingOfferCard availability={availability} interval="month" onDark /> : null}
              <a
                href="/signup"
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800"
              >
                {signupOffer === "beta_2" ? `Start Your ${availability?.trial_days || 60}-Day Free Trial` : "Create Your Agency"}
              </a>
              <a href="/demo" className="block text-center text-sm font-medium text-blue-300 transition hover:text-blue-200">
                Explore the live demo first
              </a>
            </div>
          ) : (
            <div>
              <div className="mb-6 text-center">
                <h2 className="text-lg font-bold text-white">Beta 2.0 Cohort Full — Join the Next Cohort Waitlist</h2>
                <p className="mt-2 text-sm text-slate-400">
                  Every founding seat is taken. Join the waitlist and we&apos;ll email you the moment the next cohort opens.
                </p>
              </div>

              {waitlistError && (
                <div
                  role="alert"
                  className="mb-6 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300"
                >
                  {waitlistError}
                </div>
              )}

              <form onSubmit={handleJoinWaitlist} className="space-y-5">
                <div>
                  <label htmlFor="waitlist-email" className="mb-1.5 block text-sm font-medium text-slate-300">
                    Email
                  </label>
                  <input
                    id="waitlist-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={waitlistEmail}
                    onChange={(e) => setWaitlistEmail(e.target.value)}
                    disabled={isJoiningWaitlist}
                    className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                    placeholder="you@agency.com"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isJoiningWaitlist}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isJoiningWaitlist ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                      Joining…
                    </>
                  ) : (
                    "Join Waitlist"
                  )}
                </button>
              </form>
            </div>
          )
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="email" className="mb-1.5 block text-sm font-medium text-slate-300">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={isLoading}
                className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                placeholder="you@agency.com"
              />
            </div>

            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-slate-300">
                Password
              </label>
              <PasswordInput
                id="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={isLoading}
                className="block w-full rounded-lg border border-slate-600 bg-slate-900/80 px-3.5 py-2.5 pr-10 text-sm text-white placeholder:text-slate-400 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
                iconClassName="text-slate-400 hover:text-slate-300"
                placeholder="••••••••"
              />
              <div className="mt-2 text-right">
                <button
                  type="button"
                  onClick={() => switchMode("forgot")}
                  className="text-xs font-medium text-blue-400 hover:text-blue-300 transition"
                >
                  Forgot your password?
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  Signing in…
                </>
              ) : (
                "Sign In"
              )}
            </button>
            <div className="flex flex-col items-center gap-2 border-t border-slate-700/80 pt-5 text-sm">
              {signupOffer !== "waitlist" ? (
                <a href="/signup" className="font-semibold text-blue-300 transition hover:text-blue-200">
                  New agency? {signupOffer === "beta_2" ? `Start your ${availability?.trial_days || 60}-day free trial` : "Create your account"}
                </a>
              ) : null}
              <a href="/demo" className="font-medium text-slate-300 transition hover:text-white">
                Explore the live demo (read-only)
              </a>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
