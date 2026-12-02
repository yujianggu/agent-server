export const libraryChatSchema = `
ALTER TABLE conversations ADD COLUMN library_space_id uuid;
ALTER TABLE conversations ADD FOREIGN KEY (workspace_id, library_space_id)
  REFERENCES library_spaces(workspace_id, id);
CREATE INDEX conversation_library_space ON conversations(workspace_id, owner_id, library_space_id, last_activity_at DESC, id DESC)
  WHERE library_space_id IS NOT NULL;

ALTER TABLE message_files DROP CONSTRAINT message_files_kind_check;
ALTER TABLE message_files ADD COLUMN library_version_id uuid;
ALTER TABLE message_files ADD CONSTRAINT message_files_kind_check CHECK (
  (kind IN ('attachment', 'library') AND library_version_id IS NULL)
  OR (kind = 'library-version' AND library_version_id IS NOT NULL AND library_version_id = file_id)
);
ALTER TABLE message_files ADD FOREIGN KEY (workspace_id, library_version_id)
  REFERENCES library_item_versions(workspace_id, id);
CREATE INDEX message_library_versions ON message_files(conversation_id, library_version_id)
  WHERE library_version_id IS NOT NULL;

CREATE TABLE turn_library_inputs (
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  version_id uuid NOT NULL,
  characters integer NOT NULL CHECK (characters >= 0),
  digest text NOT NULL CHECK (length(digest) = 64),
  PRIMARY KEY (turn_id, position),
  FOREIGN KEY (workspace_id, conversation_id, turn_id) REFERENCES turns(workspace_id, conversation_id, id),
  FOREIGN KEY (workspace_id, version_id) REFERENCES library_item_versions(workspace_id, id)
);
`

export const projectManagementSchema = `
ALTER TABLE projects ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN created_at timestamptz(3);
ALTER TABLE projects ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE project_memberships ADD COLUMN role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member'));

-- Version 1 only created projects during local seeding. A sole membership identifies that creator.
UPDATE project_memberships m SET role = 'owner'
WHERE 1 = (
  SELECT count(*) FROM project_memberships existing
  WHERE (existing.workspace_id, existing.project_id) = (m.workspace_id, m.project_id)
);
CREATE UNIQUE INDEX project_owner ON project_memberships(workspace_id, project_id) WHERE role = 'owner';

CREATE TABLE project_pins (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY (workspace_id, project_id, user_id),
  FOREIGN KEY (workspace_id, project_id, user_id) REFERENCES project_memberships(workspace_id, project_id, user_id)
);

CREATE TABLE project_library_files (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  source_name text NOT NULL,
  source_version text NOT NULL,
  PRIMARY KEY (workspace_id, project_id, source_name),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id)
);
`

export const initialSchema = `
CREATE TABLE workspaces (
  id text PRIMARY KEY
);

CREATE TABLE users (
  id text PRIMARY KEY
);

CREATE TABLE workspace_memberships (
  workspace_id text NOT NULL REFERENCES workspaces(id),
  user_id text NOT NULL REFERENCES users(id),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id, user_id)
);

CREATE TABLE projects (
  workspace_id text NOT NULL REFERENCES workspaces(id),
  id text NOT NULL,
  name text NOT NULL,
  icon text,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE project_memberships (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  user_id text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id, project_id, user_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  project_id text,
  title text NOT NULL,
  mode text NOT NULL DEFAULT 'work' CHECK (mode = 'work'),
  provider_id text NOT NULL CHECK (provider_id = 'codex'),
  default_expert_id text,
  last_activity_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  last_message_seq integer NOT NULL DEFAULT 0,
  last_event_seq integer NOT NULL DEFAULT 0,
  events_pruned_through_seq integer NOT NULL DEFAULT 0,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspace_memberships(workspace_id, user_id),
  CHECK (events_pruned_through_seq BETWEEN 0 AND last_event_seq)
);

CREATE INDEX conversation_recent ON conversations(workspace_id, owner_id, last_activity_at DESC, id DESC);
CREATE INDEX conversation_project ON conversations(workspace_id, owner_id, project_id, last_activity_at DESC, id DESC);

CREATE TABLE conversation_user_states (
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  user_id text NOT NULL,
  pinned_at timestamptz(3),
  archived_at timestamptz(3),
  PRIMARY KEY (workspace_id, conversation_id, user_id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

CREATE INDEX conversation_pinned ON conversation_user_states(workspace_id, user_id, pinned_at DESC, conversation_id DESC)
  WHERE pinned_at IS NOT NULL AND archived_at IS NULL;

CREATE TABLE messages (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  message_seq integer NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  body text NOT NULL,
  reply_to_turn_id uuid UNIQUE,
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workspace_id, conversation_id, id),
  UNIQUE (workspace_id, conversation_id, id, role),
  UNIQUE (conversation_id, message_seq),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id),
  CHECK ((role = 'assistant') = (reply_to_turn_id IS NOT NULL))
);

CREATE TABLE turns (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  user_message_id uuid NOT NULL,
  input_role text GENERATED ALWAYS AS ('user'::text) STORED,
  retry_of_turn_id uuid,
  expert_id text,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'stopping', 'completed', 'stopped', 'failed')),
  stop_requested_at timestamptz(3),
  started_at timestamptz(3),
  finished_at timestamptz(3),
  error_code text,
  execution_outcome text CHECK (execution_outcome IN ('known', 'unknown')),
  attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0),
  UNIQUE (workspace_id, conversation_id, id),
  UNIQUE (workspace_id, conversation_id, user_message_id, id),
  UNIQUE (conversation_id, user_message_id, attempt),
  FOREIGN KEY (workspace_id, conversation_id, user_message_id, input_role)
    REFERENCES messages(workspace_id, conversation_id, id, role),
  FOREIGN KEY (workspace_id, conversation_id, user_message_id, retry_of_turn_id)
    REFERENCES turns(workspace_id, conversation_id, user_message_id, id)
);

ALTER TABLE messages ADD FOREIGN KEY (workspace_id, conversation_id, reply_to_turn_id)
  REFERENCES turns(workspace_id, conversation_id, id);

CREATE TABLE message_files (
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  kind text NOT NULL CHECK (kind IN ('attachment', 'library')),
  file_id uuid NOT NULL,
  PRIMARY KEY (message_id, position),
  FOREIGN KEY (workspace_id, conversation_id, message_id)
    REFERENCES messages(workspace_id, conversation_id, id)
);

CREATE UNIQUE INDEX one_active_turn ON turns(conversation_id) WHERE status IN ('queued', 'running', 'stopping');

CREATE TABLE provider_threads (
  workspace_id text NOT NULL,
  conversation_id uuid PRIMARY KEY,
  provider_id text NOT NULL CHECK (provider_id = 'codex'),
  runtime_scope_id text NOT NULL,
  provider_thread_id text NOT NULL,
  bound_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (workspace_id, conversation_id),
  UNIQUE (provider_id, runtime_scope_id, provider_thread_id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id)
);

CREATE TABLE provider_turn_refs (
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid PRIMARY KEY,
  provider_turn_id text NOT NULL,
  observed_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (conversation_id, provider_turn_id),
  FOREIGN KEY (workspace_id, conversation_id, turn_id) REFERENCES turns(workspace_id, conversation_id, id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES provider_threads(workspace_id, conversation_id)
);

CREATE TABLE execution_jobs (
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid PRIMARY KEY,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'claimed', 'dispatched', 'closed')),
  lease_owner text,
  lease_until timestamptz(3),
  lease_version integer NOT NULL DEFAULT 0,
  dispatch_started_at timestamptz(3),
  closed_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id, conversation_id, turn_id) REFERENCES turns(workspace_id, conversation_id, id)
);

CREATE INDEX execution_jobs_queue ON execution_jobs(created_at, turn_id) WHERE state = 'queued';
CREATE INDEX execution_jobs_expiry ON execution_jobs(lease_until, turn_id) WHERE state IN ('claimed', 'dispatched');

CREATE TABLE idempotency_requests (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  scope_id text NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  payload_hash text NOT NULL,
  result jsonb,
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, user_id, scope_id, operation, key),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

CREATE TABLE conversation_events (
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  seq integer NOT NULL,
  turn_id uuid NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (conversation_id, seq),
  FOREIGN KEY (workspace_id, conversation_id, turn_id) REFERENCES turns(workspace_id, conversation_id, id)
);
`
