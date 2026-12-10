PRAGMA foreign_keys = ON;

BEGIN;

CREATE TABLE "auth_account_tokens" (
  "id" INTEGER PRIMARY KEY,
  "token_digest" TEXT NOT NULL CHECK ("token_digest" IS NULL OR (length("token_digest") <= 128)),
  "kind" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "user_id" TEXT CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "workspace_id" TEXT CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "display_name" TEXT NOT NULL DEFAULT '',
  "expires_at" INTEGER NOT NULL,
  "consumed_at" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "auth_account_tokens_kind_check" CHECK ("kind" IN ('invite', 'reset')),
  CONSTRAINT "auth_account_tokens_business_key" UNIQUE ("token_digest"),
  CONSTRAINT "auth_account_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("user_id"),
  CONSTRAINT "auth_account_tokens_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id")
) STRICT;

CREATE TABLE "auth_oidc_flows" (
  "id" INTEGER PRIMARY KEY,
  "credential_digest" TEXT NOT NULL CHECK ("credential_digest" IS NULL OR (length("credential_digest") <= 128)),
  "state" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "code_verifier" TEXT NOT NULL,
  "return_to" TEXT NOT NULL,
  "linking_session_id" TEXT,
  "expires_at" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "auth_oidc_flows_business_key" UNIQUE ("credential_digest")
) STRICT;

CREATE TABLE "auth_sessions" (
  "id" INTEGER PRIMARY KEY,
  "session_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "account_version" INTEGER NOT NULL,
  "credential_digest" TEXT NOT NULL CHECK ("credential_digest" IS NULL OR (length("credential_digest") <= 128)),
  "expires_at" INTEGER NOT NULL,
  "revoked_at" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "auth_sessions_credential_digest_key" UNIQUE ("credential_digest"),
  CONSTRAINT "auth_sessions_business_key" UNIQUE ("session_id"),
  CONSTRAINT "auth_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("user_id")
) STRICT;

CREATE TABLE "conversation_events" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "seq" INTEGER NOT NULL,
  "turn_id" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "payload" TEXT NOT NULL CHECK ("payload" IS NULL OR (json_valid("payload"))),
  "occurred_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "conversation_events_business_key" UNIQUE ("conversation_id", "seq"),
  CONSTRAINT "conversation_events_workspace_id_conversation_id_turn_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "turn_id")
) STRICT;

CREATE TABLE "conversation_legacy_ids" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "legacy_conversation_id" TEXT NOT NULL CHECK ("legacy_conversation_id" IS NULL OR (length("legacy_conversation_id") <= 36)),
  "conversation_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "conversation_legacy_ids_legacy_conversation_id_key" UNIQUE ("legacy_conversation_id"),
  CONSTRAINT "conversation_legacy_ids_workspace_id_conversation_id_key" UNIQUE ("workspace_id", "conversation_id"),
  CONSTRAINT "conversation_legacy_ids_workspace_id_conversation_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id") REFERENCES "conversations" ("workspace_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "conversation_user_states" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "pinned_at" INTEGER,
  "archived_at" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "conversation_user_states_business_key" UNIQUE ("workspace_id", "conversation_id", "user_id"),
  CONSTRAINT "conversation_user_states_workspace_id_conversation_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id") REFERENCES "conversations" ("workspace_id", "id"),
  CONSTRAINT "conversation_user_states_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "conversations" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "owner_id" TEXT NOT NULL CHECK ("owner_id" IS NULL OR (length("owner_id") <= 128)),
  "project_id" INTEGER NOT NULL,
  "removed_project_id" INTEGER,
  "title" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'work',
  "provider_id" TEXT NOT NULL,
  "default_expert_id" INTEGER,
  "last_activity_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "last_message_seq" INTEGER NOT NULL DEFAULT 0,
  "last_event_seq" INTEGER NOT NULL DEFAULT 0,
  "events_pruned_through_seq" INTEGER NOT NULL DEFAULT 0,
  "library_space_id" INTEGER,
  "model_id" TEXT,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "conversations_check" CHECK ("events_pruned_through_seq" >= 0 AND "events_pruned_through_seq" <= "last_event_seq"),
  CONSTRAINT "conversations_mode_check" CHECK ("mode" = 'work'),
  CONSTRAINT "conversations_model_id_check" CHECK (length("model_id") >= 1 AND length("model_id") <= 128),
  CONSTRAINT "conversations_provider_id_check" CHECK ("provider_id" = 'codex'),
  CONSTRAINT "conversations_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "conversations_workspace_id_library_space_id_fkey" FOREIGN KEY ("workspace_id", "library_space_id") REFERENCES "library_spaces" ("workspace_id", "id"),
  CONSTRAINT "conversations_workspace_id_owner_id_fkey" FOREIGN KEY ("workspace_id", "owner_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "conversations_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id")
) STRICT;

CREATE TABLE "execution_jobs" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "turn_id" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'queued',
  "lease_owner" TEXT,
  "lease_until" INTEGER,
  "lease_version" INTEGER NOT NULL DEFAULT 0,
  "dispatch_started_at" INTEGER,
  "closed_at" INTEGER,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "execution_jobs_business_key" UNIQUE ("turn_id"),
  CONSTRAINT "execution_jobs_state_check" CHECK ("state" IN ('queued', 'claimed', 'dispatched', 'closed')),
  CONSTRAINT "execution_jobs_workspace_id_conversation_id_turn_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "turn_id")
) STRICT;

CREATE TABLE "external_identities" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "issuer" TEXT NOT NULL CHECK ("issuer" IS NULL OR (length(CAST("issuer" AS BLOB)) <= 2048)),
  "subject" TEXT NOT NULL CHECK ("subject" IS NULL OR (length(CAST("subject" AS BLOB)) <= 255)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "external_identities_business_key" UNIQUE ("issuer", "subject"),
  CONSTRAINT "external_identities_issuer_fkey" FOREIGN KEY ("issuer") REFERENCES "auth_identity_providers" ("issuer"),
  CONSTRAINT "external_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("user_id")
) STRICT;

CREATE TABLE "idempotency_requests" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "scope_id" TEXT NOT NULL CHECK ("scope_id" IS NULL OR (length("scope_id") <= 128)),
  "operation" TEXT NOT NULL CHECK ("operation" IS NULL OR (length("operation") <= 64)),
  "key" TEXT NOT NULL CHECK ("key" IS NULL OR (length("key") <= 128)),
  "payload_hash" TEXT NOT NULL,
  "result" TEXT CHECK ("result" IS NULL OR (json_valid("result"))),
  "created_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "idempotency_requests_business_key" UNIQUE ("workspace_id", "user_id", "scope_id", "operation", "key"),
  CONSTRAINT "idempotency_requests_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "local_credentials" (
  "id" INTEGER PRIMARY KEY,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "email" TEXT NOT NULL CHECK ("email" IS NULL OR (length("email") <= 254)),
  "password_hash" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "verified_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "local_credentials_email_key" UNIQUE ("email"),
  CONSTRAINT "local_credentials_business_key" UNIQUE ("user_id"),
  CONSTRAINT "local_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("user_id")
) STRICT;

CREATE TABLE "message_files" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "message_id" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "file_id" TEXT CHECK ("file_id" IS NULL OR (length("file_id") <= 36)),
  "library_version_id" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "message_files_kind_check" CHECK (("kind" IN ('attachment', 'library') AND "file_id" IS NOT NULL AND "library_version_id" IS NULL) OR ("kind" = 'library-version' AND "file_id" IS NULL AND "library_version_id" IS NOT NULL)),
  CONSTRAINT "message_files_business_key" UNIQUE ("message_id", "position"),
  CONSTRAINT "message_files_position_check" CHECK ("position" >= 0),
  CONSTRAINT "message_files_workspace_id_conversation_id_message_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "message_id") REFERENCES "messages" ("workspace_id", "conversation_id", "message_id"),
  CONSTRAINT "message_files_workspace_id_library_version_id_fkey" FOREIGN KEY ("workspace_id", "library_version_id") REFERENCES "library_item_versions" ("workspace_id", "id")
) STRICT;

CREATE TABLE "messages" (
  "id" INTEGER PRIMARY KEY,
  "message_id" TEXT NOT NULL,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "message_seq" INTEGER NOT NULL,
  "role" TEXT NOT NULL CHECK ("role" IS NULL OR (length("role") <= 32)),
  "body" TEXT NOT NULL,
  "reply_to_turn_id" TEXT,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "messages_check" CHECK (("role" = 'assistant') = ("reply_to_turn_id" IS NOT NULL)),
  CONSTRAINT "messages_business_key" UNIQUE ("message_id"),
  CONSTRAINT "messages_conversation_id_message_seq_key" UNIQUE ("conversation_id", "message_seq"),
  CONSTRAINT "messages_reply_to_turn_id_key" UNIQUE ("reply_to_turn_id"),
  CONSTRAINT "messages_role_check" CHECK ("role" IN ('user', 'assistant')),
  CONSTRAINT "messages_workspace_id_conversation_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id") REFERENCES "conversations" ("workspace_id", "id"),
  CONSTRAINT "messages_workspace_id_conversation_id_message_id_key" UNIQUE ("workspace_id", "conversation_id", "message_id"),
  CONSTRAINT "messages_workspace_id_conversation_id_message_id_role_key" UNIQUE ("workspace_id", "conversation_id", "message_id", "role"),
  CONSTRAINT "messages_workspace_id_conversation_id_reply_to_turn_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "reply_to_turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "turn_id")
) STRICT;

CREATE TABLE "provider_threads" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "provider_id" TEXT NOT NULL CHECK ("provider_id" IS NULL OR (length("provider_id") <= 32)),
  "runtime_scope_id" TEXT NOT NULL CHECK ("runtime_scope_id" IS NULL OR (length("runtime_scope_id") <= 128)),
  "provider_thread_id" TEXT NOT NULL CHECK ("provider_thread_id" IS NULL OR (length("provider_thread_id") <= 128)),
  "bound_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "provider_threads_business_key" UNIQUE ("conversation_id"),
  CONSTRAINT "provider_threads_provider_id_check" CHECK ("provider_id" = 'codex'),
  CONSTRAINT "provider_threads_provider_id_runtime_scope_id_provider_thre_key" UNIQUE ("provider_id", "runtime_scope_id", "provider_thread_id"),
  CONSTRAINT "provider_threads_workspace_id_conversation_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id") REFERENCES "conversations" ("workspace_id", "id"),
  CONSTRAINT "provider_threads_workspace_id_conversation_id_key" UNIQUE ("workspace_id", "conversation_id")
) STRICT;

CREATE TABLE "provider_turn_refs" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "turn_id" TEXT NOT NULL,
  "provider_turn_id" TEXT NOT NULL CHECK ("provider_turn_id" IS NULL OR (length("provider_turn_id") <= 128)),
  "observed_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "provider_turn_refs_conversation_id_provider_turn_id_key" UNIQUE ("conversation_id", "provider_turn_id"),
  CONSTRAINT "provider_turn_refs_business_key" UNIQUE ("turn_id"),
  CONSTRAINT "provider_turn_refs_workspace_id_conversation_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id") REFERENCES "provider_threads" ("workspace_id", "conversation_id"),
  CONSTRAINT "provider_turn_refs_workspace_id_conversation_id_turn_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "turn_id")
) STRICT;

CREATE TABLE "scheduled_task_runs" (
  "id" INTEGER PRIMARY KEY,
  "task_id" INTEGER NOT NULL,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "turn_id" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "started_at" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "scheduled_task_runs_business_key" UNIQUE ("turn_id"),
  CONSTRAINT "scheduled_task_runs_task_id_workspace_id_conversation_id_fkey" FOREIGN KEY ("task_id", "workspace_id", "conversation_id") REFERENCES "scheduled_tasks" ("id", "workspace_id", "conversation_id"),
  CONSTRAINT "scheduled_task_runs_trigger_check" CHECK ("trigger" IN ('scheduled', 'manual')),
  CONSTRAINT "scheduled_task_runs_workspace_id_conversation_id_turn_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "turn_id")
) STRICT;

CREATE TABLE "scheduled_tasks" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "owner_id" TEXT NOT NULL CHECK ("owner_id" IS NULL OR (length("owner_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "prompt" TEXT NOT NULL,
  "frequency" TEXT NOT NULL,
  "start_at" INTEGER NOT NULL,
  "time_zone" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "next_run_at" INTEGER,
  "created_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "scheduled_tasks_check" CHECK (("status" = 'enabled') = ("next_run_at" IS NOT NULL)),
  CONSTRAINT "scheduled_tasks_workspace_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "scheduled_tasks_conversation_id_key" UNIQUE ("conversation_id"),
  CONSTRAINT "scheduled_tasks_frequency_check" CHECK ("frequency" IN ('once', 'daily', 'weekly')),
  CONSTRAINT "scheduled_tasks_id_workspace_id_conversation_id_key" UNIQUE ("id", "workspace_id", "conversation_id"),
  CONSTRAINT "scheduled_tasks_status_check" CHECK ("status" IN ('enabled', 'paused', 'completed')),
  CONSTRAINT "scheduled_tasks_workspace_id_conversation_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id") REFERENCES "conversations" ("workspace_id", "id"),
  CONSTRAINT "scheduled_tasks_workspace_id_owner_id_fkey" FOREIGN KEY ("workspace_id", "owner_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "scheduled_task_legacy_ids" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "legacy_task_id" TEXT NOT NULL CHECK ("legacy_task_id" IS NULL OR (length("legacy_task_id") <= 36)),
  "task_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "scheduled_task_legacy_ids_key" UNIQUE ("workspace_id", "legacy_task_id"),
  CONSTRAINT "scheduled_task_legacy_ids_workspace_task_key" UNIQUE ("workspace_id", "task_id"),
  CONSTRAINT "scheduled_task_legacy_ids_workspace_task_fkey" FOREIGN KEY ("workspace_id", "task_id") REFERENCES "scheduled_tasks" ("workspace_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "schema_migrations" (
  "id" INTEGER PRIMARY KEY,
  "version" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "schema_migrations_business_key" UNIQUE ("version")
) STRICT;

CREATE TABLE "turn_library_inputs" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "turn_id" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "version_id" INTEGER NOT NULL,
  "characters" INTEGER NOT NULL,
  "digest" TEXT NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "turn_library_inputs_characters_check" CHECK ("characters" >= 0),
  CONSTRAINT "turn_library_inputs_digest_check" CHECK (length("digest") = 64),
  CONSTRAINT "turn_library_inputs_business_key" UNIQUE ("turn_id", "position"),
  CONSTRAINT "turn_library_inputs_position_check" CHECK ("position" >= 0),
  CONSTRAINT "turn_library_inputs_workspace_id_conversation_id_turn_id_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "turn_id"),
  CONSTRAINT "turn_library_inputs_workspace_id_version_id_fkey" FOREIGN KEY ("workspace_id", "version_id") REFERENCES "library_item_versions" ("workspace_id", "id")
) STRICT;

CREATE TABLE "turns" (
  "id" INTEGER PRIMARY KEY,
  "turn_id" TEXT NOT NULL,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "conversation_id" INTEGER NOT NULL,
  "user_message_id" TEXT NOT NULL,
  "input_role" TEXT GENERATED ALWAYS AS ('user') STORED NOT NULL CHECK ("input_role" IS NULL OR (length("input_role") <= 32)),
  "retry_of_turn_id" TEXT,
  "expert_id" INTEGER,
  "status" TEXT NOT NULL,
  "stop_requested_at" INTEGER,
  "started_at" INTEGER,
  "finished_at" INTEGER,
  "error_code" TEXT,
  "execution_outcome" TEXT,
  "attempt" INTEGER NOT NULL DEFAULT 1,
  "expert_version" INTEGER,
  "expert_name" TEXT,
  "expert_access_source" TEXT CHECK ("expert_access_source" IS NULL OR (length("expert_access_source") <= 16)),
  "expert_availability_generation" INTEGER NOT NULL DEFAULT 0,
  "expert_resources" TEXT CHECK ("expert_resources" IS NULL OR (json_valid("expert_resources"))),
  "model_id" TEXT,
  "feedback" TEXT,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "turns_attempt_check" CHECK ("attempt" > 0),
  CONSTRAINT "turns_business_key" UNIQUE ("turn_id"),
  CONSTRAINT "turns_conversation_id_user_message_id_attempt_key" UNIQUE ("conversation_id", "user_message_id", "attempt"),
  CONSTRAINT "turns_execution_outcome_check" CHECK ("execution_outcome" IN ('known', 'unknown')),
  CONSTRAINT "turns_expert_version_check" CHECK ("expert_version" > 0),
  CONSTRAINT "turns_feedback_check" CHECK ("feedback" IN ('helpful', 'unhelpful')),
  CONSTRAINT "turns_model_id_check" CHECK (length("model_id") >= 1 AND length("model_id") <= 128),
  CONSTRAINT "turns_status_check" CHECK ("status" IN ('queued', 'running', 'stopping', 'completed', 'stopped', 'failed')),
  CONSTRAINT "turns_workspace_id_conversation_id_turn_id_key" UNIQUE ("workspace_id", "conversation_id", "turn_id"),
  CONSTRAINT "turns_workspace_id_conversation_id_user_message_id_turn_id_key" UNIQUE ("workspace_id", "conversation_id", "user_message_id", "turn_id"),
  CONSTRAINT "turns_workspace_id_conversation_id_user_message_id_input_r_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "user_message_id", "input_role") REFERENCES "messages" ("workspace_id", "conversation_id", "message_id", "role"),
  CONSTRAINT "turns_workspace_id_conversation_id_user_message_id_retry_o_fkey" FOREIGN KEY ("workspace_id", "conversation_id", "user_message_id", "retry_of_turn_id") REFERENCES "turns" ("workspace_id", "conversation_id", "user_message_id", "turn_id")
) STRICT;

CREATE TABLE "users" (
  "id" INTEGER PRIMARY KEY,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "username" TEXT NOT NULL DEFAULT ('user_' || lower(hex(randomblob(16)))) CHECK ("username" IS NULL OR (length("username") <= 64)),
  "display_name" TEXT NOT NULL DEFAULT '' CHECK ("display_name" IS NULL OR (length("display_name") <= 255)),
  "avatar_key" TEXT CHECK ("avatar_key" IS NULL OR (length("avatar_key") <= 512)),
  "platform_role" TEXT NOT NULL DEFAULT 'member' CHECK ("platform_role" IS NULL OR (length("platform_role") <= 16)),
  "last_login_at" INTEGER,
  "active" INTEGER NOT NULL DEFAULT 1 CHECK ("active" IS NULL OR ("active" IN (0, 1))),
  "auth_version" INTEGER NOT NULL DEFAULT 1,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "users_username_key" UNIQUE ("username"),
  CONSTRAINT "users_username_format" CHECK (("username" GLOB '[a-z0-9]*' AND "username" NOT GLOB '*[^a-z0-9._-]*' AND instr("username", char(0)) = 0)),
  CONSTRAINT "users_platform_role_check" CHECK ("platform_role" IN ('member', 'admin')),
  CONSTRAINT "users_business_key" UNIQUE ("user_id")
) STRICT;

CREATE TABLE "workspace_memberships" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "active" INTEGER NOT NULL DEFAULT 1 CHECK ("active" IS NULL OR ("active" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "workspace_memberships_business_key" UNIQUE ("workspace_id", "user_id"),
  CONSTRAINT "workspace_memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("user_id"),
  CONSTRAINT "workspace_memberships_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id")
) STRICT;

CREATE TABLE "workspaces" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "name" TEXT NOT NULL DEFAULT '',
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "workspaces_business_key" UNIQUE ("workspace_id")
) STRICT;

CREATE TABLE "business_system_categories" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "category_id" TEXT NOT NULL CHECK ("category_id" IS NULL OR (length("category_id") <= 128)),
  "name" TEXT NOT NULL,
  "sort_order" INTEGER,
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "business_system_categories_id_check" CHECK (length(trim("category_id")) > 0),
  CONSTRAINT "business_system_categories_name_check" CHECK (length(trim("name")) > 0),
  CONSTRAINT "business_system_categories_business_key" UNIQUE ("workspace_id", "category_id"),
  CONSTRAINT "business_system_categories_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id")
) STRICT;

CREATE TABLE "business_systems" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "system_id" TEXT NOT NULL CHECK ("system_id" IS NULL OR (length("system_id") <= 128)),
  "category_id" TEXT NOT NULL CHECK ("category_id" IS NULL OR (length("category_id") <= 128)),
  "name" TEXT NOT NULL,
  "description" TEXT,
  "product_owner_name" TEXT,
  "technical_owner_name" TEXT,
  "url" TEXT,
  "sort_order" INTEGER,
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "business_systems_id_check" CHECK (length(trim("system_id")) > 0),
  CONSTRAINT "business_systems_name_check" CHECK (length(trim("name")) > 0),
  CONSTRAINT "business_systems_business_key" UNIQUE ("workspace_id", "system_id"),
  CONSTRAINT "business_systems_workspace_id_category_id_fkey" FOREIGN KEY ("workspace_id", "category_id") REFERENCES "business_system_categories" ("workspace_id", "category_id")
) STRICT;

CREATE TABLE "expert_category_initializations" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_category_initializations_business_key" UNIQUE ("workspace_id"),
  CONSTRAINT "expert_category_initializations_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "expert_folders" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "owner_id" TEXT CHECK ("owner_id" IS NULL OR (length("owner_id") <= 128)),
  "name" TEXT NOT NULL,
  "name_key" TEXT NOT NULL CHECK ("name_key" IS NULL OR (length("name_key") <= 256)),
  "default_kind" TEXT CHECK ("default_kind" IS NULL OR (length("default_kind") <= 32)),
  "icon" TEXT NOT NULL DEFAULT 'folder' CHECK ("icon" IS NULL OR (length("icon") <= 32)),
  "description" TEXT NOT NULL DEFAULT '' CHECK ("description" IS NULL OR (length("description") <= 1000)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_folders_default_kind_check" CHECK ("default_kind" IN ('engineering', 'quality')),
  CONSTRAINT "expert_folders_name_check" CHECK (length("name") >= 1 AND length("name") <= 80),
  CONSTRAINT "expert_folders_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "expert_folders_workspace_id_name_key_key" UNIQUE ("workspace_id", "name_key"),
  CONSTRAINT "expert_folders_workspace_id_owner_id_fkey" FOREIGN KEY ("workspace_id", "owner_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "expert_folder_legacy_ids" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "legacy_id" TEXT NOT NULL CHECK ("legacy_id" IS NULL OR (length("legacy_id") <= 36)),
  "folder_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_folder_legacy_ids_uuid_key" UNIQUE ("workspace_id", "legacy_id"),
  CONSTRAINT "expert_folder_legacy_ids_folder_key" UNIQUE ("workspace_id", "folder_id"),
  CONSTRAINT "expert_folder_legacy_ids_folder_fkey" FOREIGN KEY ("workspace_id", "folder_id") REFERENCES "expert_folders" ("workspace_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "expert_pins" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "expert_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_pins_business_key" UNIQUE ("workspace_id", "user_id", "expert_id"),
  CONSTRAINT "expert_pins_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "expert_revisions" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "expert_id" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "name" TEXT NOT NULL,
  "icon" TEXT NOT NULL DEFAULT 'graduation-cap' CHECK ("icon" IS NULL OR (length("icon") <= 32)),
  "description" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "instruction" TEXT NOT NULL,
  "skill_ids" TEXT NOT NULL CHECK ("skill_ids" IS NULL OR (CASE WHEN json_valid("skill_ids") THEN json_type("skill_ids") = 'array' ELSE 0 END)),
  "plugin_ids" TEXT NOT NULL CHECK ("plugin_ids" IS NULL OR (CASE WHEN json_valid("plugin_ids") THEN json_type("plugin_ids") = 'array' ELSE 0 END)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_revisions_business_key" UNIQUE ("workspace_id", "expert_id", "version"),
  CONSTRAINT "expert_revisions_version_check" CHECK ("version" > 0),
  CONSTRAINT "expert_revisions_workspace_id_expert_id_fkey" FOREIGN KEY ("workspace_id", "expert_id") REFERENCES "experts" ("workspace_id", "id")
) STRICT;

CREATE TABLE "experts" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "owner_id" TEXT NOT NULL CHECK ("owner_id" IS NULL OR (length("owner_id") <= 128)),
  "code" TEXT NOT NULL CHECK ("code" IS NULL OR (length("code") <= 48)),
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "availability_generation" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL,
  "folder_id" INTEGER,
  "removed_at" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "experts_code_check" CHECK (length("code") >= 2 AND length("code") <= 48 AND ("code" GLOB '[a-z]*' AND "code" NOT GLOB '*[^a-z0-9_-]*'
        AND "code" NOT GLOB '*[-_][-_]*' AND "code" NOT GLOB '*[-_]' AND instr("code", char(0)) = 0)),
  CONSTRAINT "experts_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "experts_version_check" CHECK ("version" > 0),
  CONSTRAINT "experts_workspace_id_folder_id_fkey" FOREIGN KEY ("workspace_id", "folder_id") REFERENCES "expert_folders" ("workspace_id", "id"),
  CONSTRAINT "experts_workspace_id_id_version_fkey" FOREIGN KEY ("workspace_id", "id", "version") REFERENCES "expert_revisions" ("workspace_id", "expert_id", "version") DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT "experts_workspace_id_owner_id_fkey" FOREIGN KEY ("workspace_id", "owner_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "expert_shares" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "expert_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_shares_business_key" UNIQUE ("workspace_id", "expert_id", "user_id"),
  CONSTRAINT "expert_shares_expert_fkey" FOREIGN KEY ("workspace_id", "expert_id") REFERENCES "experts" ("workspace_id", "id"),
  CONSTRAINT "expert_shares_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "expert_market_domains" (
  "id" INTEGER PRIMARY KEY,
  "domain_id" TEXT NOT NULL CHECK ("domain_id" IS NULL OR (length("domain_id") <= 64)),
  "name" TEXT NOT NULL,
  "sort_order" INTEGER NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_market_domains_business_key" UNIQUE ("domain_id"),
  CONSTRAINT "expert_market_domains_id_check" CHECK (length(trim("domain_id")) > 0),
  CONSTRAINT "expert_market_domains_name_check" CHECK (length(trim("name")) > 0)
) STRICT;

CREATE TABLE "expert_market_categories" (
  "id" INTEGER PRIMARY KEY,
  "category_id" TEXT NOT NULL CHECK ("category_id" IS NULL OR (length("category_id") <= 64)),
  "domain_id" TEXT NOT NULL CHECK ("domain_id" IS NULL OR (length("domain_id") <= 64)),
  "name" TEXT NOT NULL,
  "sort_order" INTEGER NOT NULL,
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_market_categories_business_key" UNIQUE ("category_id"),
  CONSTRAINT "expert_market_categories_id_check" CHECK (length(trim("category_id")) > 0),
  CONSTRAINT "expert_market_categories_name_check" CHECK (length(trim("name")) > 0),
  CONSTRAINT "expert_market_categories_domain_fkey" FOREIGN KEY ("domain_id") REFERENCES "expert_market_domains" ("domain_id")
) STRICT;

CREATE TABLE "expert_market_listings" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "expert_id" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "listed" INTEGER NOT NULL DEFAULT 1 CHECK ("listed" IS NULL OR ("listed" IN (0, 1))),
  "category_id" TEXT CHECK ("category_id" IS NULL OR (length("category_id") <= 64)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_market_listings_business_key" UNIQUE ("workspace_id", "expert_id"),
  CONSTRAINT "expert_market_listings_revision_fkey" FOREIGN KEY ("workspace_id", "expert_id", "version") REFERENCES "expert_revisions" ("workspace_id", "expert_id", "version"),
  CONSTRAINT "expert_market_listings_category_fkey" FOREIGN KEY ("category_id") REFERENCES "expert_market_categories" ("category_id")
) STRICT;

CREATE TABLE "expert_market_installs" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "expert_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "version" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_market_installs_business_key" UNIQUE ("workspace_id", "expert_id", "user_id", "version"),
  CONSTRAINT "expert_market_installs_revision_fkey" FOREIGN KEY ("workspace_id", "expert_id", "version") REFERENCES "expert_revisions" ("workspace_id", "expert_id", "version"),
  CONSTRAINT "expert_market_installs_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "expert_availability_events" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "expert_id" INTEGER NOT NULL,
  "actor_id" TEXT NOT NULL CHECK ("actor_id" IS NULL OR (length("actor_id") <= 128)),
  "enabled" INTEGER NOT NULL CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "reason" TEXT,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "expert_availability_events_expert_fkey" FOREIGN KEY ("workspace_id", "expert_id") REFERENCES "experts" ("workspace_id", "id"),
  CONSTRAINT "expert_availability_events_actor_fkey" FOREIGN KEY ("workspace_id", "actor_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "library_feishu_flows" (
  "id" INTEGER PRIMARY KEY,
  "state_digest" TEXT NOT NULL CHECK ("state_digest" IS NULL OR (length("state_digest") <= 128)),
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "session_id" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "tenant_key" TEXT NOT NULL,
  "code_verifier" TEXT NOT NULL,
  "started_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "expires_at" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_feishu_flows_business_key" UNIQUE ("state_digest"),
  CONSTRAINT "library_feishu_flows_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "auth_sessions" ("session_id") ON DELETE CASCADE,
  CONSTRAINT "library_feishu_flows_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "library_feishu_grants" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "client_id" TEXT NOT NULL CHECK ("client_id" IS NULL OR (length("client_id") <= 128)),
  "tenant_key" TEXT NOT NULL CHECK ("tenant_key" IS NULL OR (length("tenant_key") <= 128)),
  "subject" TEXT NOT NULL CHECK ("subject" IS NULL OR (length("subject") <= 255)),
  "account_version" INTEGER NOT NULL,
  "sealed_tokens" TEXT NOT NULL,
  "access_expires_at" INTEGER NOT NULL,
  "refresh_expires_at" INTEGER,
  "version" TEXT NOT NULL,
  "started_at" INTEGER NOT NULL,
  "refresh_lease" TEXT,
  "refresh_until" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_feishu_grants_check" CHECK (("refresh_lease" IS NULL) = ("refresh_until" IS NULL)),
  CONSTRAINT "library_feishu_grants_business_key" UNIQUE ("workspace_id", "user_id"),
  CONSTRAINT "library_feishu_grants_workspace_id_client_id_tenant_key_sub_key" UNIQUE ("workspace_id", "client_id", "tenant_key", "subject"),
  CONSTRAINT "library_feishu_grants_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "library_item_recents" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "item_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "used_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_item_recents_business_key" UNIQUE ("workspace_id", "item_id", "user_id"),
  CONSTRAINT "library_item_recents_workspace_id_item_id_fkey" FOREIGN KEY ("workspace_id", "item_id") REFERENCES "library_items" ("workspace_id", "id"),
  CONSTRAINT "library_item_recents_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "library_item_saves" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "item_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_item_saves_business_key" UNIQUE ("workspace_id", "item_id", "user_id"),
  CONSTRAINT "library_item_saves_workspace_id_item_id_fkey" FOREIGN KEY ("workspace_id", "item_id") REFERENCES "library_items" ("workspace_id", "id"),
  CONSTRAINT "library_item_saves_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "library_item_versions" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "item_id" INTEGER NOT NULL,
  "blob_key" TEXT CHECK ("blob_key" IS NULL OR (length("blob_key") <= 36)),
  "revision" TEXT NOT NULL CHECK ("revision" IS NULL OR (length("revision") <= 255)),
  "name" TEXT NOT NULL,
  "can_read" INTEGER NOT NULL CHECK ("can_read" IS NULL OR ("can_read" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_item_versions_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "library_item_versions_workspace_id_item_id_fkey" FOREIGN KEY ("workspace_id", "item_id") REFERENCES "library_items" ("workspace_id", "id"),
  CONSTRAINT "library_item_versions_workspace_id_item_id_id_key" UNIQUE ("workspace_id", "item_id", "id"),
  CONSTRAINT "library_item_versions_workspace_id_item_id_revision_key" UNIQUE ("workspace_id", "item_id", "revision"),
  CONSTRAINT "library_item_versions_workspace_id_blob_key_key" UNIQUE ("workspace_id", "blob_key")
) STRICT;

CREATE TABLE "library_items" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "source_id" INTEGER NOT NULL,
  "remote_key" TEXT CHECK ("remote_key" IS NULL OR (length(CAST("remote_key" AS BLOB)) <= 2048)),
  "name" TEXT NOT NULL,
  "item_type" TEXT NOT NULL,
  "source_url" TEXT,
  "version_id" INTEGER,
  "updated_at" INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_items_item_type_check" CHECK ("item_type" IN ('markdown', 'text', 'document', 'spreadsheet', 'base', 'image', 'slides', 'site', 'file')),
  CONSTRAINT "library_items_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "library_items_workspace_id_id_version_id_fkey" FOREIGN KEY ("workspace_id", "id", "version_id") REFERENCES "library_item_versions" ("workspace_id", "item_id", "id"),
  CONSTRAINT "library_items_workspace_id_source_id_fkey" FOREIGN KEY ("workspace_id", "source_id") REFERENCES "library_sources" ("workspace_id", "id"),
  CONSTRAINT "library_items_workspace_id_source_id_id_key" UNIQUE ("workspace_id", "source_id", "id"),
  CONSTRAINT "library_items_workspace_id_source_id_remote_key_key" UNIQUE ("workspace_id", "source_id", "remote_key")
) STRICT;

CREATE TABLE "library_legacy_ids" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "resource_type" TEXT NOT NULL CHECK ("resource_type" IS NULL OR (length("resource_type") <= 16)),
  "legacy_id" TEXT NOT NULL CHECK ("legacy_id" IS NULL OR (length("legacy_id") <= 36)),
  "resource_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_legacy_ids_resource_type_check" CHECK ("resource_type" IN ('source', 'space', 'item', 'version')),
  CONSTRAINT "library_legacy_ids_business_key" UNIQUE ("workspace_id", "resource_type", "legacy_id"),
  CONSTRAINT "library_legacy_ids_resource_key" UNIQUE ("workspace_id", "resource_type", "resource_id"),
  CONSTRAINT "library_legacy_ids_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "library_sources" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "kind" TEXT NOT NULL CHECK ("kind" IS NULL OR (length("kind") <= 32)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_sources_kind_check" CHECK ("kind" IN ('model', 'feishu', 'bos')),
  CONSTRAINT "library_sources_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "library_sources_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id"),
  CONSTRAINT "library_sources_workspace_id_kind_key" UNIQUE ("workspace_id", "kind")
) STRICT;

CREATE TABLE "library_space_items" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "source_id" INTEGER NOT NULL,
  "space_id" INTEGER NOT NULL,
  "item_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_space_items_business_key" UNIQUE ("workspace_id", "space_id", "item_id"),
  CONSTRAINT "library_space_items_workspace_id_source_id_item_id_fkey" FOREIGN KEY ("workspace_id", "source_id", "item_id") REFERENCES "library_items" ("workspace_id", "source_id", "id"),
  CONSTRAINT "library_space_items_workspace_id_source_id_space_id_fkey" FOREIGN KEY ("workspace_id", "source_id", "space_id") REFERENCES "library_spaces" ("workspace_id", "source_id", "id")
) STRICT;

CREATE TABLE "library_space_memberships" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "space_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "role" TEXT NOT NULL,
  "active" INTEGER NOT NULL DEFAULT 1 CHECK ("active" IS NULL OR ("active" IN (0, 1))),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_space_memberships_business_key" UNIQUE ("workspace_id", "space_id", "user_id"),
  CONSTRAINT "library_space_memberships_role_check" CHECK ("role" IN ('owner', 'member')),
  CONSTRAINT "library_space_memberships_workspace_id_space_id_fkey" FOREIGN KEY ("workspace_id", "space_id") REFERENCES "library_spaces" ("workspace_id", "id"),
  CONSTRAINT "library_space_memberships_workspace_id_user_id_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "library_spaces" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "source_id" INTEGER NOT NULL,
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 100)),
  "name_key" TEXT NOT NULL CHECK ("name_key" IS NULL OR (length("name_key") <= 256)),
  "overview_markdown" TEXT NOT NULL DEFAULT '',
  "overview_revision" INTEGER NOT NULL DEFAULT 0,
  "overview_edited_at" INTEGER,
  "overview_edited_by" TEXT CHECK ("overview_edited_by" IS NULL OR (length("overview_edited_by") <= 128)),
  "archived_at" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "library_spaces_overview_revision_check" CHECK ("overview_revision" >= 0),
  CONSTRAINT "library_spaces_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "library_spaces_workspace_id_overview_edited_by_fkey" FOREIGN KEY ("workspace_id", "overview_edited_by") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "library_spaces_workspace_id_source_id_fkey" FOREIGN KEY ("workspace_id", "source_id") REFERENCES "library_sources" ("workspace_id", "id"),
  CONSTRAINT "library_spaces_workspace_id_source_id_id_key" UNIQUE ("workspace_id", "source_id", "id")
) STRICT;

CREATE TABLE "project_catalog_items" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "project_id" INTEGER NOT NULL,
  "item_id" INTEGER NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "project_catalog_items_business_key" UNIQUE ("workspace_id", "project_id", "item_id"),
  CONSTRAINT "project_catalog_items_workspace_id_item_id_fkey" FOREIGN KEY ("workspace_id", "item_id") REFERENCES "library_items" ("workspace_id", "id"),
  CONSTRAINT "project_catalog_items_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id")
) STRICT;

CREATE TABLE "project_library_files" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "project_id" INTEGER NOT NULL,
  "source_name" TEXT NOT NULL CHECK ("source_name" IS NULL OR (length("source_name") <= 255)),
  "source_version" TEXT NOT NULL,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "project_library_files_business_key" UNIQUE ("workspace_id", "project_id", "source_name"),
  CONSTRAINT "project_library_files_workspace_id_project_id_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id")
) STRICT;

CREATE TABLE "project_pins" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "project_id" INTEGER NOT NULL,
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "project_pins_business_key" UNIQUE ("workspace_id", "project_id", "user_id"),
  CONSTRAINT "project_pins_project_owner_fkey" FOREIGN KEY ("workspace_id", "project_id", "user_id") REFERENCES "projects" ("workspace_id", "id", "owner_user_id")
) STRICT;

CREATE TABLE "projects" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "owner_user_id" TEXT NOT NULL CHECK ("owner_user_id" IS NULL OR (length("owner_user_id") <= 128)),
  "name" TEXT NOT NULL,
  "icon" TEXT,
  "description" TEXT NOT NULL DEFAULT '',
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "directory_owner_id" TEXT CHECK ("directory_owner_id" IS NULL OR (length("directory_owner_id") <= 128)),
  "directory_name_key" TEXT CHECK ("directory_name_key" IS NULL OR (length("directory_name_key") <= 256)),
  "personal_owner_id" TEXT CHECK ("personal_owner_id" IS NULL OR (length("personal_owner_id") <= 128)),
  "removed_at" INTEGER,
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "projects_directory_owner_id_directory_name_key_key" UNIQUE ("directory_owner_id", "directory_name_key"),
  CONSTRAINT "projects_directory_owner_id_fkey" FOREIGN KEY ("directory_owner_id") REFERENCES "users" ("user_id"),
  CONSTRAINT "projects_workspace_id_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "projects_workspace_id_id_owner_user_id_key" UNIQUE ("workspace_id", "id", "owner_user_id"),
  CONSTRAINT "projects_workspace_owner_fkey" FOREIGN KEY ("workspace_id", "owner_user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "projects_workspace_id_personal_owner_id_key" UNIQUE ("workspace_id", "personal_owner_id"),
  CONSTRAINT "projects_workspace_id_personal_owner_id_fkey" FOREIGN KEY ("workspace_id", "personal_owner_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "projects_personal_active_check" CHECK ("personal_owner_id" IS NULL OR "removed_at" IS NULL),
  CONSTRAINT "projects_personal_owner_check" CHECK ("personal_owner_id" IS NULL OR "personal_owner_id" = "owner_user_id"),
  CONSTRAINT "projects_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id")
) STRICT;

CREATE TABLE "market_sources" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "source_code" TEXT NOT NULL CHECK ("source_code" IS NULL OR (length("source_code") <= 64)),
  "kind" TEXT NOT NULL DEFAULT 'plugin' CHECK ("kind" IS NULL OR (length("kind") <= 16)),
  "source_type" TEXT NOT NULL DEFAULT 'repository' CHECK ("source_type" IS NULL OR (length("source_type") <= 16)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 80)),
  "name_key" TEXT NOT NULL CHECK ("name_key" IS NULL OR (length(CAST("name_key" AS BLOB)) <= 256)),
  "git_provider" TEXT CHECK ("git_provider" IS NULL OR (length("git_provider") <= 16)),
  "repo_url" TEXT CHECK ("repo_url" IS NULL OR (length("repo_url") <= 1024)),
  "default_branch" TEXT CHECK ("default_branch" IS NULL OR (length("default_branch") <= 255)),
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "market_sources_code_key" UNIQUE ("source_code"),
  CONSTRAINT "market_source_item_identity" UNIQUE ("workspace_id", "source_code", "kind", "source_type"),
  CONSTRAINT "market_sources_business_key" UNIQUE ("workspace_id", "source_code"),
  CONSTRAINT "market_sources_name_key" UNIQUE ("workspace_id", "name_key"),
  CONSTRAINT "market_sources_workspace_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id"),
  CONSTRAINT "market_sources_code_check" CHECK (("source_code" GLOB '[a-z]*' AND "source_code" NOT GLOB '*[^a-z0-9-]*'
        AND "source_code" NOT GLOB '*--*' AND "source_code" NOT GLOB '*-' AND instr("source_code", char(0)) = 0)),
  CONSTRAINT "market_sources_kind_check" CHECK ("kind" IN ('plugin', 'skill')),
  CONSTRAINT "market_sources_type_check" CHECK ("source_type" IN ('official', 'repository')),
  CONSTRAINT "market_sources_repository_check" CHECK ("source_type" <> 'repository' OR ("git_provider" IS NOT NULL AND "repo_url" IS NOT NULL AND "default_branch" IS NOT NULL)),
  CONSTRAINT "market_sources_provider_check" CHECK ("git_provider" IN ('github', 'gitlab')),
  CONSTRAINT "market_sources_sort_order_check" CHECK ("sort_order" >= 0)
) STRICT;

CREATE TABLE "market_items" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "source_code" TEXT NOT NULL CHECK ("source_code" IS NULL OR (length("source_code") <= 64)),
  "kind" TEXT NOT NULL CHECK ("kind" IS NULL OR (length("kind") <= 16)),
  "source_type" TEXT NOT NULL DEFAULT 'repository' CHECK ("source_type" IS NULL OR (length("source_type") <= 16)),
  "skill_id" TEXT CHECK ("skill_id" IS NULL OR (length("skill_id") <= 64)),
  "request_id" TEXT CHECK ("request_id" IS NULL OR (length("request_id") <= 128)),
  "title" TEXT NOT NULL CHECK ("title" IS NULL OR (length("title") <= 80)),
  "summary" TEXT NOT NULL CHECK ("summary" IS NULL OR (length("summary") <= 500)),
  "icon_url" TEXT CHECK ("icon_url" IS NULL OR (length("icon_url") <= 2048)),
  "author_name" TEXT CHECK ("author_name" IS NULL OR (length("author_name") <= 128)),
  "author_avatar_url" TEXT CHECK ("author_avatar_url" IS NULL OR (length("author_avatar_url") <= 2048)),
  "category" TEXT CHECK ("category" IS NULL OR (length("category") <= 64)),
  "category_key" TEXT CHECK ("category_key" IS NULL OR (length(CAST("category_key" AS BLOB)) <= 256)),
  "tags" TEXT NOT NULL CHECK ("tags" IS NULL OR (CASE WHEN json_valid("tags") THEN json_type("tags") = 'array' ELSE 0 END)),
  "repo_path" TEXT DEFAULT '' CHECK ("repo_path" IS NULL OR (length(CAST("repo_path" AS BLOB)) <= 1024)),
  "repo_path_type" TEXT DEFAULT 'directory' CHECK ("repo_path_type" IS NULL OR (length("repo_path_type") <= 16)),
  "repo_ref_type" TEXT CHECK ("repo_ref_type" IS NULL OR (length("repo_ref_type") <= 16)),
  "openai_seed_path" TEXT CHECK ("openai_seed_path" IS NULL OR (length(CAST("openai_seed_path" AS BLOB)) <= 1024)),
  "repo_ref" TEXT CHECK ("repo_ref" IS NULL OR (length("repo_ref") <= 255)),
  "status" TEXT NOT NULL DEFAULT 'draft' CHECK ("status" IS NULL OR (length("status") <= 16)),
  "published_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "market_items_workspace_id_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "market_items_openai_seed_path_key" UNIQUE ("workspace_id", "openai_seed_path"),
  CONSTRAINT "market_items_repo_path_key" UNIQUE ("workspace_id", "source_code", "kind", "repo_path"),
  CONSTRAINT "market_items_typed_source_fkey" FOREIGN KEY ("workspace_id", "source_code", "kind", "source_type") REFERENCES "market_sources" ("workspace_id", "source_code", "kind", "source_type"),
  CONSTRAINT "market_items_official_skill_key" UNIQUE ("workspace_id", "skill_id"),
  CONSTRAINT "market_items_skill_fkey" FOREIGN KEY ("workspace_id", "skill_id") REFERENCES "managed_skills" ("workspace_id", "skill_id"),
  CONSTRAINT "market_items_publication_fkey" FOREIGN KEY ("skill_id", "request_id") REFERENCES "managed_skill_market_publications" ("skill_id", "request_id"),
  CONSTRAINT "market_items_source_shape_check" CHECK (("source_type" = 'repository' AND "skill_id" IS NULL AND "request_id" IS NULL AND "repo_path" IS NOT NULL AND "repo_path_type" IS NOT NULL) OR ("source_type" = 'official' AND "kind" = 'skill' AND "skill_id" IS NOT NULL AND "request_id" IS NOT NULL AND "repo_path" IS NULL AND "repo_path_type" IS NULL AND "repo_ref_type" IS NULL AND "repo_ref" IS NULL AND "status" IN ('published','unlisted'))),
  CONSTRAINT "market_items_kind_check" CHECK ("kind" IN ('plugin', 'skill')),
  CONSTRAINT "market_items_category_pair_check" CHECK (("category" IS NULL) = ("category_key" IS NULL)),
  CONSTRAINT "market_items_repository_path_check" CHECK ("repo_path_type" IN ('directory', 'file') AND ("repo_path" <> '' OR "repo_path_type" = 'directory')),
  CONSTRAINT "market_items_repo_ref_check" CHECK (("repo_ref_type" IS NULL) = ("repo_ref" IS NULL) AND ("repo_ref_type" IS NULL OR "repo_ref_type" IN ('branch', 'tag', 'commit'))),
  CONSTRAINT "market_items_status_check" CHECK ("status" IN ('draft', 'published', 'unlisted') AND ("status" = 'draft') = ("published_at" IS NULL))
) STRICT;

CREATE TABLE "market_item_legacy_ids" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "legacy_id" TEXT NOT NULL CHECK ("legacy_id" IS NULL OR (length("legacy_id") <= 36)),
  "item_id" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "market_item_legacy_id_key" UNIQUE ("workspace_id", "legacy_id"),
  CONSTRAINT "market_item_legacy_item_key" UNIQUE ("workspace_id", "item_id"),
  CONSTRAINT "market_item_legacy_item_fkey" FOREIGN KEY ("workspace_id", "item_id") REFERENCES "market_items" ("workspace_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "repository_skill_snapshots" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "item_id" INTEGER NOT NULL,
  "commit_sha" TEXT NOT NULL CHECK ("commit_sha" IS NULL OR (length("commit_sha") <= 64)),
  "source_code" TEXT NOT NULL CHECK ("source_code" IS NULL OR (length("source_code") <= 64)),
  "source_name" TEXT NOT NULL CHECK ("source_name" IS NULL OR (length("source_name") <= 80)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 80)),
  "summary" TEXT NOT NULL CHECK ("summary" IS NULL OR (length("summary") <= 500)),
  "author_name" TEXT CHECK ("author_name" IS NULL OR (length("author_name") <= 128)),
  "sources" TEXT NOT NULL CHECK ("sources" IS NULL OR (json_valid("sources"))),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "repo_skill_snapshot_revision_key" UNIQUE ("workspace_id", "item_id", "commit_sha"),
  CONSTRAINT "repo_skill_snapshot_commit_check" CHECK (length("commit_sha") IN (40, 64)),
  CONSTRAINT "repo_skill_snapshot_item_fkey" FOREIGN KEY ("workspace_id", "item_id") REFERENCES "market_items" ("workspace_id", "id")
) STRICT;

CREATE TABLE "skill_market_categories" (
  "id" INTEGER PRIMARY KEY,
  "category_id" TEXT NOT NULL CHECK ("category_id" IS NULL OR (length("category_id") <= 128)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 64)),
  "name_key" TEXT NOT NULL CHECK ("name_key" IS NULL OR (length(CAST("name_key" AS BLOB)) <= 256)),
  "sort_order" INTEGER NOT NULL,
  "enabled" INTEGER NOT NULL CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "skill_market_categories_code_key" UNIQUE ("category_id"),
  CONSTRAINT "skill_market_categories_name_key" UNIQUE ("name_key"),
  CONSTRAINT "skill_market_categories_code_check" CHECK (("category_id" GLOB '[a-z0-9]*' AND "category_id" NOT GLOB '*[^a-z0-9-]*'
        AND "category_id" NOT GLOB '*--*' AND "category_id" NOT GLOB '*-' AND instr("category_id", char(0)) = 0)),
  CONSTRAINT "skill_market_categories_names_check" CHECK (length(trim("name")) > 0 AND length(trim("name_key")) > 0),
  CONSTRAINT "skill_market_categories_sort_check" CHECK ("sort_order" >= 0)
) STRICT;

CREATE TABLE "managed_skill_spaces" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "user_path" TEXT NOT NULL CHECK ("user_path" IS NULL OR (length("user_path") <= 384)),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_skill_spaces_member_key" UNIQUE ("workspace_id", "user_id"),
  CONSTRAINT "managed_skill_spaces_path_key" UNIQUE ("user_path"),
  CONSTRAINT "managed_skill_spaces_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id")
) STRICT;

CREATE TABLE "managed_skills" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "skill_id" TEXT NOT NULL CHECK ("skill_id" IS NULL OR (length("skill_id") <= 64)),
  "owner_user_id" TEXT NOT NULL CHECK ("owner_user_id" IS NULL OR (length("owner_user_id") <= 128)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 80)),
  "summary" TEXT NOT NULL CHECK ("summary" IS NULL OR (length("summary") <= 500)),
  "icon" TEXT CHECK ("icon" IS NULL OR (length("icon") <= 64)),
  "archived_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_skills_code_key" UNIQUE ("skill_id"),
  CONSTRAINT "managed_skills_workspace_code_key" UNIQUE ("workspace_id", "skill_id"),
  CONSTRAINT "managed_skills_space_fkey" FOREIGN KEY ("workspace_id", "owner_user_id") REFERENCES "managed_skill_spaces" ("workspace_id", "user_id"),
  CONSTRAINT "managed_skills_code_check" CHECK (("skill_id" GLOB '[a-z0-9]*' AND "skill_id" NOT GLOB '*[^a-z0-9-]*'
        AND "skill_id" NOT GLOB '*--*' AND "skill_id" NOT GLOB '*-' AND instr("skill_id", char(0)) = 0))
) STRICT;

CREATE TABLE "managed_skill_installable_versions" (
  "id" INTEGER PRIMARY KEY,
  "skill_id" TEXT NOT NULL CHECK ("skill_id" IS NULL OR (length("skill_id") <= 64)),
  "version_number" INTEGER NOT NULL,
  "draft_commit" TEXT NOT NULL CHECK ("draft_commit" IS NULL OR (length("draft_commit") <= 64)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 80)),
  "summary" TEXT NOT NULL CHECK ("summary" IS NULL OR (length("summary") <= 500)),
  "icon" TEXT CHECK ("icon" IS NULL OR (length("icon") <= 64)),
  "scenario" TEXT NOT NULL CHECK ("scenario" IS NULL OR (length("scenario") <= 1000)),
  "trial_result" TEXT NOT NULL CHECK ("trial_result" IS NULL OR (length("trial_result") <= 2000)),
  "confirmed_by" TEXT NOT NULL CHECK ("confirmed_by" IS NULL OR (length("confirmed_by") <= 128)),
  "confirmed_at" INTEGER NOT NULL,
  "first_installed_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_skill_versions_number_key" UNIQUE ("skill_id", "version_number"),
  CONSTRAINT "managed_skill_versions_skill_fkey" FOREIGN KEY ("skill_id") REFERENCES "managed_skills" ("skill_id"),
  CONSTRAINT "managed_skill_versions_number_check" CHECK ("version_number" > 0),
  CONSTRAINT "managed_skill_versions_commit_check" CHECK ((length("draft_commit") = 40 OR length("draft_commit") = 64))
) STRICT;

CREATE TABLE "managed_skill_market_publications" (
  "id" INTEGER PRIMARY KEY,
  "skill_id" TEXT NOT NULL CHECK ("skill_id" IS NULL OR (length("skill_id") <= 64)),
  "request_id" TEXT NOT NULL CHECK ("request_id" IS NULL OR (length("request_id") <= 128)),
  "version_number" INTEGER NOT NULL,
  "market_commit" TEXT NOT NULL CHECK ("market_commit" IS NULL OR (length("market_commit") <= 64)),
  "category_id" TEXT NOT NULL CHECK ("category_id" IS NULL OR (length("category_id") <= 128)),
  "category" TEXT NOT NULL CHECK ("category" IS NULL OR (length("category") <= 64)),
  "category_key" TEXT NOT NULL CHECK ("category_key" IS NULL OR (length(CAST("category_key" AS BLOB)) <= 256)),
  "published_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_skill_releases_request_key" UNIQUE ("skill_id", "request_id"),
  CONSTRAINT "managed_skill_releases_category_fkey" FOREIGN KEY ("category_id") REFERENCES "skill_market_categories" ("category_id"),
  CONSTRAINT "managed_skill_releases_version_fkey" FOREIGN KEY ("skill_id", "version_number") REFERENCES "managed_skill_installable_versions" ("skill_id", "version_number"),
  CONSTRAINT "managed_skill_releases_commit_check" CHECK ((length("market_commit") = 40 OR length("market_commit") = 64))
) STRICT;

CREATE TABLE "managed_skill_installations" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "scope_type" TEXT NOT NULL CHECK ("scope_type" IS NULL OR (length("scope_type") <= 16)),
  "user_id" TEXT CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "project_id" INTEGER,
  "skill_id" TEXT CHECK ("skill_id" IS NULL OR (length("skill_id") <= 64)),
  "repository_item_id" INTEGER,
  "version_number" INTEGER,
  "source" TEXT NOT NULL CHECK ("source" IS NULL OR (length("source") <= 16)),
  "source_commit" TEXT CHECK ("source_commit" IS NULL OR (length("source_commit") <= 64)),
  "release_request_id" TEXT CHECK ("release_request_id" IS NULL OR (length("release_request_id") <= 128)),
  "installed_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "skill_install_user_key" UNIQUE ("workspace_id", "user_id", "skill_id"),
  CONSTRAINT "skill_install_project_key" UNIQUE ("workspace_id", "project_id", "skill_id"),
  CONSTRAINT "skill_install_repo_user_key" UNIQUE ("workspace_id", "user_id", "repository_item_id"),
  CONSTRAINT "skill_install_repo_project_key" UNIQUE ("workspace_id", "project_id", "repository_item_id"),
  CONSTRAINT "skill_install_snapshot_fkey" FOREIGN KEY ("workspace_id", "repository_item_id", "source_commit") REFERENCES "repository_skill_snapshots" ("workspace_id", "item_id", "commit_sha"),
  CONSTRAINT "skill_install_identity_check" CHECK (("source" = 'repository' AND "skill_id" IS NULL AND "repository_item_id" IS NOT NULL) OR ("source" <> 'repository' AND "skill_id" IS NOT NULL AND "repository_item_id" IS NULL)),
  CONSTRAINT "skill_install_scope_check" CHECK (("scope_type" = 'user' AND "user_id" IS NOT NULL AND "project_id" IS NULL AND "workspace_id" IS NOT NULL) OR ("scope_type" = 'project' AND "user_id" IS NULL AND "project_id" IS NOT NULL AND "workspace_id" IS NOT NULL) OR ("scope_type" = 'system' AND "workspace_id" IS NULL AND "user_id" IS NULL AND "project_id" IS NULL)),
  CONSTRAINT "skill_install_project_fkey" FOREIGN KEY ("workspace_id", "project_id") REFERENCES "projects" ("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "skill_install_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "skill_install_skill_fkey" FOREIGN KEY ("workspace_id", "skill_id") REFERENCES "managed_skills" ("workspace_id", "skill_id"),
  CONSTRAINT "skill_install_version_fkey" FOREIGN KEY ("skill_id", "version_number") REFERENCES "managed_skill_installable_versions" ("skill_id", "version_number"),
  CONSTRAINT "skill_install_release_fkey" FOREIGN KEY ("skill_id", "release_request_id") REFERENCES "managed_skill_market_publications" ("skill_id", "request_id"),
  CONSTRAINT "skill_install_source_check" CHECK (("scope_type" = 'system' AND "source" = 'system' AND "release_request_id" IS NULL) OR ("scope_type" <> 'system' AND (("source" IN ('mine', 'repository') AND "release_request_id" IS NULL) OR ("source" = 'market' AND "release_request_id" IS NOT NULL)))),
  CONSTRAINT "skill_install_commit_check" CHECK (("scope_type" = 'system' AND "source_commit" IS NULL AND "version_number" IS NULL) OR ("scope_type" <> 'system' AND (("source" = 'repository' AND "version_number" IS NULL) OR ("source" <> 'repository' AND "version_number" IS NOT NULL)) AND "source_commit" IS NOT NULL AND length("source_commit") IN (40, 64)))
) STRICT;

CREATE TABLE "managed_plugins" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "plugin_id" TEXT NOT NULL CHECK ("plugin_id" IS NULL OR (length("plugin_id") <= 64)),
  "owner_user_id" TEXT NOT NULL CHECK ("owner_user_id" IS NULL OR (length("owner_user_id") <= 128)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 80)),
  "summary" TEXT NOT NULL CHECK ("summary" IS NULL OR (length("summary") <= 500)),
  "icon" TEXT CHECK ("icon" IS NULL OR (length("icon") <= 64)),
  "archived_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_plugins_code_key" UNIQUE ("plugin_id"),
  CONSTRAINT "managed_plugins_workspace_code_key" UNIQUE ("workspace_id", "plugin_id"),
  CONSTRAINT "managed_plugins_space_fkey" FOREIGN KEY ("workspace_id", "owner_user_id") REFERENCES "managed_skill_spaces" ("workspace_id", "user_id"),
  CONSTRAINT "managed_plugins_code_check" CHECK (("plugin_id" GLOB '[a-z0-9]*' AND "plugin_id" NOT GLOB '*[^a-z0-9-]*'
        AND "plugin_id" NOT GLOB '*--*' AND "plugin_id" NOT GLOB '*-' AND instr("plugin_id", char(0)) = 0))
) STRICT;

CREATE TABLE "managed_plugin_versions" (
  "id" INTEGER PRIMARY KEY,
  "plugin_id" TEXT NOT NULL CHECK ("plugin_id" IS NULL OR (length("plugin_id") <= 64)),
  "version_number" INTEGER NOT NULL,
  "draft_commit" TEXT NOT NULL CHECK ("draft_commit" IS NULL OR (length("draft_commit") <= 64)),
  "package_version" TEXT NOT NULL CHECK ("package_version" IS NULL OR (length("package_version") <= 64)),
  "package_digest" TEXT NOT NULL CHECK ("package_digest" IS NULL OR (length("package_digest") <= 64)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 80)),
  "summary" TEXT NOT NULL CHECK ("summary" IS NULL OR (length("summary") <= 500)),
  "icon" TEXT CHECK ("icon" IS NULL OR (length("icon") <= 64)),
  "scenario" TEXT NOT NULL CHECK ("scenario" IS NULL OR (length("scenario") <= 1000)),
  "trial_result" TEXT NOT NULL CHECK ("trial_result" IS NULL OR (length("trial_result") <= 2000)),
  "confirmed_by" TEXT NOT NULL CHECK ("confirmed_by" IS NULL OR (length("confirmed_by") <= 128)),
  "confirmed_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_plugin_versions_number_key" UNIQUE ("plugin_id", "version_number"),
  CONSTRAINT "managed_plugin_versions_package_key" UNIQUE ("plugin_id", "package_version"),
  CONSTRAINT "managed_plugin_versions_digest_check" CHECK (length("package_digest") = 64),
  CONSTRAINT "managed_plugin_versions_plugin_fkey" FOREIGN KEY ("plugin_id") REFERENCES "managed_plugins" ("plugin_id"),
  CONSTRAINT "managed_plugin_versions_number_check" CHECK ("version_number" > 0),
  CONSTRAINT "managed_plugin_versions_commit_check" CHECK ((length("draft_commit") = 40 OR length("draft_commit") = 64))
) STRICT;

CREATE TABLE "managed_plugin_releases" (
  "id" INTEGER PRIMARY KEY,
  "plugin_id" TEXT NOT NULL CHECK ("plugin_id" IS NULL OR (length("plugin_id") <= 64)),
  "request_id" TEXT NOT NULL CHECK ("request_id" IS NULL OR (length("request_id") <= 128)),
  "version_number" INTEGER NOT NULL,
  "market_commit" TEXT NOT NULL CHECK ("market_commit" IS NULL OR (length("market_commit") <= 64)),
  "category" TEXT NOT NULL CHECK ("category" IS NULL OR (length("category") <= 64)),
  "category_key" TEXT NOT NULL CHECK ("category_key" IS NULL OR (length(CAST("category_key" AS BLOB)) <= 256)),
  "published_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_plugin_releases_request_key" UNIQUE ("plugin_id", "request_id"),
  CONSTRAINT "managed_plugin_releases_version_fkey" FOREIGN KEY ("plugin_id", "version_number") REFERENCES "managed_plugin_versions" ("plugin_id", "version_number"),
  CONSTRAINT "managed_plugin_releases_commit_check" CHECK ((length("market_commit") = 40 OR length("market_commit") = 64))
) STRICT;

CREATE TABLE "managed_plugin_listings" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "plugin_id" TEXT NOT NULL CHECK ("plugin_id" IS NULL OR (length("plugin_id") <= 64)),
  "request_id" TEXT NOT NULL CHECK ("request_id" IS NULL OR (length("request_id") <= 128)),
  "enabled" INTEGER NOT NULL CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "published_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_plugin_listings_plugin_key" UNIQUE ("plugin_id"),
  CONSTRAINT "managed_plugin_listings_plugin_fkey" FOREIGN KEY ("workspace_id", "plugin_id") REFERENCES "managed_plugins" ("workspace_id", "plugin_id"),
  CONSTRAINT "managed_plugin_listings_release_fkey" FOREIGN KEY ("plugin_id", "request_id") REFERENCES "managed_plugin_releases" ("plugin_id", "request_id")
) STRICT;

CREATE TABLE "managed_plugin_installations" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "plugin_id" TEXT NOT NULL CHECK ("plugin_id" IS NULL OR (length("plugin_id") <= 64)),
  "version_number" INTEGER NOT NULL,
  "source" TEXT NOT NULL CHECK ("source" IS NULL OR (length("source") <= 16)),
  "source_commit" TEXT NOT NULL CHECK ("source_commit" IS NULL OR (length("source_commit") <= 64)),
  "release_request_id" TEXT CHECK ("release_request_id" IS NULL OR (length("release_request_id") <= 128)),
  "installed_at" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "managed_plugin_installations_user_key" UNIQUE ("workspace_id", "user_id", "plugin_id"),
  CONSTRAINT "managed_plugin_installations_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "managed_plugin_installations_plugin_fkey" FOREIGN KEY ("workspace_id", "plugin_id") REFERENCES "managed_plugins" ("workspace_id", "plugin_id"),
  CONSTRAINT "managed_plugin_installations_version_fkey" FOREIGN KEY ("plugin_id", "version_number") REFERENCES "managed_plugin_versions" ("plugin_id", "version_number"),
  CONSTRAINT "managed_plugin_installations_release_fkey" FOREIGN KEY ("plugin_id", "release_request_id") REFERENCES "managed_plugin_releases" ("plugin_id", "request_id"),
  CONSTRAINT "managed_plugin_installations_source_check" CHECK (("source" = 'mine' AND "release_request_id" IS NULL) OR ("source" = 'market' AND "release_request_id" IS NOT NULL)),
  CONSTRAINT "managed_plugin_installations_commit_check" CHECK ((length("source_commit") = 40 OR length("source_commit") = 64))
) STRICT;

CREATE TABLE "home_work_items" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "kind" TEXT NOT NULL CHECK ("kind" IS NULL OR (length("kind") <= 16)),
  "title" TEXT NOT NULL CHECK ("title" IS NULL OR (length("title") <= 200)),
  "summary" TEXT CHECK ("summary" IS NULL OR (length("summary") <= 2000)),
  "source_label" TEXT CHECK ("source_label" IS NULL OR (length("source_label") <= 120)),
  "reference_code" TEXT CHECK ("reference_code" IS NULL OR (length("reference_code") <= 120)),
  "task" TEXT CHECK ("task" IS NULL OR (length("task") <= 200)),
  "due_date" TEXT CHECK ("due_date" IS NULL OR (length("due_date") <= 10)),
  "completion_note" TEXT CHECK ("completion_note" IS NULL OR (length("completion_note") <= 2000)),
  "completed_at" INTEGER,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "home_work_items_owner_key" UNIQUE ("workspace_id", "user_id", "id"),
  CONSTRAINT "home_work_items_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id"),
  CONSTRAINT "home_work_items_kind_check" CHECK ("kind" IN ('issue','work-order','verification')),
  CONSTRAINT "home_work_items_task_check" CHECK ("due_date" IS NULL OR "task" IS NOT NULL),
  CONSTRAINT "home_work_items_completion_check" CHECK (("completed_at" IS NULL AND "completion_note" IS NULL) OR ("completed_at" IS NOT NULL AND "completion_note" IS NOT NULL AND "task" IS NOT NULL))
) STRICT;

CREATE TABLE "home_work_item_legacy_ids" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "legacy_id" TEXT NOT NULL CHECK ("legacy_id" IS NULL OR (length("legacy_id") <= 36)),
  "work_item_id" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "home_work_item_legacy_ids_key" UNIQUE ("workspace_id", "user_id", "legacy_id"),
  CONSTRAINT "home_work_item_legacy_ids_work_item_key" UNIQUE ("workspace_id", "user_id", "work_item_id"),
  CONSTRAINT "home_work_item_legacy_ids_work_item_fkey" FOREIGN KEY ("workspace_id", "user_id", "work_item_id") REFERENCES "home_work_items" ("workspace_id", "user_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "business_dashboard_folders" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 120)),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "business_dashboard_folders_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "business_dashboard_folders_workspace_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces" ("workspace_id")
) STRICT;

CREATE TABLE "business_dashboard_reports" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "folder_id" INTEGER NOT NULL,
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 120)),
  "embed_url" TEXT NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "business_dashboard_reports_key" UNIQUE ("workspace_id", "id"),
  CONSTRAINT "business_dashboard_reports_folder_fkey" FOREIGN KEY ("workspace_id", "folder_id") REFERENCES "business_dashboard_folders" ("workspace_id", "id")
) STRICT;

CREATE TABLE "business_dashboard_pins" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "user_id" TEXT NOT NULL CHECK ("user_id" IS NULL OR (length("user_id") <= 128)),
  "report_id" INTEGER NOT NULL,
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "business_dashboard_pins_key" UNIQUE ("workspace_id", "user_id", "report_id"),
  CONSTRAINT "business_dashboard_pins_member_fkey" FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_memberships" ("workspace_id", "user_id") ON DELETE CASCADE,
  CONSTRAINT "business_dashboard_pins_report_fkey" FOREIGN KEY ("workspace_id", "report_id") REFERENCES "business_dashboard_reports" ("workspace_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "business_dashboard_legacy_ids" (
  "id" INTEGER PRIMARY KEY,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "resource_type" TEXT NOT NULL CHECK ("resource_type" IS NULL OR (length("resource_type") <= 16)),
  "legacy_id" TEXT NOT NULL CHECK ("legacy_id" IS NULL OR (length("legacy_id") <= 36)),
  "folder_id" INTEGER,
  "report_id" INTEGER,
  "created_at" INTEGER DEFAULT (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)),
  "updated_at" INTEGER,
  "created_by_user_id" TEXT CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "business_dashboard_legacy_ids_type_check" CHECK (("resource_type" = 'folder' AND "folder_id" IS NOT NULL AND "report_id" IS NULL) OR ("resource_type" = 'report' AND "folder_id" IS NULL AND "report_id" IS NOT NULL)),
  CONSTRAINT "business_dashboard_legacy_ids_key" UNIQUE ("workspace_id", "resource_type", "legacy_id"),
  CONSTRAINT "business_dashboard_legacy_ids_folder_key" UNIQUE ("workspace_id", "folder_id"),
  CONSTRAINT "business_dashboard_legacy_ids_report_key" UNIQUE ("workspace_id", "report_id"),
  CONSTRAINT "business_dashboard_legacy_ids_folder_fkey" FOREIGN KEY ("workspace_id", "folder_id") REFERENCES "business_dashboard_folders" ("workspace_id", "id") ON DELETE CASCADE,
  CONSTRAINT "business_dashboard_legacy_ids_report_fkey" FOREIGN KEY ("workspace_id", "report_id") REFERENCES "business_dashboard_reports" ("workspace_id", "id") ON DELETE CASCADE
) STRICT;

CREATE TABLE "data_dictionary_types" (
  "id" INTEGER PRIMARY KEY,
  "code" TEXT NOT NULL CHECK ("code" IS NULL OR (length(CAST("code" AS BLOB)) <= 64)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 100)),
  "structure" TEXT NOT NULL CHECK ("structure" IS NULL OR (length("structure") <= 16)),
  "description" TEXT CHECK ("description" IS NULL OR (length("description") <= 1000)),
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "icon" TEXT CHECK ("icon" IS NULL OR (length("icon") <= 32)),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "data_dictionary_types_code_key" UNIQUE ("code"),
  CONSTRAINT "data_dictionary_types_structure_check" CHECK ("structure" IN ('flat', 'two_level')),
  CONSTRAINT "data_dictionary_types_name_check" CHECK (length(trim("name")) > 0 AND length("code") > 0)
) STRICT;

CREATE TABLE "data_dictionary_values" (
  "id" INTEGER PRIMARY KEY,
  "type_id" INTEGER NOT NULL,
  "parent_id" INTEGER,
  "code" TEXT NOT NULL CHECK ("code" IS NULL OR (length(CAST("code" AS BLOB)) <= 64)),
  "name" TEXT NOT NULL CHECK ("name" IS NULL OR (length("name") <= 100)),
  "value_json" TEXT CHECK ("value_json" IS NULL OR (json_valid("value_json"))),
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "enabled" INTEGER NOT NULL DEFAULT 1 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "data_dictionary_values_code_key" UNIQUE ("type_id", "code"),
  CONSTRAINT "data_dictionary_values_type_id_key" UNIQUE ("type_id", "id"),
  CONSTRAINT "data_dictionary_values_type_fkey" FOREIGN KEY ("type_id") REFERENCES "data_dictionary_types" ("id"),
  CONSTRAINT "data_dictionary_values_parent_fkey" FOREIGN KEY ("type_id", "parent_id") REFERENCES "data_dictionary_values" ("type_id", "id"),
  CONSTRAINT "data_dictionary_values_name_check" CHECK (length(trim("name")) > 0 AND length("code") > 0),
  CONSTRAINT "data_dictionary_values_sort_check" CHECK ("sort_order" >= 0)
) STRICT;

CREATE TABLE "skill_install_git_operations" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "workspace_id" TEXT NOT NULL CHECK ("workspace_id" IS NULL OR (length("workspace_id") <= 128)),
  "owner_user_id" TEXT NOT NULL CHECK ("owner_user_id" IS NULL OR (length("owner_user_id") <= 128)),
  "scope_type" TEXT NOT NULL CHECK ("scope_type" IS NULL OR (length("scope_type") <= 16)),
  "scope_id" TEXT NOT NULL CHECK ("scope_id" IS NULL OR (length("scope_id") <= 128)),
  "skill_key" TEXT NOT NULL CHECK ("skill_key" IS NULL OR (length("skill_key") <= 64)),
  "kind" TEXT NOT NULL CHECK ("kind" IS NULL OR (length("kind") <= 16)),
  "source" TEXT NOT NULL CHECK ("source" IS NULL OR (length("source") <= 16)),
  "source_commit" TEXT CHECK ("source_commit" IS NULL OR (length("source_commit") <= 64)),
  "version_number" INTEGER,
  "release_request_id" TEXT CHECK ("release_request_id" IS NULL OR (length("release_request_id") <= 128)),
  "old_path" TEXT CHECK ("old_path" IS NULL OR (length("old_path") <= 1024)),
  "target_path" TEXT CHECK ("target_path" IS NULL OR (length("target_path") <= 1024)),
  "payload" TEXT NOT NULL CHECK ("payload" IS NULL OR (json_valid("payload"))),
  "status" TEXT NOT NULL DEFAULT 'pending' CHECK ("status" IS NULL OR (length("status") <= 16)),
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" INTEGER NOT NULL,
  "last_error" TEXT CHECK ("last_error" IS NULL OR (length("last_error") <= 500)),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "skill_install_git_scope_check" CHECK ("scope_type" IN ('user', 'project') AND ("scope_type" <> 'user' OR "owner_user_id" = "scope_id")),
  CONSTRAINT "skill_install_git_source_check" CHECK ("source" IN ('mine', 'market', 'repository')),
  CONSTRAINT "skill_install_git_kind_check" CHECK (("kind" = 'install' AND "target_path" IS NOT NULL AND "source_commit" IS NOT NULL) OR ("kind" = 'remove' AND "target_path" IS NULL) OR ("kind" = 'cleanup' AND "target_path" IS NULL AND "old_path" IS NOT NULL)),
  CONSTRAINT "skill_install_git_status_check" CHECK ("status" IN ('pending', 'complete', 'superseded') AND "attempt_count" >= 0)
) STRICT;

CREATE TABLE "server_work_directories" (
  "id" INTEGER PRIMARY KEY AUTOINCREMENT,
  "dir_type_code" TEXT NOT NULL CHECK ("dir_type_code" IS NULL OR (length(CAST("dir_type_code" AS BLOB)) <= 64)),
  "directory_path" TEXT NOT NULL CHECK ("directory_path" IS NULL OR (length("directory_path") <= 4096)),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "server_work_directories_path_check" CHECK (length(trim("directory_path")) > 0)
) STRICT;

CREATE TABLE "auth_identity_providers" (
  "id" INTEGER PRIMARY KEY,
  "provider_code" TEXT NOT NULL CHECK ("provider_code" IS NULL OR (length("provider_code") <= 64)),
  "display_name" TEXT NOT NULL CHECK ("display_name" IS NULL OR (length("display_name") <= 255)),
  "adapter_type" TEXT NOT NULL CHECK ("adapter_type" IS NULL OR (length("adapter_type") <= 64)),
  "issuer" TEXT NOT NULL CHECK ("issuer" IS NULL OR (length(CAST("issuer" AS BLOB)) <= 2048)),
  "enabled" INTEGER NOT NULL DEFAULT 0 CHECK ("enabled" IS NULL OR ("enabled" IN (0, 1))),
  "created_at" INTEGER NOT NULL,
  "updated_at" INTEGER NOT NULL,
  "created_by_user_id" TEXT NOT NULL CHECK ("created_by_user_id" IS NULL OR (length("created_by_user_id") <= 128)),
  "updated_by_user_id" TEXT NOT NULL CHECK ("updated_by_user_id" IS NULL OR (length("updated_by_user_id") <= 128)),
  CONSTRAINT "auth_identity_providers_code_key" UNIQUE ("provider_code"),
  CONSTRAINT "auth_identity_providers_issuer_key" UNIQUE ("issuer")
) STRICT;

CREATE INDEX "auth_oidc_flows_expiry" ON "auth_oidc_flows" ("expires_at");

CREATE INDEX "auth_sessions_active_user" ON "auth_sessions" ("user_id") WHERE "revoked_at" IS NULL;

CREATE INDEX "conversation_pinned" ON "conversation_user_states" ("workspace_id", "user_id", "pinned_at" DESC, "conversation_id" DESC) WHERE "pinned_at" IS NOT NULL AND "archived_at" IS NULL;

CREATE INDEX "conversation_library_space" ON "conversations" ("workspace_id", "owner_id", "library_space_id", "last_activity_at" DESC, "id" DESC) WHERE "library_space_id" IS NOT NULL;

CREATE INDEX "conversation_project" ON "conversations" ("workspace_id", "owner_id", "project_id", "last_activity_at" DESC, "id" DESC);

CREATE INDEX "conversation_recent" ON "conversations" ("workspace_id", "owner_id", "last_activity_at" DESC, "id" DESC);

CREATE INDEX "execution_jobs_expiry" ON "execution_jobs" ("lease_until", "turn_id") WHERE "state" IN ('claimed', 'dispatched');

CREATE INDEX "execution_jobs_queue" ON "execution_jobs" ("created_at", "turn_id") WHERE "state" = 'queued';

CREATE INDEX "message_library_versions" ON "message_files" ("conversation_id", "library_version_id") WHERE "library_version_id" IS NOT NULL;

CREATE INDEX "scheduled_task_runs_recent" ON "scheduled_task_runs" ("task_id", "started_at" DESC, "turn_id" DESC);

CREATE INDEX "scheduled_tasks_due" ON "scheduled_tasks" ("next_run_at", "id") WHERE "status" = 'enabled';

CREATE INDEX "scheduled_tasks_owner" ON "scheduled_tasks" ("workspace_id", "owner_id", "created_at" DESC, "id" DESC);

CREATE UNIQUE INDEX "one_active_turn" ON "turns" ("conversation_id") WHERE "status" IN ('queued', 'running', 'stopping');

CREATE UNIQUE INDEX "users_display_name_key" ON "users" ("display_name");

CREATE INDEX "business_systems_category" ON "business_systems" ("workspace_id", "category_id");

CREATE UNIQUE INDEX "expert_category_default_kind" ON "expert_folders" ("workspace_id", "default_kind") WHERE "default_kind" IS NOT NULL;

CREATE UNIQUE INDEX "active_expert_code" ON "experts" ("workspace_id", "code") WHERE "removed_at" IS NULL;

CREATE INDEX "library_feishu_flows_expiry" ON "library_feishu_flows" ("expires_at");

CREATE INDEX "library_feishu_flows_session" ON "library_feishu_flows" ("session_id");

CREATE INDEX "library_item_recent" ON "library_item_recents" ("workspace_id", "user_id", "used_at" DESC, "item_id" DESC);

CREATE INDEX "library_item_catalog" ON "library_items" ("workspace_id", "updated_at" DESC, "id" DESC);

CREATE INDEX "library_item_spaces" ON "library_space_items" ("workspace_id", "item_id", "space_id");

CREATE INDEX "library_space_member" ON "library_space_memberships" ("workspace_id", "user_id", "space_id") WHERE "active";

CREATE UNIQUE INDEX "library_space_owner" ON "library_space_memberships" ("workspace_id", "space_id") WHERE "role" = 'owner';

CREATE UNIQUE INDEX "library_space_name" ON "library_spaces" ("workspace_id", "source_id", "name_key") WHERE "archived_at" IS NULL;

CREATE UNIQUE INDEX "market_source_official_kind" ON "market_sources" ("workspace_id", "kind") WHERE "source_type" = 'official';

CREATE INDEX "market_source_list" ON "market_sources" ("workspace_id", "enabled", "sort_order", "source_code");

CREATE INDEX "market_item_list" ON "market_items" ("workspace_id", "kind", "status", "published_at" DESC, "id" DESC);

CREATE INDEX "market_item_source_list" ON "market_items" ("workspace_id", "source_code", "kind", "status", "published_at" DESC, "id" DESC);

CREATE INDEX "market_item_category_list" ON "market_items" ("workspace_id", "kind", "status", "category_key", "published_at" DESC, "id" DESC);

CREATE INDEX "skill_market_categories_enabled_order" ON "skill_market_categories" ("enabled", "sort_order", "category_id");

CREATE INDEX "managed_skills_owner_list" ON "managed_skills" ("workspace_id", "owner_user_id", "archived_at", "updated_at" DESC, "skill_id");

CREATE INDEX "managed_skill_releases_category" ON "managed_skill_market_publications" ("category_id");

CREATE UNIQUE INDEX "skill_install_system_key" ON "managed_skill_installations" ("skill_id") WHERE "scope_type" = 'system';

CREATE INDEX "skill_install_skill" ON "managed_skill_installations" ("skill_id");

CREATE INDEX "managed_plugins_owner_list" ON "managed_plugins" ("workspace_id", "owner_user_id", "archived_at", "updated_at" DESC, "plugin_id");

CREATE INDEX "managed_plugin_listings_market" ON "managed_plugin_listings" ("workspace_id", "enabled", "published_at" DESC, "plugin_id" DESC);

CREATE INDEX "managed_plugin_installations_plugin" ON "managed_plugin_installations" ("plugin_id");

CREATE INDEX "home_work_items_recent" ON "home_work_items" ("workspace_id", "user_id", "updated_at" DESC, "id" DESC);

CREATE INDEX "business_dashboard_reports_folder" ON "business_dashboard_reports" ("workspace_id", "folder_id");

CREATE INDEX "business_dashboard_pins_recent" ON "business_dashboard_pins" ("workspace_id", "user_id", "created_at" DESC, "id" DESC);

CREATE INDEX "business_dashboard_pins_report" ON "business_dashboard_pins" ("workspace_id", "report_id");

CREATE INDEX "data_dictionary_values_parent_order" ON "data_dictionary_values" ("type_id", "parent_id", "sort_order", "id");

CREATE INDEX "skill_install_git_location" ON "skill_install_git_operations" ("workspace_id", "scope_type", "scope_id", "skill_key", "id");

CREATE INDEX "skill_install_git_due" ON "skill_install_git_operations" ("status", "next_attempt_at", "id");

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety', '质量安全', 1, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'quality-safety');

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-manufacturing', '供应制造', 2, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'supply-manufacturing');

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-logistics', '供应物流', 3, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'supply-logistics');

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-chain', '供应链', 4, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'supply-chain');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-planning', 'quality-safety', '质量策划', 1, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-planning');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-control', 'quality-safety', '质量控制', 2, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-control');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-improvement', 'quality-safety', '质量改进', 3, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-improvement');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-data-analysis', 'quality-safety', '质量数据分析', 4, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-data-analysis');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-manufacturing-general', 'supply-manufacturing', '通用', 1, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'supply-manufacturing-general');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-logistics-general', 'supply-logistics', '通用', 1, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'supply-logistics-general');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-chain-general', 'supply-chain', '通用', 1, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'supply-chain-general');

INSERT INTO managed_skill_installations
  (skill_id, scope_type, source, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'skill-creator', 'system', 'system', (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM managed_skill_installations WHERE scope_type = 'system' AND skill_id = 'skill-creator');

INSERT INTO managed_skill_installations
  (skill_id, scope_type, source, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'skill-installer', 'system', 'system', (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM managed_skill_installations WHERE scope_type = 'system' AND skill_id = 'skill-installer');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'development', '开发', '开发', 10, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'development');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'testing', '测试', '测试', 20, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'testing');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'operations', '运维', '运维', 30, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'operations');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'data-analysis', '数据分析', '数据分析', 40, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'data-analysis');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'office', '办公', '办公', 50, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'office');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'collaboration', '协作', '协作', 60, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'collaboration');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'review', '审核', '审核', 70, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'review');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'other', '其他', '其他', 80, true, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'other');

INSERT INTO data_dictionary_types (code, name, structure, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'sys_server_dir_type', '系统配置-目录类型', 'flat', (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system'
WHERE NOT EXISTS (SELECT 1 FROM data_dictionary_types WHERE code = 'sys_server_dir_type');

INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, 'skill_repo_dir', 'skill仓库目录', 10, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = 'skill_repo_dir');

INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, 'plugin_repo_dir', 'plugin仓库目录', 20, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = 'plugin_repo_dir');

INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, 'project-root-dir', '项目根目录', 30, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = 'project-root-dir');

INSERT INTO schema_migrations (version, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (66, (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), (CAST(strftime('%s', 'now') AS INTEGER) * 1000
          + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER)), 'system', 'system');

COMMIT;
