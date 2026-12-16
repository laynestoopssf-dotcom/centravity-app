import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { getStripe, releaseExpiredCheckout, retrieveSubscription, syncSubscriptionToAgency } from "../../../actions/stripeAdmin";

// =============================================================================
// POST /api/stripe/webhook
// -----------------------------------------------------------------------------
// The one part of the Stripe integration that CANNOT be a Server Action: this
// needs the raw, byte-for-byte request body to verify the `stripe-signature`
// header (any JSON re-serialization — even parse-then-stringify — changes the
// bytes and invalidates the signature). Server Actions only ever hand you
// already-parsed arguments, never the raw request, so this has to be a plain
// Route Handler.
//
// `runtime = "nodejs"` (also this app's default already, but explicit here
// since it's load-bearing for this specific route): Stripe's signature
// verification needs Node's `crypto` module. constructEventAsync (rather
// than the sync constructEvent) works with either Node's crypto or
// SubtleCrypto, so this stays correct even if the runtime ever changes.
//
// SECURITY: this route has zero user session — by design, Stripe calls it
// directly, server-to-server, with no cookies. constructEventAsync is the
// ENTIRE authentication boundary here: it throws if the signature doesn't
// match STRIPE_WEBHOOK_SECRET, which is exactly what stops anyone else from
// POSTing a fake "subscription active" event at this URL.
// =============================================================================

export const runtime = "nodejs";

// IDEMPOTENCY: every subscription event re-reads the Subscription from Stripe
// and writes that current state (stripeAdmin.ts's syncSubscriptionToAgency),
// so a retried, duplicated or out-of-order delivery always converges on the
// same row. Beta 1.0 subscriptions keep their beta_1 cohort; Beta 2.0
// checkouts lock in beta_2 and release their seat hold.

export async function POST(request: NextRequest) {
  const signature = request.headers.get("stripe-signature");
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || "";

  if (!signature || !webhookSecret) {
    console.error("[stripe:webhook] missing signature header or STRIPE_WEBHOOK_SECRET");
    return NextResponse.json({ error: "Webhook not configured." }, { status: 400 });
  }

  // .text() (never .json()) — must stay the exact raw bytes Stripe signed.
  const rawBody = await request.text();

  let event: Stripe.Event;
  try {
    const stripe = getStripe();
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, webhookSecret);
  } catch (err: unknown) {
    console.error("[stripe:webhook] signature verification failed", err);
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 });
  }

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === "subscription" && session.subscription) {
          const subscriptionId =
            typeof session.subscription === "string" ? session.subscription : session.subscription.id;
          await syncSubscriptionToAgency(await retrieveSubscription(subscriptionId));
        }
        break;
      }

      case "checkout.session.expired": {
        await releaseExpiredCheckout(event.data.object as Stripe.Checkout.Session);
        break;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
      case "customer.subscription.trial_will_end": {
        const subscription = event.data.object as Stripe.Subscription;
        await syncSubscriptionToAgency(await retrieveSubscription(subscription.id));
        break;
      }

      default:
        // Deliberately silent for event types we don't act on yet (e.g.
        // invoice.* events) — Stripe retries on non-2xx, so an unhandled
        // type must still resolve 200, not be mistaken for a processing
        // failure.
        break;
    }

    return NextResponse.json({ received: true });
  } catch (err: unknown) {
    // A thrown error here DOES need a non-2xx response — this is a genuine
    // processing failure (e.g. the Supabase update itself failed), and
    // Stripe's automatic retry is exactly the right recovery mechanism for
    // it, unlike the signature-verification branch above which is a
    // permanent rejection.
    console.error("[stripe:webhook] handler failed", err);
    return NextResponse.json({ error: "Webhook handler failed." }, { status: 500 });
  }
}
