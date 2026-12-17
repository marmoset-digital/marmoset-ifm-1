import { describe, it, expect } from "vitest";
import { mapGravityFormsToOrder } from "@/lib/mappers/gravity-forms";
import {
  buildSm8CompanyPayload,
  buildSm8JobPayload,
  buildSm8MaterialsList,
} from "@/lib/mappers/servicem8";
import {
  creditCardOrder,
  bankTransferOrderWithCoupon,
  fullServiceOrder,
} from "./fixtures/gravity-forms";

function parse(payload: ReturnType<typeof creditCardOrder>) {
  return mapGravityFormsToOrder(payload, "4210");
}

describe("ServiceM8 company payload", () => {
  const company = buildSm8CompanyPayload(parse(creditCardOrder()));

  it("uses the billing name and contact details", () => {
    expect(company.name).toBe("Nguyen Building Pty Ltd");
    expect(company.email).toBe("jane.nguyen@example.com.au");
    expect(company.phone).toBe("0412 345 678");
  });

  it("builds a single-line billing address without empty segments", () => {
    expect(company.address).toBe(
      "8 George Street, Parramatta, NSW, 2150, Australia"
    );
    expect(company.address).not.toContain(", ,");
  });
});

describe("ServiceM8 job payload", () => {
  const job = buildSm8JobPayload(parse(creditCardOrder()), "company-uuid-1");

  it("links the job to the company", () => {
    expect(job.company_uuid).toBe("company-uuid-1");
  });

  it("uses the job location, not the billing address", () => {
    expect(job.job_address).toBe("42 Wattle Street, Liverpool, NSW, 2170");
  });

  it("maps urgency to a job status", () => {
    expect(job.status).toBe("Quote Approved");

    const later = buildSm8JobPayload(
      parse({ ...creditCardOrder(), "9": "Within 1 Month" }),
      "company-uuid-1"
    );
    expect(later.status).toBe("Pending");
  });
});

describe("ServiceM8 job description", () => {
  const description = buildSm8JobPayload(
    parse(fullServiceOrder()),
    "company-uuid-1"
  ).job_description;

  it("leads with the order code and service type", () => {
    expect(description).toContain("ORDER: SW103");
    expect(description).toContain(
      "SERVICE TYPE: OSD + Stormwater Easement Pipes (full service)"
    );
  });

  it("includes the hydraulic engineer the crew needs to call", () => {
    expect(description).toContain("Sandra Whitfield");
    expect(description).toContain("02 9555 1234");
  });

  it("lists both tanks and both pipe runs with dimensions", () => {
    expect(description).toContain("Tank 1: A: 1-6m × B: 3-5m × A: 0-1.5m");
    expect(description).toContain("Tank 2: B: 6-12m × C: 5-8m × B: 1.5-2.5m");
    expect(description).toContain("Pipe 1: 225 mm (PVC) — 20m");
    expect(description).toContain("Pipe 2: 375 mm (RCP Class 4) — 15m");
  });

  it("shows the driveway finish as a readable label, not a code", () => {
    expect(description).toContain("Driveway Finish: Yes (2 of them)");
    expect(description).not.toMatch(/Driveway Finish: [12]$/m);
  });

  it("names the area loading region by suburb", () => {
    expect(description).toContain("Area Loading (Central Coast)");
    expect(description).not.toContain("AL3");
  });

  it("carries the site access notes through to the crew", () => {
    expect(description).toContain("--- SITE ACCESS ---");
    expect(description).toContain("Narrow side access");
  });

  it("shows the pricing summary and payment method", () => {
    expect(description).toContain("TOTAL: $138495.50");
    expect(description).toContain("Payment Method: Credit Card");
  });

  it("shows the coupon discount as a negative amount", () => {
    const discounted = buildSm8JobPayload(
      parse(bankTransferOrderWithCoupon()),
      "company-uuid-1"
    ).job_description;

    expect(discounted).toContain("Discount (SAVE2000): -$2000.00");
  });
});

describe("ServiceM8 materials list", () => {
  it("lists everything the crew has to bring", () => {
    const materials = buildSm8MaterialsList(parse(fullServiceOrder()));
    const joined = materials.join(" | ");

    expect(joined).toContain("OSD Tank 1");
    expect(joined).toContain("OSD Tank 2");
    expect(joined).toContain("Pipe Run 1: 225 mm (PVC) × 20m");
    expect(joined).toContain("Driveway Finish (Yes (2 of them))");
    expect(joined).toContain("Grates (Yes - Load Rating Class D)");
    expect(joined).toContain("Mesh & Orifice Plates");
    expect(joined).toContain("Pipe to Street (12 - 24m)");
    expect(joined).toContain("Kerb Inlet Pit 1 (Depth: 1.5-2.24m)");
    expect(joined).toContain("Head Wall");
  });

  it("omits add-ons that were not ordered", () => {
    const materials = buildSm8MaterialsList(parse(creditCardOrder()));
    const joined = materials.join(" | ");

    expect(joined).toContain("OSD Tank 1");
    expect(joined).not.toContain("Head Wall");
    expect(joined).not.toContain("Grates");
    expect(joined).not.toContain("Driveway Finish");
  });
});
