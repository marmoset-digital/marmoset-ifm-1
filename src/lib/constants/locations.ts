// ===========================================
// AREA LOADING LOCATION CODES
// ===========================================
// Gravity Forms field 67 ("General Location of Job?") stores the choice
// VALUE, not the label. The values are area-loading codes (AL1-AL11), so a
// raw webhook payload gives us "AL7" rather than "Fairfield - Liverpool".
//
// Without this lookup the Xero invoice line and the ServiceM8 job description
// both read "Area Loading Surcharge - AL7", which means nothing to a customer
// or a field crew.
//
// Source of truth: gravityforms-export-2026-02-22.json, field 67 choices.

export const AREA_LOADING_LOCATIONS: Record<string, string> = {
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

/**
 * Convert an area loading code into a readable location name.
 * Unknown or empty codes are returned unchanged so that a form change
 * degrades to the raw value instead of losing the data.
 */
export function resolveLocationName(code: string): string {
  if (!code) return "";
  return AREA_LOADING_LOCATIONS[code.trim().toUpperCase()] ?? code;
}

// ===========================================
// DRIVEWAY FINISH VALUES
// ===========================================
// Gravity Forms field 28 stores "No", "1" or "2" as the choice value.
// The labels are "No", "Yes (1 of them)" and "Yes (2 of them)".

export const DRIVEWAY_FINISH_LABELS: Record<string, string> = {
  No: "No",
  "1": "Yes (1 of them)",
  "2": "Yes (2 of them)",
};

/**
 * Convert a driveway finish choice value into its readable label.
 */
export function resolveDrivewayFinish(value: string): string {
  if (!value) return "No";
  return DRIVEWAY_FINISH_LABELS[value.trim()] ?? value;
}
