// ===========================================
// API: HEALTH & CONFIGURATION CHECK
// ===========================================
// GET /api/health?secret=...&deep=1
//
// Confirms every environment variable is present, and with ?deep=1 also
// proves the Xero connection works and reports the chart of accounts codes
// so the revenue and bank account settings can be verified before go-live.
//
// Protected by the same shared secret as the webhooks, because the deep
// check reaches out to Xero.

import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { supabase } from "@/lib/supabase";
import { listAccounts } from "@/lib/services/xero";
import { getValidXeroToken } from "@/lib/services/xero-token";

export const dynamic = "force-dynamic";

const GF_WEBHOOK_SECRET = process.env.GF_WEBHOOK_SECRET;

const REQUIRED_ENV = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "GF_WEBHOOK_SECRET",
  "EWAY_API_KEY",
  "EWAY_API_PASSWORD",
  "EWAY_ENDPOINT",
  "SERVICEM8_API_KEY",
  "XERO_CLIENT_ID",
  "XERO_CLIENT_SECRET",
  "NEXT_PUBLIC_APP_URL",
  "MINIMUM_CREDIT_CARD_THRESHOLD",
];

// Only needed until the token store is seeded.
const BOOTSTRAP_ENV = ["XERO_REFRESH_TOKEN", "XERO_TENANT_ID"];

function secretsMatch(candidate: string | null, expected: string): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);

  if (
    GF_WEBHOOK_SECRET &&
    !secretsMatch(url.searchParams.get("secret"), GF_WEBHOOK_SECRET)
  ) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  const bootstrapMissing = BOOTSTRAP_ENV.filter((key) => !process.env[key]);

  const checks: Record<string, unknown> = {
    environmentVariables: missing.length === 0 ? "ok" : `missing: ${missing.join(", ")}`,
    xeroBootstrapVariables:
      bootstrapMissing.length === 0
        ? "ok"
        : `missing: ${bootstrapMissing.join(", ")}`,
    revenueAccountCode: process.env.XERO_REVENUE_ACCOUNT_CODE || "200 (default)",
    bankAccountCode: process.env.XERO_BANK_ACCOUNT_CODE || "090 (default)",
    creditCardThreshold: process.env.MINIMUM_CREDIT_CARD_THRESHOLD || "20000",
  };

  // --- Database ---
  try {
    const { error } = await supabase.from("orders").select("id").limit(1);
    checks.database = error ? `error: ${error.message}` : "ok";
  } catch (err) {
    checks.database = `error: ${err instanceof Error ? err.message : String(err)}`;
  }

  // --- Xero token store ---
  try {
    const { error } = await supabase
      .from("integration_tokens")
      .select("service")
      .limit(1);
    checks.tokenStore = error
      ? `error: ${error.message} (run migration 002_integration_tokens.sql)`
      : "ok";
  } catch (err) {
    checks.tokenStore = `error: ${err instanceof Error ? err.message : String(err)}`;
  }

  // --- Deep check: prove Xero actually works ---
  if (url.searchParams.get("deep") === "1") {
    try {
      const token = await getValidXeroToken();
      checks.xeroToken = {
        status: "ok",
        tenantId: token.tenantId,
        expiresAt: token.expiresAt.toISOString(),
      };

      const accounts = await listAccounts();
      const revenueCode = process.env.XERO_REVENUE_ACCOUNT_CODE || "200";
      const bankCode = process.env.XERO_BANK_ACCOUNT_CODE || "090";

      checks.xeroAccounts = {
        revenueAccount:
          accounts.find((a) => a.code === revenueCode) ??
          `NOT FOUND — code ${revenueCode} does not exist in this Xero organisation`,
        bankAccount:
          accounts.find((a) => a.code === bankCode) ??
          `NOT FOUND — code ${bankCode} does not exist in this Xero organisation`,
        availableRevenueAccounts: accounts.filter((a) => a.class === "REVENUE"),
        availableBankAccounts: accounts.filter((a) => a.type === "BANK"),
      };
    } catch (err) {
      checks.xeroToken = `error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const healthy =
    missing.length === 0 &&
    checks.database === "ok" &&
    checks.tokenStore === "ok";

  return NextResponse.json(
    { status: healthy ? "ok" : "attention required", checks },
    { status: healthy ? 200 : 503 }
  );
}
