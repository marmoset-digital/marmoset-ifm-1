import { describe, it, expect } from "vitest";
import { mapGravityFormsToOrder } from "@/lib/mappers/gravity-forms";
import {
  creditCardOrder,
  bankTransferOrderWithCoupon,
  fullServiceOrder,
} from "./fixtures/gravity-forms";

describe("Gravity Forms mapper — customer and job details", () => {
  const order = mapGravityFormsToOrder(creditCardOrder(), "4210");

  it("reads the unique order code", () => {
    expect(order.uniqueId).toBe("SW100");
  });

  it("splits the name field into first and last name", () => {
    expect(order.customer.firstName).toBe("Jane");
    expect(order.customer.lastName).toBe("Nguyen");
  });

  it("reads contact details", () => {
    expect(order.customer.email).toBe("jane.nguyen@example.com.au");
    expect(order.customer.phone).toBe("0412 345 678");
    expect(order.customer.role).toBe("Builder");
  });

  it("reads the job location, defaulting state and country", () => {
    expect(order.jobLocation.street).toBe("42 Wattle Street");
    expect(order.jobLocation.city).toBe("Liverpool");
    expect(order.jobLocation.postcode).toBe("2170");
    expect(order.jobLocation.state).toBe("NSW");
    expect(order.jobLocation.country).toBe("Australia");
  });

  it("reads billing details separately from the job location", () => {
    expect(order.billing.name).toBe("Nguyen Building Pty Ltd");
    expect(order.billing.city).toBe("Parramatta");
  });

  it("captures the hydraulic engineer", () => {
    expect(order.jobDetails.hydraulicEngineerName).toBe("Sandra Whitfield");
    expect(order.jobDetails.hydraulicEngineerPhone).toBe("02 9555 1234");
  });

  it("falls back to field 15 when field 14 is empty for the referral name", () => {
    expect(order.jobDetails.referralSource).toBe("From Builder");
    expect(order.jobDetails.referralName).toBe("Dominic Aoun");
  });

  it("records all three consent checkboxes as accepted", () => {
    expect(order.jobDetails.termsAccepted).toBe(true);
    expect(order.jobDetails.rockOrSandAccepted).toBe(true);
    expect(order.jobDetails.exclusionsAccepted).toBe(true);
  });
});

describe("Gravity Forms mapper — choice values that are codes, not labels", () => {
  it("resolves the area loading code to a readable suburb name", () => {
    const order = mapGravityFormsToOrder(creditCardOrder(), "4210");
    // Field 67 sends "AL7", never "Fairfield - Liverpool"
    expect(order.jobDetails.generalLocationCode).toBe("AL7");
    expect(order.jobDetails.generalLocation).toBe("Fairfield - Liverpool");
  });

  it("resolves every area loading code in the form", () => {
    const expected: Record<string, string> = {
      AL1: "Blacktown",
      AL2: "Canterbury - Bankstown",
      AL3: "Central Coast",
      AL4: "Central Northern Sydney",
      AL5: "Central Western Sydney",
      AL6: "Eastern Suburbs",
      AL7: "Fairfield - Liverpool",
      AL8: "Inner Western Sydney",
      AL9: "Northern Beaches",
      AL10: "Outer Western Sydney",
      AL11: "St George - Sutherland",
    };

    for (const [code, name] of Object.entries(expected)) {
      const order = mapGravityFormsToOrder(
        { ...creditCardOrder(), "67": code },
        "4210"
      );
      expect(order.jobDetails.generalLocation).toBe(name);
    }
  });

  it("keeps an unknown location code rather than losing it", () => {
    const order = mapGravityFormsToOrder(
      { ...creditCardOrder(), "67": "AL99" },
      "4210"
    );
    expect(order.jobDetails.generalLocation).toBe("AL99");
  });

  it("resolves the driveway finish code to a readable label", () => {
    // Field 28 sends "2", never "Yes (2 of them)"
    const order = mapGravityFormsToOrder(fullServiceOrder(), "4213");
    expect(order.addOns.drivewayFinish.required).toBe("Yes (2 of them)");
    expect(order.addOns.drivewayFinish.price).toBe(4000);
  });

  it("treats an absent driveway finish as No", () => {
    const order = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(order.addOns.drivewayFinish.required).toBe("No");
  });
});

describe("Gravity Forms mapper — pricing", () => {
  it("strips currency formatting from prices", () => {
    const order = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(order.pricing.subtotal).toBe(30600);
    expect(order.pricing.total).toBe(37026);
  });

  it("reads area loading and GST from their product sub-fields", () => {
    const order = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(order.pricing.areaLoading).toBe(3060);
    expect(order.pricing.gst).toBe(3366);
    expect(order.pricing.subtotalWithLoading).toBe(33660);
  });

  it("ignores a stale field 70 and derives subtotal plus area loading itself", () => {
    const order = mapGravityFormsToOrder(
      { ...creditCardOrder(), "70": "1.00" },
      "4210"
    );
    expect(order.pricing.subtotalWithLoading).toBe(33660);
    expect(order.pricing.discount).toBe(0);
  });

  it("reports no discount when no coupon was used", () => {
    const order = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(order.pricing.discount).toBe(0);
    expect(order.pricing.couponCode).toBe("");
  });

  it("derives the coupon discount from the gap in the total", () => {
    const order = mapGravityFormsToOrder(bankTransferOrderWithCoupon(), "4211");
    expect(order.pricing.couponCode).toBe("SAVE2000");
    // (33,660 + 3,366) - 35,026 = 2,000
    expect(order.pricing.discount).toBe(2000);
  });
});

describe("Gravity Forms mapper — payment metadata", () => {
  it("reads the eWAY transaction ID from the entry, not from a form field", () => {
    const order = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(order.payment.method).toBe("Credit Card");
    expect(order.payment.transactionId).toBe("83920117");
    expect(order.payment.gfPaymentStatus).toBe("Paid");
    expect(order.payment.gfPaymentAmount).toBe(37026);
  });

  it("returns null rather than an empty string when there is no transaction", () => {
    const order = mapGravityFormsToOrder(bankTransferOrderWithCoupon(), "4211");
    expect(order.payment.method).toBe("Bank Transfer");
    expect(order.payment.transactionId).toBeNull();
  });
});

describe("Gravity Forms mapper — repeating sections", () => {
  const order = mapGravityFormsToOrder(fullServiceOrder(), "4213");

  it("parses both OSD tanks when a second one is requested", () => {
    expect(order.osdTanks).toHaveLength(2);
    expect(order.osdTanks[0]).toMatchObject({ tankNumber: 1, price: 30000 });
    expect(order.osdTanks[1]).toMatchObject({
      tankNumber: 2,
      length: "B: 6-12m",
      price: 22000,
    });
  });

  it("ignores the second tank when the answer is No", () => {
    const single = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(single.osdTanks).toHaveLength(1);
  });

  it("parses each pipe run and multiplies rate by length", () => {
    expect(order.piping).toHaveLength(2);
    expect(order.piping[0]).toMatchObject({
      pipeNumber: 1,
      width: "225 mm (PVC)",
      lengthMetres: 20,
      pricePerMetre: 450,
      totalPrice: 9000,
    });
    expect(order.piping[1].totalPrice).toBe(9300);
  });

  it("only parses as many pipe runs as field 107 declares", () => {
    const oneRun = mapGravityFormsToOrder(
      { ...fullServiceOrder(), "107": "1" },
      "4213"
    );
    expect(oneRun.piping).toHaveLength(1);
  });

  it("parses kerb inlet pits with their installation depth", () => {
    expect(order.addOns.kerbInletPits).toHaveLength(1);
    expect(order.addOns.kerbInletPits[0]).toMatchObject({
      pitNumber: 1,
      installationDepth: "1.5-2.24m",
      price: 6000,
    });
  });

  it("reads 'None (0)' kerb inlet pits as zero, not NaN", () => {
    const none = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(none.addOns.kerbInletPits).toEqual([]);
  });

  it("picks the Class D price field when Class D grates are chosen", () => {
    expect(order.addOns.grates.required).toBe("Yes - Load Rating Class D");
    expect(order.addOns.grates.price).toBe(1250);
  });

  it("parses the remaining add-ons", () => {
    expect(order.addOns.meshAndOrificePlates.price).toBe(1800);
    expect(order.addOns.pipeToStreet).toMatchObject({
      required: true,
      length: "12 - 24m",
      price: 5500,
    });
    expect(order.addOns.headWall?.price).toBe(8000);
  });

  it("returns null for the head wall when it is not required", () => {
    const noHeadWall = mapGravityFormsToOrder(creditCardOrder(), "4210");
    expect(noHeadWall.addOns.headWall).toBeNull();
  });
});
