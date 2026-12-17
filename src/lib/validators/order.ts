// ===========================================
// ORDER VALIDATOR
// ===========================================
// Validates parsed orders before processing.
// Includes the $20,000 deferred-payment threshold rule.

import { calculateInvoiceTotals } from "@/lib/mappers/xero";
import type { ParsedOrder, PaymentMethod } from "@/types";

/**
 * Payment methods where the money does not arrive at submission time.
 * These are only permitted at or above the threshold.
 */
export const DEFERRED_PAYMENT_METHODS: PaymentMethod[] = [
  "Bank Transfer",
  "Cheque",
];

export const VALID_PAYMENT_METHODS: PaymentMethod[] = [
  "Credit Card",
  "Bank Transfer",
  "Cheque",
];

function threshold(): number {
  return parseInt(process.env.MINIMUM_CREDIT_CARD_THRESHOLD || "20000");
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Is this a payment method where funds are confirmed later?
 */
export function isDeferredPayment(method: PaymentMethod): boolean {
  return DEFERRED_PAYMENT_METHODS.includes(method);
}

/**
 * Validate a parsed order before processing.
 */
export function validateOrder(order: ParsedOrder): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const MINIMUM_CC_THRESHOLD = threshold();

  // --- Required fields ---
  if (!order.uniqueId) errors.push("Missing unique order ID");
  if (!order.customer.firstName) errors.push("Missing customer first name");
  if (!order.customer.lastName) errors.push("Missing customer last name");
  if (!order.customer.email) errors.push("Missing customer email");
  if (!order.customer.phone) errors.push("Missing customer phone");
  if (!order.jobLocation.street)
    errors.push("Missing job location street address");
  if (!order.jobLocation.city) errors.push("Missing job location city");
  if (!order.jobLocation.postcode) errors.push("Missing job location postcode");
  if (!order.billing.name) errors.push("Missing billing name");
  if (!order.jobDetails.serviceType) errors.push("Missing service type");
  if (!order.jobDetails.hydraulicEngineerName)
    errors.push("Missing hydraulic engineer name");

  // --- Payment method ---
  if (!order.payment.method) {
    errors.push("Missing payment method");
  } else if (!VALID_PAYMENT_METHODS.includes(order.payment.method)) {
    errors.push(`Unrecognised payment method: ${order.payment.method}`);
  }

  // SERVER-SIDE ENFORCEMENT: the $20k threshold.
  // Cheque is included here as well as bank transfer — both defer the funds,
  // and the exported form does not currently hide either one below the
  // threshold, so this is the only place the rule is applied.
  if (
    order.payment.method &&
    isDeferredPayment(order.payment.method) &&
    order.pricing.total < MINIMUM_CC_THRESHOLD
  ) {
    errors.push(
      `${order.payment.method} is not permitted for orders under ` +
        `$${MINIMUM_CC_THRESHOLD.toLocaleString()}. ` +
        `Order total is $${order.pricing.total.toLocaleString()}. ` +
        `Credit card payment is required.`
    );
  }

  // --- Terms & conditions ---
  if (!order.jobDetails.termsAccepted) {
    errors.push("Terms of service not accepted");
  }
  if (!order.jobDetails.rockOrSandAccepted) {
    errors.push("Rock or sand strata terms not accepted");
  }
  if (!order.jobDetails.exclusionsAccepted) {
    errors.push("Exclusions not accepted");
  }

  // --- Pricing sanity checks ---
  if (order.pricing.total <= 0) {
    errors.push("Order total must be greater than $0");
  }

  if (order.pricing.gst <= 0 && order.pricing.subtotal > 0) {
    warnings.push("GST is $0 — this may indicate a pricing issue");
  }

  // The invoice we are about to raise in Xero must match the quote total.
  // A gap here means the customer would be billed a different amount from
  // the one they agreed to, so it is worth catching before anything syncs.
  if (order.pricing.total > 0) {
    const invoice = calculateInvoiceTotals(order);
    const variance = Math.abs(invoice.total - order.pricing.total);

    if (variance > 0.05) {
      warnings.push(
        `Invoice total ($${invoice.total.toFixed(2)}) does not match the quote ` +
          `total ($${order.pricing.total.toFixed(2)}) — variance ` +
          `$${variance.toFixed(2)}. Check the invoice before sending it.`
      );
    }
  }

  // --- Credit card orders must carry a gateway reference ---
  if (order.payment.method === "Credit Card" && !order.payment.transactionId) {
    warnings.push(
      "Credit card order has no eWAY transaction ID — payment cannot be verified"
    );
  }

  // --- Service-specific validation ---
  const serviceType = order.jobDetails.serviceType ?? "";

  if (
    (serviceType.includes("OSD") || serviceType.includes("full service")) &&
    order.osdTanks.length === 0
  ) {
    warnings.push("OSD service selected but no tank specifications provided");
  }

  if (
    (serviceType.includes("Easement") || serviceType.includes("full service")) &&
    order.piping.length === 0
  ) {
    warnings.push(
      "Stormwater easement selected but no piping specifications provided"
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}
