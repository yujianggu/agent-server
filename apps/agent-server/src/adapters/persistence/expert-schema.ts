export const expertSchemaMigration = `
CREATE TABLE experts (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  owner_id text NOT NULL,
  code text NOT NULL CHECK (length(code) BETWEEN 2 AND 48 AND code ~ '^[a-z][a-z0-9]*([-_][a-z0-9]+)*$'),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL CHECK (version > 0),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, code),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

CREATE TABLE expert_revisions (
  workspace_id text NOT NULL,
  expert_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL,
  description text NOT NULL,
  category text NOT NULL,
  instruction text NOT NULL,
  skill_ids text[] NOT NULL,
  plugin_ids text[] NOT NULL,
  PRIMARY KEY (workspace_id, expert_id, version),
  FOREIGN KEY (workspace_id, expert_id) REFERENCES experts(workspace_id, id)
);

ALTER TABLE experts ADD FOREIGN KEY (workspace_id, id, version)
  REFERENCES expert_revisions(workspace_id, expert_id, version) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE turns ADD COLUMN expert_version integer CHECK (expert_version > 0);
ALTER TABLE turns ADD COLUMN expert_name text;
ALTER TABLE turns ADD COLUMN expert_resources jsonb;
`

export const expertPinsSchemaMigration = `
CREATE TABLE expert_pins (
  workspace_id text NOT NULL,
  user_id text NOT NULL,
  expert_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, user_id, expert_id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id) ON DELETE CASCADE
);
`

export const expertFoldersSchemaMigration = `
CREATE TABLE expert_folders (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  owner_id text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  name_key text COLLATE "C" NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, name_key),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

ALTER TABLE experts ADD COLUMN folder_id uuid;
ALTER TABLE experts ADD FOREIGN KEY (workspace_id, folder_id) REFERENCES expert_folders(workspace_id, id);
`

export const expertCategoryLifecycleSchema = `
CREATE TABLE expert_category_initializations (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE
);

ALTER TABLE expert_folders ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE expert_folders ADD COLUMN default_kind text CHECK (default_kind IN ('engineering', 'quality'));
CREATE UNIQUE INDEX expert_category_default_kind ON expert_folders (workspace_id, default_kind) WHERE default_kind IS NOT NULL;

ALTER TABLE experts ADD COLUMN removed_at timestamptz(3);
ALTER TABLE experts DROP CONSTRAINT experts_workspace_id_code_key;
CREATE UNIQUE INDEX active_expert_code ON experts (workspace_id, code) WHERE removed_at IS NULL;
`
