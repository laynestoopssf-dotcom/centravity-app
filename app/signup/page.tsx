import SignupFlow from "./SignupFlow";
import { getSelfServeSignupGate } from "../actions/signup";

// =============================================================================
// "/signup" — two entry points, one page.
// -----------------------------------------------------------------------------
//   * `?token=...` — the waitlist invite "Token Catcher" (unchanged): the token is verified server-side against
//     public.waitlist (must be status 'approved'), then a password-only form creates the auth user and hands off
//     to /onboarding?token=...
//   * no token — self-serve owner signup, decided here on the server from get_beta2_availability(): open while
//     Beta 2.0 seats remain, once retail is active, or when a full cohort overflows to retail. A full cohort
//     that overflows to the waitlist shows "Beta 2.0 Cohort Full — Join the Next Cohort Waitlist" instead.
// New owners then run /onboarding (agency cohort_tier beta_2, or retail once retail is active) and reach the
// 60-day trial / retail paywall; the seat itself is only held at checkout.
// =============================================================================

export default async function SignupPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token.trim() : "";
  const { gate, availability } = await getSelfServeSignupGate();
  return <SignupFlow token={token} gate={gate} availability={availability} />;
}
