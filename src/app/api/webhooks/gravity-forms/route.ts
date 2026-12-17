// ===========================================
// WEBHOOK: GRAVITY FORMS
// ===========================================
// POST /api/webhooks/gravity-forms
//
// Main entry point for the whole integration. Receives the Gravity Forms
// entry via the Webhooks add-on.
//
// Setup: Forms → Stormwater Services Order Form V1 → Settings → Webhooks
//   Request URL: https://marmoset-ifm-1.vercel.app/api/webhooks/gravity-forms?secret=...
//   Method: POST   Format: JSON

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { processOrder } from "@/lib/orchestrator";
import type { GravityFormsPayload } from "@/types";

export const dynamic = "force-dynamic";

const GF_WEBHOOK_SECRET = process.env.GF_WEBHOOK_SECRET;

/**
 * Compare two secrets without leaking length or content through timing.
 */
function secretsMatch(candidate: string | null, expected: string): boolean {
  if (!candidate) return false;

  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;

  return timingSafeEqual(a, b);
}

/**
 * Verify the webhook is genuinely from the WordPress site.
 * Accepts the secret either as an x-gf-signature header or a ?secret= query
 * parameter, since the Gravity Forms Webhooks add-on can send either.
 */
function verifyWebhookSignature(request: NextRequest): boolean {
  if (!GF_WEBHOOK_SECRET) {
    console.warn("[Webhook] No GF_WEBHOOK_SECRET set — skipping verification");
    return true; // Allowed in development, but MUST be set in production
  }

  if (secretsMatch(request.headers.get("x-gf-signature"), GF_WEBHOOK_SECRET)) {
    return true;
  }

  const url = new URL(request.url);
  return secretsMatch(url.searchParams.get("secret"), GF_WEBHOOK_SECRET);
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();

    if (!verifyWebhookSignature(request)) {
      console.error("[Webhook] Invalid signature — rejecting");
      return NextResponse.json(
        { error: "Invalid webhook signature" },
        { status: 401 }
      );
    }

    let payload: GravityFormsPayload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    // Gravity Forms sends the entry object; the entry ID is `id`.
    const record = payload as Record<string, string>;
    const entryId = record["id"] ?? record["entry_id"] ?? `gf-${Date.now()}`;

    console.log(`[Webhook] Received order — entry ID: ${entryId}`);

    const result = await processOrder(payload, entryId);

    if (result.success) {
      console.log(
        `[Webhook] Order processed — ${result.status}${result.duplicate ? " (replay)" : ""}`
      );
      return NextResponse.json(
        {
          success: true,
          orderId: result.orderId,
          status: result.status,
          duplicate: result.duplicate,
          warnings: result.warnings,
        },
        { status: 200 }
      );
    }

    console.error("[Webhook] Order processing failed:", result.errors);
    return NextResponse.json(
      {
        success: false,
        orderId: result.orderId,
        status: result.status,
        errors: result.errors,
        warnings: result.warnings,
      },
      { status: 422 }
    );
  } catch (err) {
    console.error("[Webhook] Unexpected error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// Health check
export async function GET() {
  return NextResponse.json({
    status: "ok",
    service: "marmoset-hub",
    endpoint: "gravity-forms-webhook",
  });
}
