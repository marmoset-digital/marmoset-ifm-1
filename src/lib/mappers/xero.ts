// ===========================================
// PARSED ORDER → XERO MAPPER
// ===========================================
// Maps our structured ParsedOrder into Xero API payloads for creating
// contacts and invoices.
//
// All Gravity Forms prices are GST-exclusive — field 74 (GST) is calculated
// as F70 * 0.1, where F70 is the subtotal plus area loading. So the invoice
// is raised with LineAmountTypes "Exclusive" and Xero adds the GST itself.

import type { ParsedOrder } from "@/types";

export const GST_RATE = 0.1;

// Revenue account that stormwater sales are booked to. 200 is "Sales" in the
// default Xero AU chart of accounts. Override per organisation without a
// code change.
const REVENUE_ACCOUNT_CODE = process.env.XERO_REVENUE_ACCOUNT_CODE || "200";

// Payment terms, in days from the invoice date.
const PAYMENT_TERMS_DAYS = parseInt(process.env.XERO_PAYMENT_TERMS_DAYS || "14");

interface XeroLineItem {
  Description: string;
  Quantity: number;
  UnitAmount: number;
  AccountCode: string;
  TaxType: string;
}

/**
 * Round to 2 decimal places without floating point drift.
 */
function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Build the Xero contact payload.
 */
export function buildXeroContactPayload(order: ParsedOrder) {
  return {
    Name:
      order.billing.name ||
      `${order.customer.firstName} ${order.customer.lastName}`,
    FirstName: order.customer.firstName,
    LastName: order.customer.lastName,
    EmailAddress: order.customer.email,
    Phones: [
      {
        PhoneType: "MOBILE",
        PhoneNumber: order.customer.phone,
      },
    ],
    Addresses: [
      {
        AddressType: "STREET",
        AddressLine1: order.billing.street,
        AddressLine2: order.billing.street2,
        City: order.billing.city,
        Region: order.billing.state,
        PostalCode: order.billing.postcode,
        Country: order.billing.country,
      },
    ],
  };
}

/**
 * Build itemised Xero invoice line items from the order.
 * All amounts are GST-exclusive.
 */
export function buildXeroLineItems(order: ParsedOrder): XeroLineItem[] {
  const lines: XeroLineItem[] = [];
  const account = REVENUE_ACCOUNT_CODE;

  const line = (
    Description: string,
    Quantity: number,
    UnitAmount: number
  ): XeroLineItem => ({
    Description,
    Quantity,
    UnitAmount: money(UnitAmount),
    AccountCode: account,
    TaxType: "OUTPUT",
  });

  // OSD Tanks
  for (const tank of order.osdTanks) {
    lines.push(
      line(
        `OSD Tank ${tank.tankNumber} — ${tank.length} × ${tank.width} × ${tank.height}`,
        1,
        tank.price
      )
    );
  }

  // Piping runs
  for (const pipe of order.piping) {
    lines.push(
      line(
        `Stormwater Pipe Run ${pipe.pipeNumber} — ${pipe.width}`,
        pipe.lengthMetres,
        pipe.pricePerMetre
      )
    );
  }

  // Driveway finish
  if (order.addOns.drivewayFinish.required !== "No") {
    lines.push(
      line(
        `Driveway Finish — ${order.addOns.drivewayFinish.required}`,
        1,
        order.addOns.drivewayFinish.price
      )
    );
  }

  // Grates
  if (order.addOns.grates.required && order.addOns.grates.required !== "No") {
    lines.push(
      line(`Grates — ${order.addOns.grates.required}`, 1, order.addOns.grates.price)
    );
  }

  // Step irons
  if (order.addOns.stepIrons) {
    lines.push(
      line(
        "Step Irons",
        order.addOns.stepIrons.quantity,
        order.addOns.stepIrons.price
      )
    );
  }

  // Mesh & orifice plates
  if (
    order.addOns.meshAndOrificePlates.required &&
    order.addOns.meshAndOrificePlates.required !== "No"
  ) {
    lines.push(
      line(
        `Mesh & Orifice Plate(s) — ${order.addOns.meshAndOrificePlates.required}`,
        1,
        order.addOns.meshAndOrificePlates.price
      )
    );
  }

  // Pipe to street
  if (order.addOns.pipeToStreet.required) {
    lines.push(
      line(
        `Pipe to Street — ${order.addOns.pipeToStreet.length}`,
        1,
        order.addOns.pipeToStreet.price
      )
    );
  }

  // Kerb inlet pits
  for (const pit of order.addOns.kerbInletPits) {
    lines.push(
      line(
        `Kerb Inlet Pit ${pit.pitNumber} — Depth: ${pit.installationDepth}`,
        1,
        pit.price
      )
    );
  }

  // Head wall
  if (order.addOns.headWall) {
    lines.push(line("Head Wall", 1, order.addOns.headWall.price));
  }

  // Area loading surcharge — uses the resolved suburb name, not the AL code
  if (order.pricing.areaLoading > 0) {
    lines.push(
      line(
        `Area Loading Surcharge — ${order.jobDetails.generalLocation}`,
        1,
        order.pricing.areaLoading
      )
    );
  }

  // Coupon discount.
  // pricing.discount is the GST-inclusive amount taken off the quote total,
  // so the GST-exclusive line is discount / 1.1. Without this line the
  // invoice would be raised for more than the customer actually paid.
  if (order.pricing.discount > 0) {
    const label = order.pricing.couponCode
      ? `Discount — coupon ${order.pricing.couponCode}`
      : "Discount";
    lines.push(line(label, 1, -(order.pricing.discount / (1 + GST_RATE))));
  }

  return lines;
}

/**
 * Work out what Xero will calculate for this invoice.
 * Used to reconcile the invoice against the amount actually charged.
 */
export function calculateInvoiceTotals(order: ParsedOrder): {
  exGst: number;
  gst: number;
  total: number;
} {
  const lines = buildXeroLineItems(order);
  const exGst = money(
    lines.reduce((sum, l) => sum + l.Quantity * l.UnitAmount, 0)
  );
  const gst = money(exGst * GST_RATE);
  return { exGst, gst, total: money(exGst + gst) };
}

/**
 * Build the full Xero invoice payload.
 */
export function buildXeroInvoicePayload(
  order: ParsedOrder,
  xeroContactId: string
) {
  const lineItems = buildXeroLineItems(order);

  // Credit card orders are already paid, so the invoice is raised as
  // AUTHORISED. Bank transfer and cheque orders stay as DRAFT until the
  // funds are confirmed, then move to AUTHORISED.
  const status =
    order.payment.method === "Credit Card" ? "AUTHORISED" : "DRAFT";

  const dueDate = new Date(
    Date.now() + PAYMENT_TERMS_DAYS * 24 * 60 * 60 * 1000
  );

  return {
    Type: "ACCREC", // Accounts Receivable (sales invoice)
    Contact: { ContactID: xeroContactId },
    Status: status,
    Date: new Date().toISOString().split("T")[0],
    DueDate: dueDate.toISOString().split("T")[0],
    Reference: order.uniqueId, // e.g. "SW100"
    LineAmountTypes: "Exclusive",
    LineItems: lineItems,
  };
}
