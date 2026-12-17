// ===========================================
// SHARED-SECRET CHECK FOR ADMIN ENDPOINTS
// ===========================================
// The order list, order detail and retry endpoints expose customer details
// and can trigger writes to ServiceM8 and Xero, so they must never be open.
//
// Unlike the webhook receivers, this check fails closed: with no secret
// configured, every request is refused.

import { timingSafeEqual } from "crypto";

export function secretsMatch(
  candidate: string | null,
  expected: string
): boolean {
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * True when the request carries the shared secret, either in the
 * `x-gf-signature` header or the `?secret=` query parameter.
 */
export function isAdminRequest(request: Request): boolean {
  const expected = process.env.GF_WEBHOOK_SECRET;
  if (!expected) return false;

  if (secretsMatch(request.headers.get("x-gf-signature"), expected)) {
    return true;
  }
  const url = new URL(request.url);
  return secretsMatch(url.searchParams.get("secret"), expected);
}
