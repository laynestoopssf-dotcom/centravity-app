"use server";

import { supabaseAdmin } from "./supabaseAdmin";
import { publicAvailability, signupGate, type Beta2Availability, type SignupGate } from "../../utils/billingPlans";

// =============================================================================
// Self-serve /signup eligibility, decided on the server from get_beta2_availability() (aggregates only).
// The /signup page renders from it and the self-serve form re-checks it right before creating the auth user,
// so a cohort that fills while the form is open flips to the waitlist instead of creating another owner.
// =============================================================================

export async function getSelfServeSignupGate(): Promise<{ gate: SignupGate; availability: Beta2Availability | null }> {
  try {
    const { data, error } = await supabaseAdmin.rpc("get_beta2_availability");
    if (error) console.error("[signup] get_beta2_availability failed", error.message);
    const availability = error ? null : publicAvailability(data);
    return { gate: signupGate(availability, false), availability };
  } catch (err: unknown) {
    console.error("[signup] availability read failed", err);
    return { gate: signupGate(null, false), availability: null };
  }
}
