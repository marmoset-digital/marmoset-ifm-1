import { describe, it, expect } from "vitest";
import { mapGravityFormsToOrder } from "@/lib/mappers/gravity-forms";
import { validateOrder, isDeferredPayment } from "@/lib/validators/order";
import {
  creditCardOrder,
  bankTransferOrderWithCoupon,
  underThresholdBankTransfer,
  fullServiceOrder,
} from "./fixtures/gravity-forms";

function parse(payload: ReturnType<typeof creditCardOrder>) {
  return mapGravityFormsToOrder(payload, "4210");
}

describe("Validator — happy paths", () => {
  it("accepts a complete credit card order", () => {
    const result = validateOrder(parse(creditCardOrder()));
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("accepts a bank transfer at or above the threshold", () => {
    const result = validateOrder(parse(bankTransferOrderWithCoupon()));
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("accepts a full service order without warnings about missing specs", () => {
    const result = validateOrder(parse(fullServiceOrder()));
    expect(result.valid).toBe(true);
    expect(result.warnings.join(" ")).not.toContain("no tank specifications");
    expect(result.warnings.join(" ")).not.toContain("no piping specifications");
  });
});

describe("Validator — the $20,000 threshold", () => {
  it("rejects a bank transfer under the threshold", () => {
    const order = parse(underThresholdBankTransfer());
    expect(order.pricing.total).toBe(8140);

    const result = validateOrder(order);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toContain("Bank Transfer is not permitted");
    expect(result.errors.join(" ")).toContain("$20,000");
  });

  it("rejects a cheque under the threshold as well", () => {
    const order = parse({ ...underThresholdBankTransfer(), "84": "Cheque" });
    const result = validateOrder(order);
    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toContain("Cheque is not permitted");
  });

  it("allows a cheque at or above the threshold", () => {
    const order = parse({ ...bankTransferOrderWithCoupon(), "84": "Cheque" });
    expect(validateOrder(order).valid).toBe(true);
  });

  it("allows a credit card at any amount", () => {
    const small = parse({ ...underThresholdBankTransfer(), "84": "Credit Card" });
    expect(validateOrder(small).valid).toBe(true);
  });

  it("treats exactly $20,000 as allowed for deferred payment", () => {
    const order = parse({
      ...underThresholdBankTransfer(),
      "65": "$18,181.82",
      "73.2": "0.00",
      "74.2": "1818.18",
      "72": "$20,000.00",
      "24.2": "18181.82",
    });
    expect(order.pricing.total).toBe(20000);
    expect(validateOrder(order).valid).toBe(true);
  });

  it("classifies deferred payment methods correctly", () => {
    expect(isDeferredPayment("Bank Transfer")).toBe(true);
    expect(isDeferredPayment("Cheque")).toBe(true);
    expect(isDeferredPayment("Credit Card")).toBe(false);
  });
});

describe("Validator — required fields", () => {
  const requiredCases: Array<[string, Record<string, string>, string]> = [
    ["unique ID", { "1": "" }, "Missing unique order ID"],
    ["email", { "5": "" }, "Missing customer email"],
    ["phone", { "6": "" }, "Missing customer phone"],
    ["job street", { "8.1": "" }, "Missing job location street address"],
    ["postcode", { "8.5": "" }, "Missing job location postcode"],
    ["billing name", { "11": "" }, "Missing billing name"],
    ["service type", { "17": "" }, "Missing service type"],
    ["hydraulic engineer", { "86": "" }, "Missing hydraulic engineer name"],
    ["payment method", { "84": "" }, "Missing payment method"],
  ];

  for (const [label, override, expected] of requiredCases) {
    it(`rejects a submission with no ${label}`, () => {
      const result = validateOrder(parse({ ...creditCardOrder(), ...override }));
      expect(result.valid).toBe(false);
      expect(result.errors).toContain(expected);
    });
  }
});

describe("Validator — consent", () => {
  it("rejects an order without the terms of service accepted", () => {
    const result = validateOrder(parse({ ...creditCardOrder(), "79.1": "" }));
    expect(result.errors).toContain("Terms of service not accepted");
  });

  it("rejects an order without the exclusions accepted", () => {
    const result = validateOrder(parse({ ...creditCardOrder(), "80": "" }));
    expect(result.errors).toContain("Exclusions not accepted");
  });

  it("rejects an order without the rock or sand strata terms accepted", () => {
    const result = validateOrder(parse({ ...creditCardOrder(), "81": "" }));
    expect(result.errors).toContain("Rock or sand strata terms not accepted");
  });
});

describe("Validator — warnings", () => {
  it("warns when a credit card order carries no eWAY transaction ID", () => {
    const result = validateOrder(
      parse({ ...creditCardOrder(), transaction_id: "" })
    );
    expect(result.valid).toBe(true); // Not fatal at validation time
    expect(result.warnings.join(" ")).toContain("no eWAY transaction ID");
  });

  it("warns when GST is zero on a priced order", () => {
    const result = validateOrder(parse({ ...creditCardOrder(), "74.2": "0" }));
    expect(result.warnings.join(" ")).toContain("GST is $0");
  });

  it("warns when the invoice would not match the quote total", () => {
    // Total inflated by $500 with no matching line item
    const result = validateOrder(
      parse({ ...creditCardOrder(), "72": "$37,526.00" })
    );
    expect(result.warnings.join(" ")).toContain("does not match the quote");
  });

  it("does not warn about totals on a correctly priced order", () => {
    const result = validateOrder(parse(creditCardOrder()));
    expect(result.warnings.join(" ")).not.toContain("does not match the quote");
  });

  it("rejects a zero total outright", () => {
    const result = validateOrder(parse({ ...creditCardOrder(), "72": "$0.00" }));
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("Order total must be greater than $0");
  });
});
