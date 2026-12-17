import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isAdminRequest } from "@/lib/auth";

const URL_BASE = "https://example.test/api/orders";
const SECRET = "test-shared-secret";

describe("isAdminRequest", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env.GF_WEBHOOK_SECRET;
    process.env.GF_WEBHOOK_SECRET = SECRET;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.GF_WEBHOOK_SECRET;
    else process.env.GF_WEBHOOK_SECRET = original;
  });

  it("refuses a request with no secret", () => {
    expect(isAdminRequest(new Request(URL_BASE))).toBe(false);
  });

  it("refuses a wrong secret", () => {
    expect(isAdminRequest(new Request(`${URL_BASE}?secret=wrong`))).toBe(false);
  });

  it("refuses a secret that only shares a prefix", () => {
    expect(
      isAdminRequest(new Request(`${URL_BASE}?secret=${SECRET}-extra`))
    ).toBe(false);
  });

  it("accepts the secret as a query parameter", () => {
    expect(isAdminRequest(new Request(`${URL_BASE}?secret=${SECRET}`))).toBe(
      true
    );
  });

  it("accepts the secret in the x-gf-signature header", () => {
    const request = new Request(URL_BASE, {
      headers: { "x-gf-signature": SECRET },
    });
    expect(isAdminRequest(request)).toBe(true);
  });

  it("fails closed when no secret is configured", () => {
    delete process.env.GF_WEBHOOK_SECRET;
    expect(isAdminRequest(new Request(URL_BASE))).toBe(false);
    expect(isAdminRequest(new Request(`${URL_BASE}?secret=`))).toBe(false);
  });
});
