export const librarySchema = `
CREATE TABLE library_sources (
  workspace_id text NOT NULL REFERENCES workspaces(id),
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('model', 'feishu', 'bos')),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, kind)
);

CREATE TABLE library_spaces (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  source_id uuid NOT NULL,
  name text NOT NULL,
  overview_markdown text NOT NULL DEFAULT '',
  overview_revision integer NOT NULL DEFAULT 0 CHECK (overview_revision >= 0),
  overview_edited_at timestamptz(3),
  overview_edited_by text,
  archived_at timestamptz(3),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, source_id, id),
  FOREIGN KEY (workspace_id, source_id) REFERENCES library_sources(workspace_id, id),
  FOREIGN KEY (workspace_id, overview_edited_by) REFERENCES workspace_memberships(workspace_id, user_id)
);
CREATE UNIQUE INDEX library_space_name ON library_spaces(workspace_id, source_id, lower(name))
  WHERE archived_at IS NULL;

CREATE TABLE library_space_memberships (
  workspace_id text NOT NULL,
  space_id uuid NOT NULL,
  user_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id, space_id, user_id),
  FOREIGN KEY (workspace_id, space_id) REFERENCES library_spaces(workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);
CREATE UNIQUE INDEX library_space_owner ON library_space_memberships(workspace_id, space_id) WHERE role = 'owner';
CREATE INDEX library_space_member ON library_space_memberships(workspace_id, user_id, space_id) WHERE active;

CREATE TABLE library_items (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  source_id uuid NOT NULL,
  remote_key text,
  name text NOT NULL,
  item_type text NOT NULL CHECK (item_type IN ('markdown', 'text', 'document', 'spreadsheet', 'base', 'image', 'slides', 'site', 'file')),
  source_url text,
  version_id uuid,
  updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, source_id, id),
  UNIQUE (workspace_id, source_id, remote_key),
  FOREIGN KEY (workspace_id, source_id) REFERENCES library_sources(workspace_id, id)
);
CREATE INDEX library_item_catalog ON library_items(workspace_id, updated_at DESC, id DESC);

CREATE TABLE library_item_versions (
  workspace_id text NOT NULL,
  id uuid NOT NULL,
  item_id uuid NOT NULL,
  revision text NOT NULL,
  name text NOT NULL,
  can_read boolean NOT NULL,
  PRIMARY KEY (workspace_id, id),
  UNIQUE (workspace_id, item_id, id),
  UNIQUE (workspace_id, item_id, revision),
  FOREIGN KEY (workspace_id, item_id) REFERENCES library_items(workspace_id, id)
);
ALTER TABLE library_items ADD FOREIGN KEY (workspace_id, id, version_id)
  REFERENCES library_item_versions(workspace_id, item_id, id);

CREATE TABLE library_space_items (
  workspace_id text NOT NULL,
  source_id uuid NOT NULL,
  space_id uuid NOT NULL,
  item_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, space_id, item_id),
  FOREIGN KEY (workspace_id, source_id, space_id) REFERENCES library_spaces(workspace_id, source_id, id),
  FOREIGN KEY (workspace_id, source_id, item_id) REFERENCES library_items(workspace_id, source_id, id)
);
CREATE INDEX library_item_spaces ON library_space_items(workspace_id, item_id, space_id);

CREATE TABLE library_item_saves (
  workspace_id text NOT NULL,
  item_id uuid NOT NULL,
  user_id text NOT NULL,
  PRIMARY KEY (workspace_id, item_id, user_id),
  FOREIGN KEY (workspace_id, item_id) REFERENCES library_items(workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);

CREATE TABLE library_item_recents (
  workspace_id text NOT NULL,
  item_id uuid NOT NULL,
  user_id text NOT NULL,
  used_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, item_id, user_id),
  FOREIGN KEY (workspace_id, item_id) REFERENCES library_items(workspace_id, id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES workspace_memberships(workspace_id, user_id)
);
CREATE INDEX library_item_recent ON library_item_recents(workspace_id, user_id, used_at DESC, item_id DESC);
`
