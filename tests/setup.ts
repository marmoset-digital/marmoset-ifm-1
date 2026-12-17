// Environment defaults for the test run.
// These mirror the production Vercel configuration so that threshold and
// account-code behaviour is exercised exactly as it runs live.

process.env.MINIMUM_CREDIT_CARD_THRESHOLD ??= "20000";
process.env.XERO_REVENUE_ACCOUNT_CODE ??= "200";
process.env.XERO_BANK_ACCOUNT_CODE ??= "090";
