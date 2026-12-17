import { describe, it, expect } from "vitest";
import { mapGravityFormsToOrder } from "@/lib/mappers/gravity-forms";
import {
  buildXeroContactPayload,
  buildXeroLineItems,
  buildXeroInvoicePayload,
  calculateInvoiceTotals,
} from "@/lib/mappers/xero";
import {
  creditCardOrder,
  bankTransferOrderWithCoupon,
  fullServiceOrder,
} from "./fixtures/gravity-forms";

function parse(payload: ReturnType<typeof creditCardOrder>) {
  return mapGravityFormsToOrder(payload, "4210");
}

describe("Xero contact payload", () => {
  const contact = buildXeroContactPayload(parse(creditCardOrder()));

  it("uses the billing name as the Xero contact name", () => {
    expect(contact.Name).toBe("Nguyen Building Pty Ltd");
  });

  it("falls back to the customer name when there is no billing name", () => {
    const order = parse(creditCardOrder());
    order.billing.name = "";
    expect(buildXeroContactPayload(order).Name).toBe("Jane Nguyen");
  });

  it("includes email, phone and the billing address", () => {
    expect(contact.EmailAddress).toBe("jane.nguyen@example.com.au");
    expect(contact.Phones[0].PhoneNumber).toBe("0412 345 678");
    expect(contact.Addresses[0].City).toBe("Parramatta");
    expect(contact.Addresses[0].Region).toBe("NSW");
  });
});

describe("Xero line items", () => {
  it("itemises a simple order", () => {
    const lines = buildXeroLineItems(parse(creditCardOrder()));
    const descriptions = lines.map((l) => l.Description);

    expect(descriptions).toEqual([
      "OSD Tank 1 — A: 1-6m × B: 3-5m × A: 0-1.5m",
      "Step Irons",
      "Area Loading Surcharge — Fairfield - Liverpool",
    ]);
  });

  it("names the area loading line by suburb, never by AL code", () => {
    const lines = buildXeroLineItems(parse(creditCardOrder()));
    const areaLine = lines.find((l) => l.Description.includes("Area Loading"))!;
    expect(areaLine.Description).toBe(
      "Area Loading Surcharge — Fairfield - Liverpool"
    );
    expect(areaLine.Description).not.toContain("AL7");
  });

  it("charges step irons by quantity, not as a single line", () => {
    const lines = buildXeroLineItems(parse(creditCardOrder()));
    const stepIrons = lines.find((l) => l.Description === "Step Irons")!;
    expect(stepIrons.Quantity).toBe(2);
    expect(stepIrons.UnitAmount).toBe(300);
  });

  it("charges piping per linear metre", () => {
    const lines = buildXeroLineItems(parse(fullServiceOrder()));
    const pipe = lines.find((l) => l.Description.includes("Pipe Run 1"))!;
    expect(pipe.Quantity).toBe(20);
    expect(pipe.UnitAmount).toBe(450);
  });

  it("itemises every component of a full service order", () => {
    const lines = buildXeroLineItems(parse(fullServiceOrder()));
    const descriptions = lines.map((l) => l.Description).join(" | ");

    expect(descriptions).toContain("OSD Tank 1");
    expect(descriptions).toContain("OSD Tank 2");
    expect(descriptions).toContain("Stormwater Pipe Run 1");
    expect(descriptions).toContain("Stormwater Pipe Run 2");
    expect(descriptions).toContain("Driveway Finish — Yes (2 of them)");
    expect(descriptions).toContain("Grates — Yes - Load Rating Class D");
    expect(descriptions).toContain("Mesh & Orifice Plate(s)");
    expect(descriptions).toContain("Pipe to Street — 12 - 24m");
    expect(descriptions).toContain("Kerb Inlet Pit 1 — Depth: 1.5-2.24m");
    expect(descriptions).toContain("Head Wall");
    expect(descriptions).toContain("Area Loading Surcharge — Central Coast");
  });

  it("uses the configured revenue account and GST tax type on every line", () => {
    const lines = buildXeroLineItems(parse(fullServiceOrder()));
    for (const l of lines) {
      expect(l.AccountCode).toBe("200");
      expect(l.TaxType).toBe("OUTPUT");
    }
  });

  it("adds no discount line when no coupon was used", () => {
    const lines = buildXeroLineItems(parse(creditCardOrder()));
    expect(lines.some((l) => l.UnitAmount < 0)).toBe(false);
  });

  it("adds a negative discount line when a coupon was used", () => {
    const lines = buildXeroLineItems(parse(bankTransferOrderWithCoupon()));
    const discount = lines.find((l) => l.UnitAmount < 0)!;

    expect(discount).toBeDefined();
    expect(discount.Description).toBe("Discount — coupon SAVE2000");
    // $2,000 off the GST-inclusive total is $1,818.18 excluding GST
    expect(discount.UnitAmount).toBeCloseTo(-1818.18, 2);
  });
});

describe("Xero invoice reconciliation", () => {
  // This is the test that matters most: the invoice raised in Xero must
  // equal the amount the customer agreed to and, for credit card orders,
  // the amount eWAY actually charged.
  const cases: Array<[string, ReturnType<typeof creditCardOrder>]> = [
    ["credit card order", creditCardOrder()],
    ["bank transfer with coupon", bankTransferOrderWithCoupon()],
    ["full service order", fullServiceOrder()],
  ];

  for (const [label, payload] of cases) {
    it(`invoice total matches the quote total — ${label}`, () => {
      const order = parse(payload);
      const totals = calculateInvoiceTotals(order);

      expect(totals.total).toBeCloseTo(order.pricing.total, 2);
    });

    it(`invoice GST matches the quoted GST — ${label}`, () => {
      const order = parse(payload);
      const totals = calculateInvoiceTotals(order);
      const expectedGst =
        order.pricing.discount > 0
          ? order.pricing.total - totals.exGst
          : order.pricing.gst;

      expect(totals.gst).toBeCloseTo(expectedGst, 2);
    });
  }

  it("ex-GST lines equal the subtotal plus area loading when no coupon applies", () => {
    const order = parse(creditCardOrder());
    const totals = calculateInvoiceTotals(order);
    expect(totals.exGst).toBeCloseTo(order.pricing.subtotalWithLoading, 2);
  });
});

describe("Xero invoice payload", () => {
  it("raises a credit card invoice as AUTHORISED", () => {
    const invoice = buildXeroInvoicePayload(parse(creditCardOrder()), "contact-1");
    expect(invoice.Status).toBe("AUTHORISED");
  });

  it("raises a bank transfer invoice as DRAFT", () => {
    const invoice = buildXeroInvoicePayload(
      parse(bankTransferOrderWithCoupon()),
      "contact-1"
    );
    expect(invoice.Status).toBe("DRAFT");
  });

  it("raises a cheque invoice as DRAFT", () => {
    const order = parse({ ...bankTransferOrderWithCoupon(), "84": "Cheque" });
    expect(buildXeroInvoicePayload(order, "contact-1").Status).toBe("DRAFT");
  });

  it("uses the unique order code as the invoice reference", () => {
    const invoice = buildXeroInvoicePayload(parse(creditCardOrder()), "contact-1");
    expect(invoice.Reference).toBe("SW100");
  });

  it("is an accounts receivable invoice with GST-exclusive amounts", () => {
    const invoice = buildXeroInvoicePayload(parse(creditCardOrder()), "contact-1");
    expect(invoice.Type).toBe("ACCREC");
    expect(invoice.LineAmountTypes).toBe("Exclusive");
    expect(invoice.Contact).toEqual({ ContactID: "contact-1" });
  });

  it("sets a due date after the invoice date", () => {
    const invoice = buildXeroInvoicePayload(parse(creditCardOrder()), "contact-1");
    expect(new Date(invoice.DueDate).getTime()).toBeGreaterThan(
      new Date(invoice.Date).getTime()
    );
  });
});
