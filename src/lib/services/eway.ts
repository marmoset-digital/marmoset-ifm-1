// ===========================================
// eWAY PAYMENT SERVICE — VERIFY ONLY
// ===========================================
// Docs: https://eway.io/api-v3/
//
// The Gravity Forms eWAY add-on takes the card payment at the moment the
// form is submitted. By the time this engine receives the webhook the money
// has already moved, and the gateway reference is on the entry as
// `transaction_id`.
//
// This service therefore VERIFIES an existing transaction. It never creates
// a new charge. An earlier version fell back to creating a charge when no
// transaction ID was present, but it sent no card details, so that path
// could only ever fail — and it masked the real problem, which was reading
// the wrong key off the payload.

import { withSyncLogging } from "@/lib/sync-logger";
import type { ParsedOrder } from "@/types";

const EWAY_ENDPOINT = process.env.EWAY_ENDPOINT || "https://api.ewaypayments.com";
const EWAY_API_KEY = process.env.EWAY_API_KEY!;
const EWAY_API_PASSWORD = process.env.EWAY_API_PASSWORD!;

// A payment is treated as matching the order if it is within this many
// dollars. Covers rounding between Gravity Forms and the gateway.
const AMOUNT_TOLERANCE = 0.02;

export interface PaymentVerificationResult {
  success: boolean;
  transactionId: string | null;
  amountVerified: boolean;
  errorMessage: string | null;
}

/**
 * Base64-encoded auth header for the eWAY Rapid API.
 */
function getAuthHeader(): string {
  const credentials = Buffer.from(
    `${EWAY_API_KEY}:${EWAY_API_PASSWORD}`
  ).toString("base64");
  return `Basic ${credentials}`;
}

/**
 * Verify an eWAY transaction that the Gravity Forms add-on already processed.
 *
 * Returns success only when the gateway confirms the transaction succeeded.
 * An amount mismatch is reported separately so the caller can decide whether
 * to hold the order rather than silently invoicing a different figure.
 */
export async function verifyPayment(
  orderId: string,
  order: ParsedOrder
): Promise<PaymentVerificationResult> {
  const transactionId = order.payment.transactionId;

  if (!transactionId) {
    return {
      success: false,
      transactionId: null,
      amountVerified: false,
      errorMessage:
        "No eWAY transaction ID on the submission. The Gravity Forms eWAY " +
        "feed either did not run or did not complete. Check the entry in " +
        "WordPress before retrying.",
    };
  }

  return withSyncLogging(
    {
      orderId,
      service: "eway",
      action: "verify_transaction",
      requestPayload: { transactionId, expectedAmount: order.pricing.total },
    },
    async () => {
      const response = await fetch(
        `${EWAY_ENDPOINT}/Transaction/${encodeURIComponent(transactionId)}`,
        {
          method: "GET",
          headers: {
            Authorization: getAuthHeader(),
            Accept: "application/json",
          },
        }
      );

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(
          `eWAY verification failed (${response.status}): ${errorText}`
        );
      }

      const result = await response.json();
      const txn = result?.Transactions?.[0];

      if (!txn) {
        return {
          success: false,
          transactionId,
          amountVerified: false,
          errorMessage: `eWAY returned no transaction for ID ${transactionId}`,
        };
      }

      const approved = txn.TransactionStatus === true;

      // eWAY reports amounts in cents.
      const gatewayAmount = Number(txn.TotalAmount ?? 0) / 100;
      const amountVerified =
        Math.abs(gatewayAmount - order.pricing.total) <= AMOUNT_TOLERANCE;

      if (!approved) {
        return {
          success: false,
          transactionId,
          amountVerified,
          errorMessage:
            txn.ResponseMessage ??
            `eWAY transaction ${transactionId} was not approved`,
        };
      }

      if (!amountVerified) {
        return {
          success: false,
          transactionId,
          amountVerified: false,
          errorMessage:
            `Payment amount mismatch: eWAY charged $${gatewayAmount.toFixed(2)} ` +
            `but the order total is $${order.pricing.total.toFixed(2)}. ` +
            `Order held for manual review.`,
        };
      }

      return {
        success: true,
        transactionId,
        amountVerified: true,
        errorMessage: null,
      };
    }
  );
}
