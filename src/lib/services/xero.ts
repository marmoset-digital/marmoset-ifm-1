// ===========================================
// XERO SERVICE
// ===========================================
// Creates contacts, invoices and payments in Xero.
// Docs: https://developer.xero.com/documentation/api/accounting
//
// Tokens are handled by xero-token.ts, which refreshes them automatically
// and stores the rotating refresh token in Supabase.

import { withSyncLogging } from "@/lib/sync-logger";
import {
  getValidXeroToken,
  forceRefreshXeroToken,
} from "@/lib/services/xero-token";
import {
  buildXeroContactPayload,
  buildXeroInvoicePayload,
} from "@/lib/mappers/xero";
import type { ParsedOrder } from "@/types";

const XERO_BASE_URL = "https://api.xero.com/api.xro/2.0";

// Bank or clearing account that eWAY settlements are recorded against.
// 090 is "Business Bank Account" in the default Xero AU chart of accounts.
const XERO_BANK_ACCOUNT_CODE = process.env.XERO_BANK_ACCOUNT_CODE || "090";

/**
 * Make an authenticated request to Xero.
 * Retries once on 401 after forcing a token refresh.
 */
async function xeroRequest(
  path: string,
  method: "GET" | "POST" | "PUT" = "GET",
  body?: Record<string, unknown>,
  isRetry = false
): Promise<any> {
  const token = isRetry
    ? await forceRefreshXeroToken()
    : await getValidXeroToken();

  const response = await fetch(`${XERO_BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token.accessToken}`,
      "Xero-Tenant-Id": token.tenantId,
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (response.status === 401 && !isRetry) {
    console.warn("[Xero] 401 received — refreshing token and retrying once");
    return xeroRequest(path, method, body, true);
  }

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Xero API error (${response.status}): ${errorText}`);
  }

  return response.json();
}

/**
 * Search for an existing contact by email to avoid duplicates.
 *
 * The `where` clause contains quote characters, so the whole parameter has to
 * be URL encoded. Encoding only the email left the quotes raw, which Xero
 * rejected — every lookup silently returned null and created a duplicate
 * contact.
 */
async function findContactByEmail(email: string): Promise<string | null> {
  try {
    const where = `EmailAddress=="${email.replace(/"/g, '\\"')}"`;
    const result = await xeroRequest(
      `/Contacts?where=${encodeURIComponent(where)}`
    );

    if (result.Contacts && result.Contacts.length > 0) {
      return result.Contacts[0].ContactID;
    }
    return null;
  } catch (err) {
    console.warn("[Xero] Contact lookup failed, will create a new contact:", err);
    return null;
  }
}

/**
 * Create or find a contact in Xero.
 */
export async function createOrFindContact(
  orderId: string,
  order: ParsedOrder
): Promise<string> {
  const payload = buildXeroContactPayload(order);

  return withSyncLogging(
    {
      orderId,
      service: "xero",
      action: "create_or_find_contact",
      requestPayload: payload as Record<string, unknown>,
    },
    async () => {
      const existingId = await findContactByEmail(order.customer.email);
      if (existingId) {
        console.log(`[Xero] Found existing contact: ${existingId}`);
        return existingId;
      }

      const result = await xeroRequest("/Contacts", "POST", {
        Contacts: [payload],
      });

      const contactId = result.Contacts?.[0]?.ContactID;
      if (!contactId) {
        throw new Error("Xero did not return a Contact ID");
      }

      console.log(`[Xero] Created new contact: ${contactId}`);
      return contactId;
    }
  );
}

/**
 * Create an invoice in Xero.
 * Status is DRAFT for bank transfer or cheque, AUTHORISED for credit card.
 */
export async function createInvoice(
  orderId: string,
  order: ParsedOrder,
  xeroContactId: string
): Promise<string> {
  const payload = buildXeroInvoicePayload(order, xeroContactId);

  return withSyncLogging(
    {
      orderId,
      service: "xero",
      action: "create_invoice",
      requestPayload: payload as Record<string, unknown>,
    },
    async () => {
      const result = await xeroRequest("/Invoices", "POST", {
        Invoices: [payload],
      });

      const invoiceId = result.Invoices?.[0]?.InvoiceID;
      if (!invoiceId) {
        throw new Error("Xero did not return an Invoice ID");
      }

      console.log(`[Xero] Created invoice: ${invoiceId} (${payload.Status})`);
      return invoiceId;
    }
  );
}

/**
 * Move an existing invoice from DRAFT to AUTHORISED.
 * Used when a bank transfer clears and the order becomes billable.
 */
export async function authoriseInvoice(
  orderId: string,
  xeroInvoiceId: string
): Promise<void> {
  const payload = {
    Invoices: [{ InvoiceID: xeroInvoiceId, Status: "AUTHORISED" }],
  };

  await withSyncLogging(
    {
      orderId,
      service: "xero",
      action: "authorise_invoice",
      requestPayload: payload as Record<string, unknown>,
    },
    async () => {
      const result = await xeroRequest("/Invoices", "POST", payload);
      const status = result.Invoices?.[0]?.Status;

      if (status !== "AUTHORISED") {
        throw new Error(
          `Xero invoice ${xeroInvoiceId} is ${status ?? "unknown"} after the ` +
            `authorise call, expected AUTHORISED`
        );
      }

      console.log(`[Xero] Invoice authorised: ${xeroInvoiceId}`);
      return { invoiceId: xeroInvoiceId, status };
    }
  );
}

/**
 * Record a payment against a Xero invoice.
 * This marks the invoice as PAID once the funds are confirmed.
 */
export async function recordPayment(
  orderId: string,
  xeroInvoiceId: string,
  amount: number,
  reference: string
): Promise<string> {
  const payload = {
    Invoice: { InvoiceID: xeroInvoiceId },
    Account: { Code: XERO_BANK_ACCOUNT_CODE },
    Date: new Date().toISOString().split("T")[0],
    Amount: amount,
    Reference: reference,
  };

  return withSyncLogging(
    {
      orderId,
      service: "xero",
      action: "record_payment",
      requestPayload: payload as Record<string, unknown>,
    },
    async () => {
      const result = await xeroRequest("/Payments", "PUT", payload);

      const paymentId = result.Payments?.[0]?.PaymentID;
      if (!paymentId) {
        throw new Error("Xero did not return a Payment ID");
      }

      console.log(`[Xero] Recorded payment: ${paymentId}`);
      return paymentId;
    }
  );
}

/**
 * Full Xero sync: create contact + invoice, and record the payment when the
 * money has already been taken.
 */
export async function syncToXero(
  orderId: string,
  order: ParsedOrder,
  paymentConfirmed: boolean
): Promise<{ contactId: string; invoiceId: string }> {
  const contactId = await createOrFindContact(orderId, order);
  const invoiceId = await createInvoice(orderId, order, contactId);

  if (paymentConfirmed && order.payment.method === "Credit Card") {
    await recordPayment(
      orderId,
      invoiceId,
      order.pricing.total,
      `eWAY ${order.payment.transactionId ?? order.uniqueId}`
    );
  }

  return { contactId, invoiceId };
}

/**
 * Settle a deferred order: move the draft invoice to AUTHORISED and record
 * the payment against it. Called when a bank transfer or cheque clears.
 */
export async function settleDeferredInvoice(
  orderId: string,
  xeroInvoiceId: string,
  amount: number,
  reference: string
): Promise<void> {
  await authoriseInvoice(orderId, xeroInvoiceId);
  await recordPayment(orderId, xeroInvoiceId, amount, reference);
}

/**
 * List revenue accounts from the Xero chart of accounts.
 * Used to confirm that XERO_REVENUE_ACCOUNT_CODE and
 * XERO_BANK_ACCOUNT_CODE point at real accounts before going live.
 */
export async function listAccounts(): Promise<
  Array<{ code: string; name: string; type: string; class: string }>
> {
  const result = await xeroRequest("/Accounts");
  return (result.Accounts ?? []).map((a: any) => ({
    code: a.Code,
    name: a.Name,
    type: a.Type,
    class: a.Class,
  }));
}
