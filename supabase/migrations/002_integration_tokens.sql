-- ===========================================
-- MARMOSET HUB — Integration Token Store
-- Supabase PostgreSQL Migration 002
-- ===========================================
-- Xero access tokens expire after 30 minutes and Xero rotates the refresh
-- token every time it is used. Vercel functions are stateless, so the token
-- pair has to live somewhere durable or the integration stops working half
-- an hour after every manual token refresh.

CREATE TABLE IF NOT EXISTS integration_tokens (
  service TEXT PRIMARY KEY,               -- 'xero'
  access_token TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  tenant_id TEXT,                         -- Xero organisation (tenant) ID
  expires_at TIMESTAMPTZ NOT NULL,        -- When the access token stops working
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER integration_tokens_updated_at
  BEFORE UPDATE ON integration_tokens
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE integration_tokens ENABLE ROW LEVEL SECURITY;

-- No policies: only the service role key touches this table, and the service
-- role bypasses RLS. Leaving RLS on with no policies means an anon or
-- authenticated key can never read these tokens.

COMMENT ON TABLE integration_tokens IS
  'OAuth token pairs for external services. Service role access only.';
