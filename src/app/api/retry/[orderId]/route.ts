// ===========================================
// API: RETRY A FAILED SYNC
// ===========================================
// POST /api/retry/[orderId]?service=servicem8|xero
//
// Re-runs a failed ServiceM8 or Xero sync for one order.

import { NextRequest, NextResponse } from "next/server";
import { supabase } from "@/lib/supabase";
import { isAdminRequest } from "@/lib/auth";
import { syncToServiceM8 } from "@/lib/services/servicem8";
import { syncToXero } from "@/lib/services/xero";
import type { ParsedOrder } from "@/types";

export const dynamic = "force-dynamic";

/**
 * Replace the sync record for a table, so a retry works whether or not a row
 * already exists. The previous version used update(), which quietly affected
 * zero rows when the first attempt never wrote one.
 */
async function replaceSyncRecord(
  table: "jobs" | "invoices",
  orderId: string,
  row: Record<string, unknown>
) {
  await supabase.from(table).delete().eq("order_id", orderId);
  const { error } = await supabase.from(table).insert({
    order_id: orderId,
    status: "success",
    synced_at: new Date().toISOString(),
    error_message: null,
    ...row,
  });

  if (error) {
    throw new Error(`Failed to record ${table} retry result: ${error.message}`);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { orderId: string } }
) {
  try {
    if (!isAdminRequest(request)) {
      return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
    }

    const { orderId } = params;
    const url = new URL(request.url);
    const service = url.searchParams.get("service");

    if (!service || !["servicem8", "xero"].includes(service)) {
      return NextResponse.json(
        { error: "Specify ?service=servicem8 or ?service=xero" },
        { status: 400 }
      );
    }

    const { data: order, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .single();

    if (error || !order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const parsedOrder = order.parsed_data as ParsedOrder;

    if (service === "servicem8") {
      // A job must never exist before the money does.
      if (
        order.status === "payment_pending" ||
        order.status === "payment_failed"
      ) {
        return NextResponse.json(
          {
            error:
              "Cannot create a ServiceM8 job — payment is not confirmed. " +
              "Confirm the payment via POST /api/webhooks/eway first.",
          },
          { status: 422 }
        );
      }

      const result = await syncToServiceM8(orderId, parsedOrder);

      await replaceSyncRecord("jobs", orderId, {
        sm8_job_id: result.jobUuid,
        sm8_client_id: result.companyUuid,
      });

      return NextResponse.json({
        success: true,
        service: "servicem8",
        jobUuid: result.jobUuid,
        companyUuid: result.companyUuid,
      });
    }

    // Xero. Record the payment only if the money is already in.
    const paymentConfirmed =
      order.payment_method === "Credit Card" &&
      ["payment_completed", "syncing_servicem8", "syncing_xero", "completed", "partial_failure"].includes(
        order.status
      );

    const result = await syncToXero(orderId, parsedOrder, paymentConfirmed);

    await replaceSyncRecord("invoices", orderId, {
      xero_invoice_id: result.invoiceId,
      xero_contact_id: result.contactId,
      amount: order.total_amount,
    });

    return NextResponse.json({
      success: true,
      service: "xero",
      invoiceId: result.invoiceId,
      contactId: result.contactId,
    });
  } catch (err) {
    console.error("[Retry] Error:", err);
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "Retry failed",
      },
      { status: 500 }
    );
  }
}
