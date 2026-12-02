export const tasksSchema = `
CREATE TABLE scheduled_tasks (
  id uuid PRIMARY KEY,
  workspace_id text NOT NULL,
  owner_id text NOT NULL,
  conversation_id uuid NOT NULL UNIQUE,
  name text NOT NULL,
  prompt text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('once', 'daily', 'weekly')),
  start_at timestamptz(3) NOT NULL,
  time_zone text NOT NULL,
  status text NOT NULL CHECK (status IN ('enabled', 'paused', 'completed')),
  next_run_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, workspace_id, conversation_id),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES workspace_memberships(workspace_id, user_id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id),
  CHECK ((status = 'enabled') = (next_run_at IS NOT NULL))
);

CREATE INDEX scheduled_tasks_owner ON scheduled_tasks(workspace_id, owner_id, created_at DESC, id DESC);
CREATE INDEX scheduled_tasks_due ON scheduled_tasks(next_run_at, id) WHERE status = 'enabled';

CREATE TABLE scheduled_task_runs (
  task_id uuid NOT NULL,
  workspace_id text NOT NULL,
  conversation_id uuid NOT NULL,
  turn_id uuid PRIMARY KEY,
  trigger text NOT NULL CHECK (trigger IN ('scheduled', 'manual')),
  started_at timestamptz(3) NOT NULL,
  FOREIGN KEY (task_id, workspace_id, conversation_id) REFERENCES scheduled_tasks(id, workspace_id, conversation_id),
  FOREIGN KEY (workspace_id, conversation_id, turn_id) REFERENCES turns(workspace_id, conversation_id, id)
);

CREATE INDEX scheduled_task_runs_recent ON scheduled_task_runs(task_id, started_at DESC, turn_id DESC);
`
