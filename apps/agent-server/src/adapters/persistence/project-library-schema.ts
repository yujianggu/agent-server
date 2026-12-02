export const projectLibrarySchema = `
CREATE TABLE project_catalog_items (
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  item_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, project_id, item_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects(workspace_id, id),
  FOREIGN KEY (workspace_id, item_id) REFERENCES library_items(workspace_id, id)
);
`
