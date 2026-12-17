// ===========================================
// TEST FIXTURES — Gravity Forms entry payloads
// ===========================================
// Field IDs and choice values are taken from the real form export,
// gravityforms-export-2026-02-22.json (Stormwater Services Order Form V1).
//
// Note the values, not the labels: field 28 stores "1"/"2", field 67 stores
// "AL1".."AL11". Getting this wrong is what these fixtures guard against.

import type { GravityFormsPayload } from "@/types";

/**
 * Baseline customer, job and consent fields, shared by every fixture.
 */
export function baseEntry(): GravityFormsPayload {
  return {
    id: "4210",
    form_id: "1",

    // Page 1 — customer and job details
    "1": "SW100",
    "4.3": "Jane",
    "4.6": "Nguyen",
    "5": "jane.nguyen@example.com.au",
    "6": "0412 345 678",
    "7": "Builder",
    "8.1": "42 Wattle Street",
    "8.2": "",
    "8.3": "Liverpool",
    "8.4": "NSW",
    "8.5": "2170",
    "8.6": "Australia",
    "9": "Within 1 Week",
    "10": "Narrow side access, no truck access after 3pm.",
    "11": "Nguyen Building Pty Ltd",
    "12.1": "8 George Street",
    "12.2": "",
    "12.3": "Parramatta",
    "12.4": "NSW",
    "12.5": "2150",
    "12.6": "Australia",
    "13": "From Builder",
    "15": "Dominic Aoun",
    "86": "Sandra Whitfield",
    "87": "02 9555 1234",
    "17": "OSD Tank (which includes the pipe to street option)",

    // Page 5 — consents and signature
    "81": "I Accept",
    "80": "I Accept All Exclusions Listed Below",
    "79.1": "I agree to the Terms of Service",
    "106": "Jane Nguyen",
  };
}

/**
 * Credit card order, no coupon.
 *
 * OSD Tank 1        $30,000.00
 * Step irons x2        $600.00
 * ---------------------------
 * Subtotal          $30,600.00
 * Area loading       $3,060.00   (AL7 — Fairfield - Liverpool)
 * Subtotal + loading $33,660.00
 * GST                $3,366.00
 * TOTAL             $37,026.00
 */
export function creditCardOrder(): GravityFormsPayload {
  return {
    ...baseEntry(),

    // OSD tank 1
    "21": "A: 1-6m",
    "22": "B: 3-5m",
    "23": "A: 0-1.5m",
    "24.1": "OSD Tank 1 Price",
    "24.2": "30000.00",
    "24.3": "1",
    "88": "No",

    // Add-ons
    "28": "No",
    "94": "No",
    "32.1": "Steps (irons)",
    "32.2": "300.00",
    "32.3": "2",
    "95": "No",
    "25": "No",

    // Extras
    "96": "None (0)",
    "49": "No",

    // Pricing
    "65": "$30,600.00",
    "67": "AL7",
    "73.1": "Location Area Loading",
    "73.2": "3060.00",
    "74.1": "GST Payable",
    "74.2": "3366.00",
    "77": "",
    "72": "$37,026.00",

    // Payment — written by the Gravity Forms eWAY add-on onto the entry
    "84": "Credit Card",
    transaction_id: "83920117",
    payment_status: "Paid",
    payment_amount: "37026.00",
    payment_method: "Credit Card",
  };
}

/**
 * Bank transfer order over the $20,000 threshold, with a $2,000 coupon.
 * Total drops from $37,026.00 to $35,026.00.
 */
export function bankTransferOrderWithCoupon(): GravityFormsPayload {
  return {
    ...creditCardOrder(),
    "1": "SW101",
    "77": "SAVE2000",
    "72": "$35,026.00",
    "84": "Bank Transfer",
    transaction_id: "",
    payment_status: "",
    payment_amount: "",
    payment_method: "",
  };
}

/**
 * Bank transfer under the threshold — must be rejected by the validator.
 * Total $8,140.00.
 */
export function underThresholdBankTransfer(): GravityFormsPayload {
  return {
    ...creditCardOrder(),
    "1": "SW102",
    "24.2": "7000.00",
    "32.3": "0",
    "32.1": "",
    "32.2": "0",
    "65": "$7,000.00",
    "73.2": "400.00",
    "74.2": "740.00",
    "72": "$8,140.00",
    "84": "Bank Transfer",
    transaction_id: "",
    payment_status: "",
  };
}

/**
 * Stormwater easement order with two pipe runs, a driveway finish, grates,
 * a kerb inlet pit and a second OSD tank. Exercises the repeating sections.
 *
 * OSD Tank 1              $30,000.00
 * OSD Tank 2              $22,000.00
 * Pipe run 1  20m @ $450   $9,000.00
 * Pipe run 2  15m @ $620   $9,300.00
 * Driveway finish (2)      $4,000.00
 * Grates Class D           $1,250.00
 * Mesh & orifice plates    $1,800.00
 * Pipe to street           $5,500.00
 * Kerb inlet pit 1         $6,000.00
 * Head wall                $8,000.00
 * ------------------------------------
 * Subtotal                $96,850.00
 * Area loading (AL3)      $29,055.00
 * Subtotal + loading     $125,905.00
 * GST                     $12,590.50
 * TOTAL                  $138,495.50
 */
export function fullServiceOrder(): GravityFormsPayload {
  return {
    ...baseEntry(),
    "1": "SW103",
    "17": "OSD + Stormwater Easement Pipes (full service)",

    // OSD tanks
    "21": "A: 1-6m",
    "22": "B: 3-5m",
    "23": "A: 0-1.5m",
    "24.1": "OSD Tank 1 Price",
    "24.2": "30000.00",
    "88": "Yes",
    "90": "B: 6-12m",
    "91": "C: 5-8m",
    "92": "B: 1.5-2.5m",
    "93.1": "OSD Tank 2 Price",
    "93.2": "22000.00",

    // Add-ons
    "28": "2",
    "41.1": "Driveway Finish Price",
    "41.2": "4000.00",
    "94": "Yes - Load Rating Class D",
    "29.1": "Grates - Load Rating Class D",
    "29.2": "1250.00",
    "32.1": "",
    "32.2": "0",
    "32.3": "0",
    "95": "Yes - Two (2) in Total",
    "30.1": "Mesh & Orifice Plate(s)",
    "30.2": "1800.00",
    "25": "Yes",
    "26": "12 - 24m",
    "39.1": "Pipe to Street Price",
    "39.2": "5500.00",

    // Piping — two runs
    "107": "2",
    "108": "225 mm (PVC)",
    "109.1": "(1st Piping Length) Length of Piping - In Linear Metres",
    "109.2": "450.00",
    "109.3": "20",
    "110": "375 mm (RCP Class 4)",
    "111.1": "(2nd Piping Length) Length of Piping - In Linear Metres",
    "111.2": "620.00",
    "111.3": "15",

    // Extras
    "96": "1",
    "97": "1.5-2.24m",
    "99.1": "Kerb Inlet Pit 1 - Price",
    "99.2": "6000.00",
    "99.3": "1",
    "49": "Yes",
    "50.1": "Head Wall Price",
    "50.2": "8000.00",
    "50.3": "1",

    // Pricing
    "65": "$96,850.00",
    "67": "AL3",
    "73.2": "29055.00",
    "74.2": "12590.50",
    "77": "",
    "72": "$138,495.50",

    "84": "Credit Card",
    transaction_id: "83920118",
    payment_status: "Paid",
    payment_amount: "138495.50",
  };
}
