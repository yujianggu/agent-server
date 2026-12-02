export const feishuOAuthSchema = `
CREATE TABLE library_feishu_flows (
  state_digest text PRIMARY KEY,
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  session_id uuid NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  tenant_key text NOT NULL,
  code_verifier text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX library_feishu_flows_expiry ON library_feishu_flows(expires_at);
CREATE INDEX library_feishu_flows_session ON library_feishu_flows(session_id);

CREATE TABLE library_feishu_grants (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  client_id text NOT NULL,
  tenant_key text NOT NULL,
  subject text NOT NULL,
  account_version integer NOT NULL,
  sealed_tokens text NOT NULL,
  access_expires_at timestamptz NOT NULL,
  refresh_expires_at timestamptz,
  version uuid NOT NULL,
  started_at timestamptz NOT NULL,
  refresh_lease uuid,
  refresh_until timestamptz,
  PRIMARY KEY (workspace_id, user_id),
  UNIQUE (workspace_id, client_id, tenant_key, subject),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id) ON DELETE CASCADE,
  CHECK ((refresh_lease IS NULL) = (refresh_until IS NULL))
);
`
