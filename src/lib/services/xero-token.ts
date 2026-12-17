// ===========================================
// XERO TOKEN MANAGER
// ===========================================
// Xero access tokens last 30 minutes and the refresh token rotates on every
// use. Vercel functions are stateless, so tokens are held in Supabase
// (integration_tokens) rather than in memory or in environment variables.
//
// The environment variables XERO_ACCESS_TOKEN / XERO_REFRESH_TOKEN /
// XERO_TENANT_ID are used ONCE, to seed the table. After that the database
// row is authoritative and the env vars can be left as they are.

import { supabase } from "@/lib/supabase";

const XERO_TOKEN_URL = "https://identity.xero.com/connect/token";
const XERO_CONNECTIONS_URL = "https://api.xero.com/connections";
const SERVICE = "xero";

// Refresh this far ahead of expiry so a long-running request cannot have the
// token expire underneath it.
const EXPIRY_BUFFER_MS = 120_000;

const XERO_CLIENT_ID = process.env.XERO_CLIENT_ID!;
const XERO_CLIENT_SECRET = process.env.XERO_CLIENT_SECRET!;

export interface XeroToken {
  accessToken: string;
  refreshToken: string;
  tenantId: string;
  expiresAt: Date;
}

interface TokenRow {
  access_token: string;
  refresh_token: string;
  tenant_id: string | null;
  expires_at: string;
}

function basicAuthHeader(): string {
  const credentials = Buffer.from(
    `${XERO_CLIENT_ID}:${XERO_CLIENT_SECRET}`
  ).toString("base64");
  return `Basic ${credentials}`;
}

function rowToToken(row: TokenRow): XeroToken {
  return {
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    tenantId: row.tenant_id ?? "",
    expiresAt: new Date(row.expires_at),
  };
}

/**
 * Read the stored token row, if there is one.
 */
async function readStoredToken(): Promise<XeroToken | null> {
  const { data, error } = await supabase
    .from("integration_tokens")
    .select("access_token, refresh_token, tenant_id, expires_at")
    .eq("service", SERVICE)
    .maybeSingle();

  if (error) {
    console.error("[XeroToken] Failed to read stored token:", error.message);
    return null;
  }
  if (!data) return null;

  return rowToToken(data as TokenRow);
}

/**
 * Write the token pair back to Supabase.
 */
async function writeToken(token: XeroToken): Promise<void> {
  const { error } = await supabase.from("integration_tokens").upsert(
    {
      service: SERVICE,
      access_token: token.accessToken,
      refresh_token: token.refreshToken,
      tenant_id: token.tenantId,
      expires_at: token.expiresAt.toISOString(),
    },
    { onConflict: "service" }
  );

  if (error) {
    // A failure here is serious: the rotated refresh token would be lost and
    // the connection would need re-authorising by hand.
    throw new Error(
      `Failed to persist Xero tokens: ${error.message}. ` +
        `Re-run xero-get-tokens.mjs if the connection stops working.`
    );
  }
}

/**
 * Seed the token table from environment variables the first time this runs.
 * The stored expiry is set to now, which forces an immediate refresh — that
 * both proves the refresh token works and gives us a real expiry timestamp.
 */
async function bootstrapFromEnv(): Promise<XeroToken> {
  const accessToken = process.env.XERO_ACCESS_TOKEN;
  const refreshToken = process.env.XERO_REFRESH_TOKEN;
  const tenantId = process.env.XERO_TENANT_ID;

  if (!refreshToken) {
    throw new Error(
      "No Xero tokens in the database and XERO_REFRESH_TOKEN is not set. " +
        "Run `node xero-get-tokens.mjs` and add the three values to Vercel."
    );
  }

  const seeded: XeroToken = {
    accessToken: accessToken ?? "",
    refreshToken,
    tenantId: tenantId ?? "",
    expiresAt: new Date(0),
  };

  await writeToken(seeded);
  console.log("[XeroToken] Seeded token store from environment variables");
  return seeded;
}

/**
 * Exchange the refresh token for a new access token.
 * Xero returns a NEW refresh token each time, so the old one stops working.
 */
async function refreshToken(current: XeroToken): Promise<XeroToken> {
  const response = await fetch(XERO_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: basicAuthHeader(),
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: current.refreshToken,
    }),
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok || !body.access_token) {
    const detail = body.error_description ?? body.error ?? response.statusText;

    // Another concurrent invocation may have already rotated the token. Re-read
    // before giving up — if the stored token is now usable, use that instead.
    const reread = await readStoredToken();
    if (
      reread &&
      reread.refreshToken !== current.refreshToken &&
      reread.expiresAt.getTime() > Date.now() + EXPIRY_BUFFER_MS
    ) {
      console.log("[XeroToken] Another request refreshed the token — using it");
      return reread;
    }

    throw new Error(
      `Xero token refresh failed (${response.status}): ${detail}. ` +
        `Re-run xero-get-tokens.mjs to re-authorise.`
    );
  }

  const expiresInSeconds = Number(body.expires_in ?? 1800);

  let tenantId = current.tenantId;
  if (!tenantId) {
    tenantId = await fetchTenantId(body.access_token);
  }

  const next: XeroToken = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? current.refreshToken,
    tenantId,
    expiresAt: new Date(Date.now() + expiresInSeconds * 1000),
  };

  await writeToken(next);
  console.log("[XeroToken] Access token refreshed");
  return next;
}

/**
 * Look up the Xero organisation (tenant) ID for the connected account.
 */
async function fetchTenantId(accessToken: string): Promise<string> {
  const response = await fetch(XERO_CONNECTIONS_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch Xero connections (${response.status})`);
  }

  const connections = await response.json();
  const tenantId = connections?.[0]?.tenantId;

  if (!tenantId) {
    throw new Error("Xero returned no connected organisations");
  }

  return tenantId;
}

/**
 * Get a Xero access token that is valid right now, refreshing if needed.
 */
export async function getValidXeroToken(): Promise<XeroToken> {
  let token = await readStoredToken();

  if (!token) {
    token = await bootstrapFromEnv();
  }

  const stillValid =
    token.accessToken !== "" &&
    token.expiresAt.getTime() > Date.now() + EXPIRY_BUFFER_MS;

  if (stillValid) {
    return token;
  }

  return refreshToken(token);
}

/**
 * Force a refresh — used when Xero returns 401 despite a token that looked
 * valid (for example after the connection was re-authorised elsewhere).
 */
export async function forceRefreshXeroToken(): Promise<XeroToken> {
  const token = (await readStoredToken()) ?? (await bootstrapFromEnv());
  return refreshToken(token);
}
