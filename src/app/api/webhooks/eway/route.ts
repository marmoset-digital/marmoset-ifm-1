// ===========================================
// API: CONFIRM A DEFERRED PAYMENT
// ===========================================
// POST /api/webhooks/eway
//
// Called when a bank transfer or cheque clears. Triggers the ServiceM8 job
// that was held back at order time, moves the Xero invoice from DRAFT to
// AUTHORISED, and records the payment against it.
//
// Body:
//   { "order_id": "uuid" }                       — order UUID, or
//   { "unique_code": "SW100" }                   — the customer's reference
//   { "reference": "CBA 12 Aug" }                — optional payment reference
//
// Protected with the same shared secret as the Gravity Forms webhook:
// send it as ?secret=... or an x-gf-signature header.

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { supabase } from "@/lib/supabase";
import { confirmDeferredPayment } from "@/lib/orchestrator";

export const dynamic = "force-dynamic";

const GF_WEBHOOK_SECRET = process.env.GF_WEBHOOK_SECRET;

function secretsMatch(candidate: string | null, expected: string): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isAuthorised(request: NextRequest): boolean {
  if (!GF_WEBHOOK_SECRET) {
    console.warn("[Payment Confirmation] No secret configured — allowing");
    return true;
  }
  if (secretsMatch(request.headers.get("x-gf-signature"), GF_WEBHOOK_SECRET)) {
    return true;
  }
  const url = new URL(request.url);
  return secretsMatch(url.searchParams.get("secret"), GF_WEBHOOK_SECRET);
}

/**
 * Resolve a customer-facing code such as "SW100" to the order UUID.
 */
async function resolveOrderId(uniqueCode: string): Promise<string | null> {
  const { data } = await supabase
    .from("orders")
    .select("id")
    .eq("unique_code", uniqueCode)
    .maybeSingle();

  return data?.id ?? null;
}

export async function POST(request: NextRequest) {
  try {
    if (!isAuthorised(request)) {
      return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
    }

    const body = await request.json();
    const { order_id, unique_code, reference } = body;

    let orderId: string | null = order_id ?? null;

    if (!orderId && unique_code) {
      orderId = await resolveOrderId(String(unique_code));
      if (!orderId) {
        return NextResponse.json(
          { error: `No order found with unique code ${unique_code}` },
          { status: 404 }
        );
      }
    }

    if (!orderId) {
      return NextResponse.json(
        { error: "Provide either order_id or unique_code" },
        { status: 400 }
      );
    }

    const result = await confirmDeferredPayment(orderId, reference);

    if (result.success) {
      return NextResponse.json({
        success: true,
        orderId,
        message: "Payment confirmed — ServiceM8 job created, Xero invoice authorised",
        warnings: result.warnings,
      });
    }

    return NextResponse.json(
      { success: false, orderId, error: result.error, warnings: result.warnings },
      { status: 422 }
    );
  } catch (err) {
    console.error("[Payment Confirmation] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// Health check
export async function GET() {
  return NextResponse.json({
    status: "ok",
    service: "marmoset-hub",
    endpoint: "deferred-payment-confirmation",
  });
}
