// ===========================================
// ORDER ORCHESTRATOR
// ===========================================
// The heart of the Marmoset Integration Engine.
// Coordinates the full order flow:
//   1. Parse and validate the submission
//   2. Save to database (replays are recognised, not duplicated)
//   3. Verify the eWAY payment, or defer it for bank transfer / cheque
//   4. Sync to ServiceM8 (only once payment is confirmed)
//   5. Sync to Xero
//
// Each sync step is independent with its own error handling, so one failure
// does not block the other.

import { supabase } from "@/lib/supabase";
import { mapGravityFormsToOrder } from "@/lib/mappers/gravity-forms";
import { validateOrder, isDeferredPayment } from "@/lib/validators/order";
import { verifyPayment } from "@/lib/services/eway";
import { syncToServiceM8 } from "@/lib/services/servicem8";
import { syncToXero, settleDeferredInvoice } from "@/lib/services/xero";
import type { GravityFormsPayload, OrderStatus, ParsedOrder } from "@/types";

export interface OrchestrationResult {
  success: boolean;
  orderId: string | null;
  status: OrderStatus;
  duplicate: boolean;
  errors: string[];
  warnings: string[];
  details: {
    payment?: { success: boolean; transactionId?: string | null };
    servicem8?: { companyUuid?: string; jobUuid?: string };
    xero?: { contactId?: string; invoiceId?: string };
  };
}

/**
 * Update the order status in the database.
 */
async function updateOrderStatus(orderId: string, status: OrderStatus) {
  const { error } = await supabase
    .from("orders")
    .update({ status })
    .eq("id", orderId);

  if (error) {
    console.error(
      `[Orchestrator] Failed to update order ${orderId} to ${status}:`,
      error
    );
  }
}

/**
 * Record a ServiceM8 sync outcome, replacing any previous row for this order.
 * The previous version used update(), which silently affected zero rows when
 * no row existed yet.
 */
async function recordJobResult(
  orderId: string,
  fields: {
    sm8_job_id?: string | null;
    sm8_client_id?: string | null;
    status: string;
    error_message?: string | null;
  }
) {
  await supabase.from("jobs").delete().eq("order_id", orderId);
  await supabase.from("jobs").insert({
    order_id: orderId,
    sm8_job_id: fields.sm8_job_id ?? null,
    sm8_client_id: fields.sm8_client_id ?? null,
    status: fields.status,
    error_message: fields.error_message ?? null,
    synced_at: fields.status === "success" ? new Date().toISOString() : null,
  });
}

/**
 * Record a Xero sync outcome, replacing any previous row for this order.
 */
async function recordInvoiceResult(
  orderId: string,
  amount: number,
  fields: {
    xero_invoice_id?: string | null;
    xero_contact_id?: string | null;
    status: string;
    error_message?: string | null;
  }
) {
  await supabase.from("invoices").delete().eq("order_id", orderId);
  await supabase.from("invoices").insert({
    order_id: orderId,
    xero_invoice_id: fields.xero_invoice_id ?? null,
    xero_contact_id: fields.xero_contact_id ?? null,
    amount,
    status: fields.status,
    error_message: fields.error_message ?? null,
    synced_at: fields.status === "success" ? new Date().toISOString() : null,
  });
}

/**
 * Look for an order that was already processed under this unique code.
 * Gravity Forms retries webhooks, and unique_code carries a UNIQUE
 * constraint, so without this a replay would fail the whole order.
 */
async function findExistingOrder(
  uniqueCode: string
): Promise<{ id: string; status: OrderStatus } | null> {
  if (!uniqueCode) return null;

  const { data, error } = await supabase
    .from("orders")
    .select("id, status")
    .eq("unique_code", uniqueCode)
    .maybeSingle();

  if (error) {
    console.error("[Orchestrator] Duplicate check failed:", error.message);
    return null;
  }
  if (!data) return null;

  return { id: data.id, status: data.status as OrderStatus };
}

/**
 * Main orchestration function — processes a complete order.
 */
export async function processOrder(
  payload: GravityFormsPayload,
  entryId: string
): Promise<OrchestrationResult> {
  const result: OrchestrationResult = {
    success: false,
    orderId: null,
    status: "received",
    duplicate: false,
    errors: [],
    warnings: [],
    details: {},
  };

  // -----------------------------------------------
  // STEP 1: Parse and validate
  // -----------------------------------------------
  let order: ParsedOrder;
  try {
    order = mapGravityFormsToOrder(payload, entryId);
  } catch (err) {
    result.errors.push(
      `Failed to parse form data: ${err instanceof Error ? err.message : String(err)}`
    );
    result.status = "failed";
    return result;
  }

  const validation = validateOrder(order);
  result.warnings = validation.warnings;

  if (!validation.valid) {
    result.errors = validation.errors;
    result.status = "failed";
    return result;
  }

  // -----------------------------------------------
  // STEP 2: Save to database (idempotent)
  // -----------------------------------------------
  const existing = await findExistingOrder(order.uniqueId);
  if (existing) {
    console.log(
      `[Orchestrator] Order ${order.uniqueId} already exists (${existing.status}) — treating as a replay`
    );
    result.orderId = existing.id;
    result.status = existing.status;
    result.duplicate = true;
    result.success = true;
    result.warnings.push(
      `Order ${order.uniqueId} was already received and is currently ${existing.status}. ` +
        `No changes were made. Use /api/retry to re-run a failed sync.`
    );
    return result;
  }

  let orderId: string;
  try {
    const { data, error } = await supabase
      .from("orders")
      .insert({
        gravity_form_entry_id: entryId,
        unique_code: order.uniqueId,
        raw_payload: payload,
        parsed_data: order,
        status: "received",
        total_amount: order.pricing.total,
        payment_method: order.payment.method,
      })
      .select("id")
      .single();

    if (error || !data) {
      throw new Error(error?.message ?? "Failed to insert order");
    }

    orderId = data.id;
    result.orderId = orderId;

    console.log(`[Orchestrator] Order saved: ${orderId} (${order.uniqueId})`);
  } catch (err) {
    result.errors.push(
      `Database error: ${err instanceof Error ? err.message : String(err)}`
    );
    result.status = "failed";
    return result;
  }

  // -----------------------------------------------
  // STEP 3: Payment
  // -----------------------------------------------
  let paymentConfirmed = false;

  if (isDeferredPayment(order.payment.method)) {
    // Bank transfer or cheque — funds arrive later. Raise the draft invoice
    // now so the customer has something to pay against, but hold the
    // ServiceM8 job until the money lands.
    await supabase.from("payments").insert({
      order_id: orderId,
      amount: order.pricing.total,
      status: "pending",
      method: order.payment.method,
    });

    await updateOrderStatus(orderId, "payment_pending");
    result.details.payment = { success: false };

    console.log(
      `[Orchestrator] ${order.payment.method} order — awaiting funds (${order.uniqueId})`
    );

    try {
      await updateOrderStatus(orderId, "syncing_xero");
      const xeroResult = await syncToXero(orderId, order, false);

      await recordInvoiceResult(orderId, order.pricing.total, {
        xero_invoice_id: xeroResult.invoiceId,
        xero_contact_id: xeroResult.contactId,
        status: "success",
      });

      result.details.xero = xeroResult;
      console.log(`[Orchestrator] Xero draft invoice created (${order.uniqueId})`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      result.warnings.push(`Xero sync failed (retryable): ${errorMsg}`);
      await recordInvoiceResult(orderId, order.pricing.total, {
        status: "failed",
        error_message: errorMsg,
      });
    }

    await updateOrderStatus(orderId, "payment_pending");
    result.status = "payment_pending";
    result.success = true; // Received successfully, just awaiting payment
    return result;
  }

  // Credit card — the Gravity Forms eWAY feed has already taken the money.
  // Verify it before anything else happens.
  try {
    await updateOrderStatus(orderId, "payment_processing");

    const paymentResult = await verifyPayment(orderId, order);

    await supabase.from("payments").insert({
      order_id: orderId,
      eway_txn_id: paymentResult.transactionId,
      amount: order.pricing.total,
      status: paymentResult.success ? "success" : "failed",
      method: "Credit Card",
      error_message: paymentResult.errorMessage,
    });

    if (!paymentResult.success) {
      result.details.payment = { success: false };
      result.errors.push(`Payment not verified: ${paymentResult.errorMessage}`);
      await updateOrderStatus(orderId, "payment_failed");
      result.status = "payment_failed";
      // Stop here — no job, no invoice, until the payment is sorted out.
      return result;
    }

    paymentConfirmed = true;
    result.details.payment = {
      success: true,
      transactionId: paymentResult.transactionId,
    };
    await updateOrderStatus(orderId, "payment_completed");
    console.log(
      `[Orchestrator] Payment verified: ${paymentResult.transactionId}`
    );
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    result.errors.push(`Payment verification error: ${errorMsg}`);

    await supabase.from("payments").insert({
      order_id: orderId,
      eway_txn_id: order.payment.transactionId,
      amount: order.pricing.total,
      status: "failed",
      method: "Credit Card",
      error_message: errorMsg,
    });

    await updateOrderStatus(orderId, "payment_failed");
    result.status = "payment_failed";
    return result;
  }

  // -----------------------------------------------
  // STEP 4: Sync to ServiceM8
  // -----------------------------------------------
  try {
    await updateOrderStatus(orderId, "syncing_servicem8");
    const sm8Result = await syncToServiceM8(orderId, order);

    await recordJobResult(orderId, {
      sm8_job_id: sm8Result.jobUuid,
      sm8_client_id: sm8Result.companyUuid,
      status: "success",
    });

    result.details.servicem8 = sm8Result;
    console.log(`[Orchestrator] ServiceM8 job created: ${sm8Result.jobUuid}`);
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    result.warnings.push(`ServiceM8 sync failed (retryable): ${errorMsg}`);
    await recordJobResult(orderId, { status: "failed", error_message: errorMsg });
  }

  // -----------------------------------------------
  // STEP 5: Sync to Xero
  // -----------------------------------------------
  try {
    await updateOrderStatus(orderId, "syncing_xero");
    const xeroResult = await syncToXero(orderId, order, paymentConfirmed);

    await recordInvoiceResult(orderId, order.pricing.total, {
      xero_invoice_id: xeroResult.invoiceId,
      xero_contact_id: xeroResult.contactId,
      status: "success",
    });

    result.details.xero = xeroResult;
    console.log(`[Orchestrator] Xero invoice created: ${xeroResult.invoiceId}`);
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    result.warnings.push(`Xero sync failed (retryable): ${errorMsg}`);
    await recordInvoiceResult(orderId, order.pricing.total, {
      status: "failed",
      error_message: errorMsg,
    });
  }

  // -----------------------------------------------
  // FINAL: Determine overall status
  // -----------------------------------------------
  const hasServicem8 = !!result.details.servicem8?.jobUuid;
  const hasXero = !!result.details.xero?.invoiceId;

  if (hasServicem8 && hasXero) {
    result.status = "completed";
    result.success = true;
  } else if (hasServicem8 || hasXero) {
    result.status = "partial_failure";
    result.success = true; // Partially succeeded
  } else {
    result.status = "failed";
    result.success = false;
  }

  await updateOrderStatus(orderId, result.status);
  console.log(
    `[Orchestrator] Order ${order.uniqueId} — final status: ${result.status}`
  );

  return result;
}

/**
 * Confirm a deferred payment (bank transfer or cheque).
 *
 * This is the second half of the deferred flow:
 *   - mark the payment as received
 *   - create the ServiceM8 job that was held back
 *   - move the Xero invoice from DRAFT to AUTHORISED and record the payment
 */
export async function confirmDeferredPayment(
  orderId: string,
  reference?: string
): Promise<{ success: boolean; error?: string; warnings: string[] }> {
  const warnings: string[] = [];

  try {
    const { data: order, error: fetchError } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .single();

    if (fetchError || !order) {
      throw new Error(`Order not found: ${orderId}`);
    }

    if (order.status !== "payment_pending") {
      throw new Error(
        `Order is not awaiting payment (current status: ${order.status})`
      );
    }

    const parsedOrder = order.parsed_data as ParsedOrder;

    await supabase
      .from("payments")
      .update({ status: "success" })
      .eq("order_id", orderId);

    await updateOrderStatus(orderId, "payment_completed");

    // --- ServiceM8 job (deferred until now) ---
    let jobCreated = false;
    try {
      await updateOrderStatus(orderId, "syncing_servicem8");
      const sm8Result = await syncToServiceM8(orderId, parsedOrder);

      await recordJobResult(orderId, {
        sm8_job_id: sm8Result.jobUuid,
        sm8_client_id: sm8Result.companyUuid,
        status: "success",
      });

      jobCreated = true;
      console.log(`[Orchestrator] ServiceM8 job created: ${sm8Result.jobUuid}`);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      warnings.push(`ServiceM8 sync failed (retryable): ${errorMsg}`);
      await recordJobResult(orderId, {
        status: "failed",
        error_message: errorMsg,
      });
    }

    // --- Xero: DRAFT to AUTHORISED, then record the payment ---
    let invoiceSettled = false;
    const { data: invoice } = await supabase
      .from("invoices")
      .select("xero_invoice_id")
      .eq("order_id", orderId)
      .maybeSingle();

    if (invoice?.xero_invoice_id) {
      try {
        await updateOrderStatus(orderId, "syncing_xero");
        await settleDeferredInvoice(
          orderId,
          invoice.xero_invoice_id,
          Number(order.total_amount),
          reference || `${parsedOrder.payment.method} — ${order.unique_code}`
        );
        invoiceSettled = true;
        console.log(
          `[Orchestrator] Xero invoice ${invoice.xero_invoice_id} authorised and paid`
        );
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        warnings.push(`Xero settlement failed (retryable): ${errorMsg}`);
      }
    } else {
      warnings.push(
        "No Xero invoice on record for this order — run /api/retry?service=xero first"
      );
    }

    const finalStatus: OrderStatus =
      jobCreated && invoiceSettled ? "completed" : "partial_failure";

    await updateOrderStatus(orderId, finalStatus);
    console.log(
      `[Orchestrator] Deferred payment confirmed for ${order.unique_code} — ${finalStatus}`
    );

    return { success: true, warnings };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("[Orchestrator] Payment confirmation failed:", errorMsg);
    return { success: false, error: errorMsg, warnings };
  }
}

/**
 * Backwards-compatible alias.
 * @deprecated Use confirmDeferredPayment — it covers cheque as well.
 */
export const confirmBankTransferPayment = confirmDeferredPayment;
