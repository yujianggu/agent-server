export const authSchema = `
ALTER TABLE users
  ADD COLUMN display_name text NOT NULL DEFAULT '',
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN auth_version integer NOT NULL DEFAULT 1;

ALTER TABLE workspaces ADD COLUMN name text NOT NULL DEFAULT '';

CREATE TABLE local_credentials (
  user_id text PRIMARY KEY REFERENCES users(id),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE external_identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id text NOT NULL REFERENCES users(id),
  PRIMARY KEY (issuer, subject)
);

CREATE TABLE auth_account_tokens (
  token_digest text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('invite', 'reset')),
  email text NOT NULL,
  user_id text REFERENCES users(id),
  workspace_id text REFERENCES workspaces(id),
  display_name text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

CREATE TABLE auth_sessions (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  account_version integer NOT NULL,
  credential_digest text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX auth_sessions_active_user ON auth_sessions(user_id) WHERE revoked_at IS NULL;

CREATE TABLE auth_oidc_flows (
  credential_digest text PRIMARY KEY,
  state text NOT NULL,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  return_to text NOT NULL,
  linking_session_id text,
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_oidc_flows_expiry ON auth_oidc_flows(expires_at);
`
