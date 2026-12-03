export const businessSystemSchemaMigration = `
CREATE TABLE business_system_categories (
  workspace_id text NOT NULL REFERENCES workspaces(id),
  id text NOT NULL CHECK (length(btrim(id)) > 0),
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  sort_order integer,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE business_systems (
  workspace_id text NOT NULL,
  id text NOT NULL CHECK (length(btrim(id)) > 0),
  category_id text NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  description text,
  product_owner_name text,
  technical_owner_name text,
  url text,
  sort_order integer,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (workspace_id, id),
  FOREIGN KEY (workspace_id, category_id) REFERENCES business_system_categories(workspace_id, id)
);

CREATE INDEX business_systems_category ON business_systems(workspace_id, category_id);
`
