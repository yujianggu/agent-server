CREATE TABLE `auth_account_tokens` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `token_digest` VARCHAR(128) NOT NULL,
  `kind` LONGTEXT NOT NULL,
  `email` LONGTEXT NOT NULL,
  `user_id` VARCHAR(128),
  `workspace_id` VARCHAR(128),
  `display_name` LONGTEXT NOT NULL DEFAULT (''),
  `expires_at` DATETIME(3) NOT NULL,
  `consumed_at` DATETIME(3),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `auth_account_tokens_kind_check` CHECK (`kind` IN ('invite', 'reset')),
  CONSTRAINT `auth_account_tokens_business_key` UNIQUE (`token_digest`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `auth_oidc_flows` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `credential_digest` VARCHAR(128) NOT NULL,
  `state` LONGTEXT NOT NULL,
  `nonce` LONGTEXT NOT NULL,
  `code_verifier` LONGTEXT NOT NULL,
  `return_to` LONGTEXT NOT NULL,
  `linking_session_id` LONGTEXT,
  `expires_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `auth_oidc_flows_business_key` UNIQUE (`credential_digest`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `auth_sessions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `session_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `account_version` INT NOT NULL,
  `credential_digest` VARCHAR(128) NOT NULL,
  `expires_at` DATETIME(3) NOT NULL,
  `revoked_at` DATETIME(3),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  CONSTRAINT `auth_sessions_credential_digest_key` UNIQUE (`credential_digest`),
  CONSTRAINT `auth_sessions_business_key` UNIQUE (`session_id`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `conversation_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `seq` INT NOT NULL,
  `turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `type` LONGTEXT NOT NULL,
  `payload` JSON NOT NULL,
  `occurred_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `conversation_events_business_key` UNIQUE (`conversation_id`, `seq`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `conversation_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `legacy_conversation_id` VARCHAR(36) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `conversation_legacy_ids_legacy_conversation_id_key` UNIQUE (`legacy_conversation_id`),
  CONSTRAINT `conversation_legacy_ids_workspace_id_conversation_id_key` UNIQUE (`workspace_id`, `conversation_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `conversation_user_states` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `pinned_at` DATETIME(3),
  `archived_at` DATETIME(3),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `conversation_user_states_business_key` UNIQUE (`workspace_id`, `conversation_id`, `user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `conversations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `owner_id` VARCHAR(128) NOT NULL,
  `project_id` BIGINT NOT NULL,
  `removed_project_id` BIGINT,
  `title` LONGTEXT NOT NULL,
  `mode` LONGTEXT NOT NULL DEFAULT ('work'),
  `provider_id` LONGTEXT NOT NULL,
  `default_expert_id` BIGINT,
  `last_activity_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `last_message_seq` INT NOT NULL DEFAULT 0,
  `last_event_seq` INT NOT NULL DEFAULT 0,
  `events_pruned_through_seq` INT NOT NULL DEFAULT 0,
  `library_space_id` BIGINT,
  `model_id` LONGTEXT,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  CONSTRAINT `conversations_check` CHECK (`events_pruned_through_seq` >= 0 AND `events_pruned_through_seq` <= `last_event_seq`),
  CONSTRAINT `conversations_mode_check` CHECK (`mode` = 'work'),
  CONSTRAINT `conversations_model_id_check` CHECK (char_length(`model_id`) >= 1 AND char_length(`model_id`) <= 128),
  PRIMARY KEY (`id`),
  CONSTRAINT `conversations_provider_id_check` CHECK (`provider_id` = 'codex'),
  CONSTRAINT `conversations_workspace_id_id_key` UNIQUE (`workspace_id`, `id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `execution_jobs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `state` LONGTEXT NOT NULL DEFAULT ('queued'),
  `lease_owner` LONGTEXT,
  `lease_until` DATETIME(3),
  `lease_version` INT NOT NULL DEFAULT 0,
  `dispatch_started_at` DATETIME(3),
  `closed_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `execution_jobs_business_key` UNIQUE (`turn_id`),
  CONSTRAINT `execution_jobs_state_check` CHECK (`state` IN ('queued', 'claimed', 'dispatched', 'closed'))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `external_identities` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `issuer` VARBINARY(2048) NOT NULL,
  `subject` VARBINARY(255) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `external_identities_business_key` UNIQUE (`issuer`, `subject`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `idempotency_requests` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `scope_id` VARCHAR(128) NOT NULL,
  `operation` VARCHAR(64) NOT NULL,
  `key` VARCHAR(128) NOT NULL,
  `payload_hash` LONGTEXT NOT NULL,
  `result` JSON,
  `created_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `idempotency_requests_business_key` UNIQUE (`workspace_id`, `user_id`, `scope_id`, `operation`, `key`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `local_credentials` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(128) NOT NULL,
  `email` VARCHAR(254) NOT NULL,
  `password_hash` LONGTEXT NOT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `verified_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `local_credentials_email_key` UNIQUE (`email`),
  CONSTRAINT `local_credentials_business_key` UNIQUE (`user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `message_files` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `message_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `position` INT NOT NULL,
  `kind` LONGTEXT NOT NULL,
  `file_id` VARCHAR(36),
  `library_version_id` BIGINT,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `message_files_kind_check` CHECK ((`kind` IN ('attachment', 'library') AND `file_id` IS NOT NULL AND `library_version_id` IS NULL) OR (`kind` = 'library-version' AND `file_id` IS NULL AND `library_version_id` IS NOT NULL)),
  CONSTRAINT `message_files_business_key` UNIQUE (`message_id`, `position`),
  CONSTRAINT `message_files_position_check` CHECK (`position` >= 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `messages` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `message_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `message_seq` INT NOT NULL,
  `role` VARCHAR(32) NOT NULL,
  `body` LONGTEXT NOT NULL,
  `reply_to_turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  `created_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  CONSTRAINT `messages_check` CHECK ((`role` = 'assistant') = (`reply_to_turn_id` IS NOT NULL)),
  CONSTRAINT `messages_business_key` UNIQUE (`message_id`),
  CONSTRAINT `messages_conversation_id_message_seq_key` UNIQUE (`conversation_id`, `message_seq`),
  PRIMARY KEY (`id`),
  CONSTRAINT `messages_reply_to_turn_id_key` UNIQUE (`reply_to_turn_id`),
  CONSTRAINT `messages_role_check` CHECK (`role` IN ('user', 'assistant')),
  CONSTRAINT `messages_workspace_id_conversation_id_message_id_key` UNIQUE (`workspace_id`, `conversation_id`, `message_id`),
  CONSTRAINT `messages_workspace_id_conversation_id_message_id_role_key` UNIQUE (`workspace_id`, `conversation_id`, `message_id`, `role`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `provider_threads` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `provider_id` VARCHAR(32) NOT NULL,
  `runtime_scope_id` VARCHAR(128) NOT NULL,
  `provider_thread_id` VARCHAR(128) NOT NULL,
  `bound_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `provider_threads_business_key` UNIQUE (`conversation_id`),
  CONSTRAINT `provider_threads_provider_id_check` CHECK (`provider_id` = 'codex'),
  CONSTRAINT `provider_threads_provider_id_runtime_scope_id_provider_thre_key` UNIQUE (`provider_id`, `runtime_scope_id`, `provider_thread_id`),
  CONSTRAINT `provider_threads_workspace_id_conversation_id_key` UNIQUE (`workspace_id`, `conversation_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `provider_turn_refs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `provider_turn_id` VARCHAR(128) NOT NULL,
  `observed_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `provider_turn_refs_conversation_id_provider_turn_id_key` UNIQUE (`conversation_id`, `provider_turn_id`),
  CONSTRAINT `provider_turn_refs_business_key` UNIQUE (`turn_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `scheduled_task_runs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `task_id` BIGINT NOT NULL,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `trigger` LONGTEXT NOT NULL,
  `started_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `scheduled_task_runs_business_key` UNIQUE (`turn_id`),
  CONSTRAINT `scheduled_task_runs_trigger_check` CHECK (`trigger` IN ('scheduled', 'manual'))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `scheduled_tasks` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `owner_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `prompt` LONGTEXT NOT NULL,
  `frequency` LONGTEXT NOT NULL,
  `start_at` DATETIME(3) NOT NULL,
  `time_zone` LONGTEXT NOT NULL,
  `status` LONGTEXT NOT NULL,
  `next_run_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  CONSTRAINT `scheduled_tasks_check` CHECK ((`status` = 'enabled') = (`next_run_at` IS NOT NULL)),
  CONSTRAINT `scheduled_tasks_workspace_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `scheduled_tasks_conversation_id_key` UNIQUE (`conversation_id`),
  CONSTRAINT `scheduled_tasks_frequency_check` CHECK (`frequency` IN ('once', 'daily', 'weekly')),
  CONSTRAINT `scheduled_tasks_id_workspace_id_conversation_id_key` UNIQUE (`id`, `workspace_id`, `conversation_id`),
  PRIMARY KEY (`id`),
  CONSTRAINT `scheduled_tasks_status_check` CHECK (`status` IN ('enabled', 'paused', 'completed'))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `scheduled_task_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `legacy_task_id` VARCHAR(36) NOT NULL,
  `task_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `scheduled_task_legacy_ids_key` UNIQUE (`workspace_id`, `legacy_task_id`),
  CONSTRAINT `scheduled_task_legacy_ids_workspace_task_key` UNIQUE (`workspace_id`, `task_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `schema_migrations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `version` INT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `schema_migrations_business_key` UNIQUE (`version`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `turn_library_inputs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `position` INT NOT NULL,
  `version_id` BIGINT NOT NULL,
  `characters` INT NOT NULL,
  `digest` LONGTEXT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `turn_library_inputs_characters_check` CHECK (`characters` >= 0),
  CONSTRAINT `turn_library_inputs_digest_check` CHECK (char_length(`digest`) = 64),
  CONSTRAINT `turn_library_inputs_business_key` UNIQUE (`turn_id`, `position`),
  CONSTRAINT `turn_library_inputs_position_check` CHECK (`position` >= 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `turns` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `workspace_id` VARCHAR(128) NOT NULL,
  `conversation_id` BIGINT NOT NULL,
  `user_message_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `input_role` VARCHAR(32) NOT NULL DEFAULT 'user' CHECK (`input_role` = 'user'),
  `retry_of_turn_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  `expert_id` BIGINT,
  `status` LONGTEXT NOT NULL,
  `stop_requested_at` DATETIME(3),
  `started_at` DATETIME(3),
  `finished_at` DATETIME(3),
  `error_code` LONGTEXT,
  `execution_outcome` LONGTEXT,
  `attempt` INT NOT NULL DEFAULT 1,
  `expert_version` INT,
  `expert_name` LONGTEXT,
  `expert_access_source` VARCHAR(16),
  `expert_availability_generation` INT NOT NULL DEFAULT 0,
  `expert_resources` JSON,
  `model_id` LONGTEXT,
  `feedback` LONGTEXT,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  `_one_active_turn` BIGINT GENERATED ALWAYS AS (CASE WHEN `status` IN ('queued', 'running', 'stopping') THEN `conversation_id` ELSE NULL END) VIRTUAL,
  CONSTRAINT `turns_attempt_check` CHECK (`attempt` > 0),
  CONSTRAINT `turns_business_key` UNIQUE (`turn_id`),
  CONSTRAINT `turns_conversation_id_user_message_id_attempt_key` UNIQUE (`conversation_id`, `user_message_id`, `attempt`),
  CONSTRAINT `turns_execution_outcome_check` CHECK (`execution_outcome` IN ('known', 'unknown')),
  CONSTRAINT `turns_expert_version_check` CHECK (`expert_version` > 0),
  CONSTRAINT `turns_feedback_check` CHECK (`feedback` IN ('helpful', 'unhelpful')),
  CONSTRAINT `turns_model_id_check` CHECK (char_length(`model_id`) >= 1 AND char_length(`model_id`) <= 128),
  PRIMARY KEY (`id`),
  CONSTRAINT `turns_status_check` CHECK (`status` IN ('queued', 'running', 'stopping', 'completed', 'stopped', 'failed')),
  CONSTRAINT `turns_workspace_id_conversation_id_turn_id_key` UNIQUE (`workspace_id`, `conversation_id`, `turn_id`),
  CONSTRAINT `turns_workspace_id_conversation_id_user_message_id_turn_id_key` UNIQUE (`workspace_id`, `conversation_id`, `user_message_id`, `turn_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `users` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` VARCHAR(128) NOT NULL,
  `username` VARCHAR(64) NOT NULL DEFAULT (CONCAT('user_', REPLACE(UUID(), '-', ''))),
  `display_name` VARCHAR(255) NOT NULL DEFAULT '',
  `avatar_key` VARCHAR(512),
  `platform_role` VARCHAR(16) NOT NULL DEFAULT 'member',
  `last_login_at` DATETIME(3),
  `active` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`active` IN (0, 1)),
  `auth_version` INT NOT NULL DEFAULT 1,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  CONSTRAINT `users_username_key` UNIQUE (`username`),
  CONSTRAINT `users_username_format` CHECK (`username` REGEXP '^[a-z0-9][a-z0-9._-]{0,63}$'),
  CONSTRAINT `users_platform_role_check` CHECK (`platform_role` IN ('member', 'admin')),
  PRIMARY KEY (`id`),
  CONSTRAINT `users_business_key` UNIQUE (`user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `workspace_memberships` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `active` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`active` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `workspace_memberships_business_key` UNIQUE (`workspace_id`, `user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `workspaces` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `name` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `workspaces_business_key` UNIQUE (`workspace_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `business_system_categories` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `category_id` VARCHAR(128) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `sort_order` INT,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `business_system_categories_id_check` CHECK (char_length(trim(`category_id`)) > 0),
  CONSTRAINT `business_system_categories_name_check` CHECK (char_length(trim(`name`)) > 0),
  CONSTRAINT `business_system_categories_business_key` UNIQUE (`workspace_id`, `category_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `business_systems` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `system_id` VARCHAR(128) NOT NULL,
  `category_id` VARCHAR(128) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `description` LONGTEXT,
  `product_owner_name` LONGTEXT,
  `technical_owner_name` LONGTEXT,
  `url` LONGTEXT,
  `sort_order` INT,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `business_systems_id_check` CHECK (char_length(trim(`system_id`)) > 0),
  CONSTRAINT `business_systems_name_check` CHECK (char_length(trim(`name`)) > 0),
  CONSTRAINT `business_systems_business_key` UNIQUE (`workspace_id`, `system_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_category_initializations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_category_initializations_business_key` UNIQUE (`workspace_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_folders` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `owner_id` VARCHAR(128),
  `name` LONGTEXT NOT NULL,
  `name_key` VARCHAR(256) NOT NULL,
  `default_kind` VARCHAR(32),
  `icon` VARCHAR(32) NOT NULL DEFAULT 'folder',
  `description` VARCHAR(1000) NOT NULL DEFAULT '',
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  `_expert_category_default_kind` VARCHAR(32) GENERATED ALWAYS AS (CASE WHEN `default_kind` IS NOT NULL THEN `default_kind` ELSE NULL END) VIRTUAL,
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_folders_default_kind_check` CHECK (`default_kind` IN ('engineering', 'quality')),
  CONSTRAINT `expert_folders_name_check` CHECK (char_length(`name`) >= 1 AND char_length(`name`) <= 80),
  CONSTRAINT `expert_folders_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `expert_folders_workspace_id_name_key_key` UNIQUE (`workspace_id`, `name_key`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_folder_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `legacy_id` VARCHAR(36) NOT NULL,
  `folder_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_folder_legacy_ids_uuid_key` UNIQUE (`workspace_id`, `legacy_id`),
  CONSTRAINT `expert_folder_legacy_ids_folder_key` UNIQUE (`workspace_id`, `folder_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_pins` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `expert_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_pins_business_key` UNIQUE (`workspace_id`, `user_id`, `expert_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_revisions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `expert_id` BIGINT NOT NULL,
  `version` INT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `icon` VARCHAR(32) NOT NULL DEFAULT 'graduation-cap',
  `description` LONGTEXT NOT NULL,
  `category` LONGTEXT NOT NULL,
  `instruction` LONGTEXT NOT NULL,
  `skill_ids` JSON NOT NULL CHECK (JSON_TYPE(`skill_ids`) = 'ARRAY'),
  `plugin_ids` JSON NOT NULL CHECK (JSON_TYPE(`plugin_ids`) = 'ARRAY'),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_revisions_business_key` UNIQUE (`workspace_id`, `expert_id`, `version`),
  CONSTRAINT `expert_revisions_version_check` CHECK (`version` > 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

-- Set the staged revision pointer in the same transaction.
CREATE TABLE `experts` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `owner_id` VARCHAR(128) NOT NULL,
  `code` VARCHAR(48) NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `availability_generation` INT NOT NULL DEFAULT 0,
  `version` INT,
  `folder_id` BIGINT,
  `removed_at` DATETIME(3),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  `_active_expert_code` VARCHAR(48) GENERATED ALWAYS AS (CASE WHEN `removed_at` IS NULL THEN `code` ELSE NULL END) VIRTUAL,
  PRIMARY KEY (`id`),
  CONSTRAINT `experts_code_check` CHECK (char_length(`code`) >= 2 AND char_length(`code`) <= 48 AND `code` REGEXP '^[a-z][a-z0-9]*([-_][a-z0-9]+)*$'),
  CONSTRAINT `experts_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `experts_version_check` CHECK (`version` > 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_shares` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `expert_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_shares_business_key` UNIQUE (`workspace_id`, `expert_id`, `user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_market_domains` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `domain_id` VARCHAR(64) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `sort_order` INT NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_market_domains_business_key` UNIQUE (`domain_id`),
  CONSTRAINT `expert_market_domains_id_check` CHECK (char_length(trim(`domain_id`)) > 0),
  CONSTRAINT `expert_market_domains_name_check` CHECK (char_length(trim(`name`)) > 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_market_categories` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `category_id` VARCHAR(64) NOT NULL,
  `domain_id` VARCHAR(64) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `sort_order` INT NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_market_categories_business_key` UNIQUE (`category_id`),
  CONSTRAINT `expert_market_categories_id_check` CHECK (char_length(trim(`category_id`)) > 0),
  CONSTRAINT `expert_market_categories_name_check` CHECK (char_length(trim(`name`)) > 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_market_listings` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `expert_id` BIGINT NOT NULL,
  `version` INT NOT NULL,
  `listed` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`listed` IN (0, 1)),
  `category_id` VARCHAR(64),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_market_listings_business_key` UNIQUE (`workspace_id`, `expert_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_market_installs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `expert_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `version` INT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `expert_market_installs_business_key` UNIQUE (`workspace_id`, `expert_id`, `user_id`, `version`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `expert_availability_events` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `expert_id` BIGINT NOT NULL,
  `actor_id` VARCHAR(128) NOT NULL,
  `enabled` BOOLEAN NOT NULL CHECK (`enabled` IN (0, 1)),
  `reason` LONGTEXT,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_feishu_flows` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `state_digest` VARCHAR(128) NOT NULL,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `session_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `client_id` LONGTEXT NOT NULL,
  `tenant_key` LONGTEXT NOT NULL,
  `code_verifier` LONGTEXT NOT NULL,
  `started_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `expires_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_feishu_flows_business_key` UNIQUE (`state_digest`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_feishu_grants` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `client_id` VARCHAR(128) NOT NULL,
  `tenant_key` VARCHAR(128) NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `account_version` INT NOT NULL,
  `sealed_tokens` LONGTEXT NOT NULL,
  `access_expires_at` DATETIME(3) NOT NULL,
  `refresh_expires_at` DATETIME(3),
  `version` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `started_at` DATETIME(3) NOT NULL,
  `refresh_lease` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  `refresh_until` DATETIME(3),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_feishu_grants_check` CHECK ((`refresh_lease` IS NULL) = (`refresh_until` IS NULL)),
  CONSTRAINT `library_feishu_grants_business_key` UNIQUE (`workspace_id`, `user_id`),
  CONSTRAINT `library_feishu_grants_workspace_id_client_id_tenant_key_sub_key` UNIQUE (`workspace_id`, `client_id`, `tenant_key`, `subject`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_item_recents` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `item_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `used_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_item_recents_business_key` UNIQUE (`workspace_id`, `item_id`, `user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_item_saves` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `item_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_item_saves_business_key` UNIQUE (`workspace_id`, `item_id`, `user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_item_versions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `item_id` BIGINT NOT NULL,
  `blob_key` VARCHAR(36),
  `revision` VARCHAR(255) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `can_read` BOOLEAN NOT NULL CHECK (`can_read` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_item_versions_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `library_item_versions_workspace_id_item_id_id_key` UNIQUE (`workspace_id`, `item_id`, `id`),
  CONSTRAINT `library_item_versions_workspace_id_item_id_revision_key` UNIQUE (`workspace_id`, `item_id`, `revision`),
  CONSTRAINT `library_item_versions_workspace_id_blob_key_key` UNIQUE (`workspace_id`, `blob_key`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `source_id` BIGINT NOT NULL,
  `remote_key` VARBINARY(2048),
  `name` LONGTEXT NOT NULL,
  `item_type` LONGTEXT NOT NULL,
  `source_url` LONGTEXT,
  `version_id` BIGINT,
  `updated_at` DATETIME(3) NOT NULL DEFAULT (UTC_TIMESTAMP(3)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_items_item_type_check` CHECK (`item_type` IN ('markdown', 'text', 'document', 'spreadsheet', 'base', 'image', 'slides', 'site', 'file')),
  CONSTRAINT `library_items_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `library_items_workspace_id_source_id_id_key` UNIQUE (`workspace_id`, `source_id`, `id`),
  CONSTRAINT `library_items_workspace_id_source_id_remote_key_key` UNIQUE (`workspace_id`, `source_id`, `remote_key`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `resource_type` VARCHAR(16) NOT NULL,
  `legacy_id` VARCHAR(36) NOT NULL,
  `resource_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_legacy_ids_resource_type_check` CHECK (`resource_type` IN ('source', 'space', 'item', 'version')),
  CONSTRAINT `library_legacy_ids_business_key` UNIQUE (`workspace_id`, `resource_type`, `legacy_id`),
  CONSTRAINT `library_legacy_ids_resource_key` UNIQUE (`workspace_id`, `resource_type`, `resource_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_sources` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `kind` VARCHAR(32) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_sources_kind_check` CHECK (`kind` IN ('model', 'feishu', 'bos')),
  CONSTRAINT `library_sources_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `library_sources_workspace_id_kind_key` UNIQUE (`workspace_id`, `kind`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_space_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `source_id` BIGINT NOT NULL,
  `space_id` BIGINT NOT NULL,
  `item_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `library_space_items_business_key` UNIQUE (`workspace_id`, `space_id`, `item_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_space_memberships` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `space_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `role` LONGTEXT NOT NULL,
  `active` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`active` IN (0, 1)),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  `_library_space_owner` BIGINT GENERATED ALWAYS AS (CASE WHEN `role` = 'owner' THEN `space_id` ELSE NULL END) VIRTUAL,
  PRIMARY KEY (`id`),
  CONSTRAINT `library_space_memberships_business_key` UNIQUE (`workspace_id`, `space_id`, `user_id`),
  CONSTRAINT `library_space_memberships_role_check` CHECK (`role` IN ('owner', 'member'))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `library_spaces` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `source_id` BIGINT NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `name_key` VARCHAR(256) NOT NULL,
  `overview_markdown` LONGTEXT NOT NULL DEFAULT (''),
  `overview_revision` INT NOT NULL DEFAULT 0,
  `overview_edited_at` DATETIME(3),
  `overview_edited_by` VARCHAR(128),
  `archived_at` DATETIME(3),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  `_library_space_name` VARCHAR(256) GENERATED ALWAYS AS (CASE WHEN `archived_at` IS NULL THEN `name_key` ELSE NULL END) VIRTUAL,
  PRIMARY KEY (`id`),
  CONSTRAINT `library_spaces_overview_revision_check` CHECK (`overview_revision` >= 0),
  CONSTRAINT `library_spaces_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `library_spaces_workspace_id_source_id_id_key` UNIQUE (`workspace_id`, `source_id`, `id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `project_catalog_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `project_id` BIGINT NOT NULL,
  `item_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `project_catalog_items_business_key` UNIQUE (`workspace_id`, `project_id`, `item_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `project_library_files` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `project_id` BIGINT NOT NULL,
  `source_name` VARCHAR(255) NOT NULL,
  `source_version` LONGTEXT NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `project_library_files_business_key` UNIQUE (`workspace_id`, `project_id`, `source_name`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `project_pins` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `project_id` BIGINT NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `project_pins_business_key` UNIQUE (`workspace_id`, `project_id`, `user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `projects` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `owner_user_id` VARCHAR(128) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `icon` LONGTEXT,
  `description` LONGTEXT NOT NULL DEFAULT (''),
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `directory_owner_id` VARCHAR(128),
  `directory_name_key` VARCHAR(256),
  `personal_owner_id` VARCHAR(128),
  `removed_at` DATETIME(3),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `projects_directory_owner_id_directory_name_key_key` UNIQUE (`directory_owner_id`, `directory_name_key`),
  CONSTRAINT `projects_workspace_id_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `projects_workspace_id_id_owner_user_id_key` UNIQUE (`workspace_id`, `id`, `owner_user_id`),
  CONSTRAINT `projects_workspace_id_personal_owner_id_key` UNIQUE (`workspace_id`, `personal_owner_id`),
  CONSTRAINT `projects_personal_active_check` CHECK (`personal_owner_id` IS NULL OR `removed_at` IS NULL),
  CONSTRAINT `projects_personal_owner_check` CHECK (`personal_owner_id` IS NULL OR `personal_owner_id` = `owner_user_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `market_sources` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `source_code` VARCHAR(64) NOT NULL,
  `kind` VARCHAR(16) NOT NULL DEFAULT 'plugin',
  `source_type` VARCHAR(16) NOT NULL DEFAULT 'repository',
  `name` VARCHAR(80) NOT NULL,
  `name_key` VARBINARY(256) NOT NULL,
  `git_provider` VARCHAR(16),
  `repo_url` VARCHAR(1024),
  `default_branch` VARCHAR(255),
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `sort_order` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  `_market_source_official_kind` VARCHAR(16) GENERATED ALWAYS AS (CASE WHEN `source_type` = 'official' THEN `kind` ELSE NULL END) VIRTUAL,
  PRIMARY KEY (`id`),
  CONSTRAINT `market_sources_code_key` UNIQUE (`source_code`),
  CONSTRAINT `market_source_item_identity` UNIQUE (`workspace_id`, `source_code`, `kind`, `source_type`),
  CONSTRAINT `market_sources_business_key` UNIQUE (`workspace_id`, `source_code`),
  CONSTRAINT `market_sources_name_key` UNIQUE (`workspace_id`, `name_key`),
  CONSTRAINT `market_sources_code_check` CHECK (`source_code` REGEXP '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  CONSTRAINT `market_sources_kind_check` CHECK (`kind` IN ('plugin', 'skill')),
  CONSTRAINT `market_sources_type_check` CHECK (`source_type` IN ('official', 'repository')),
  CONSTRAINT `market_sources_repository_check` CHECK (`source_type` <> 'repository' OR (`git_provider` IS NOT NULL AND `repo_url` IS NOT NULL AND `default_branch` IS NOT NULL)),
  CONSTRAINT `market_sources_provider_check` CHECK (`git_provider` IN ('github', 'gitlab')),
  CONSTRAINT `market_sources_sort_order_check` CHECK (`sort_order` >= 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `market_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `source_code` VARCHAR(64) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `source_type` VARCHAR(16) NOT NULL DEFAULT 'repository',
  `skill_id` VARCHAR(64),
  `request_id` VARCHAR(128),
  `title` VARCHAR(80) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `icon_url` VARCHAR(2048),
  `author_name` VARCHAR(128),
  `author_avatar_url` VARCHAR(2048),
  `category` VARCHAR(64),
  `category_key` VARBINARY(256),
  `tags` JSON NOT NULL CHECK (JSON_TYPE(`tags`) = 'ARRAY'),
  `repo_path` VARBINARY(1024) DEFAULT '',
  `repo_path_type` VARCHAR(16) DEFAULT 'directory',
  `repo_ref_type` VARCHAR(16),
  `openai_seed_path` VARBINARY(1024),
  `repo_ref` VARCHAR(255),
  `status` VARCHAR(16) NOT NULL DEFAULT 'draft',
  `published_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `market_items_workspace_id_key` UNIQUE (`workspace_id`, `id`),
  CONSTRAINT `market_items_openai_seed_path_key` UNIQUE (`workspace_id`, `openai_seed_path`),
  CONSTRAINT `market_items_repo_path_key` UNIQUE (`workspace_id`, `source_code`, `kind`, `repo_path`),
  CONSTRAINT `market_items_official_skill_key` UNIQUE (`workspace_id`, `skill_id`),
  CONSTRAINT `market_items_source_shape_check` CHECK ((`source_type` = 'repository' AND `skill_id` IS NULL AND `request_id` IS NULL AND `repo_path` IS NOT NULL AND `repo_path_type` IS NOT NULL) OR (`source_type` = 'official' AND `kind` = 'skill' AND `skill_id` IS NOT NULL AND `request_id` IS NOT NULL AND `repo_path` IS NULL AND `repo_path_type` IS NULL AND `repo_ref_type` IS NULL AND `repo_ref` IS NULL AND `status` IN ('published','unlisted'))),
  CONSTRAINT `market_items_kind_check` CHECK (`kind` IN ('plugin', 'skill')),
  CONSTRAINT `market_items_category_pair_check` CHECK ((`category` IS NULL) = (`category_key` IS NULL)),
  CONSTRAINT `market_items_repository_path_check` CHECK (`repo_path_type` IN ('directory', 'file') AND (`repo_path` <> '' OR `repo_path_type` = 'directory')),
  CONSTRAINT `market_items_repo_ref_check` CHECK ((`repo_ref_type` IS NULL) = (`repo_ref` IS NULL) AND (`repo_ref_type` IS NULL OR `repo_ref_type` IN ('branch', 'tag', 'commit'))),
  CONSTRAINT `market_items_status_check` CHECK (`status` IN ('draft', 'published', 'unlisted') AND (`status` = 'draft') = (`published_at` IS NULL))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `market_item_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `legacy_id` VARCHAR(36) NOT NULL,
  `item_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `market_item_legacy_id_key` UNIQUE (`workspace_id`, `legacy_id`),
  CONSTRAINT `market_item_legacy_item_key` UNIQUE (`workspace_id`, `item_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `repository_skill_snapshots` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `item_id` BIGINT NOT NULL,
  `commit_sha` VARCHAR(64) NOT NULL,
  `source_code` VARCHAR(64) NOT NULL,
  `source_name` VARCHAR(80) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `author_name` VARCHAR(128),
  `sources` JSON NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `repo_skill_snapshot_revision_key` UNIQUE (`workspace_id`, `item_id`, `commit_sha`),
  CONSTRAINT `repo_skill_snapshot_commit_check` CHECK (char_length(`commit_sha`) IN (40, 64))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `skill_market_categories` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `category_id` VARCHAR(128) NOT NULL,
  `name` VARCHAR(64) NOT NULL,
  `name_key` VARBINARY(256) NOT NULL,
  `sort_order` INT NOT NULL,
  `enabled` BOOLEAN NOT NULL CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `skill_market_categories_code_key` UNIQUE (`category_id`),
  CONSTRAINT `skill_market_categories_name_key` UNIQUE (`name_key`),
  CONSTRAINT `skill_market_categories_code_check` CHECK (`category_id` REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT `skill_market_categories_names_check` CHECK (char_length(trim(`name`)) > 0 AND char_length(trim(`name_key`)) > 0),
  CONSTRAINT `skill_market_categories_sort_check` CHECK (`sort_order` >= 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_skill_spaces` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `user_path` VARCHAR(384) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_skill_spaces_member_key` UNIQUE (`workspace_id`, `user_id`),
  CONSTRAINT `managed_skill_spaces_path_key` UNIQUE (`user_path`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_skills` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `skill_id` VARCHAR(64) NOT NULL,
  `owner_user_id` VARCHAR(128) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `icon` VARCHAR(64),
  `archived_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_skills_code_key` UNIQUE (`skill_id`),
  CONSTRAINT `managed_skills_workspace_code_key` UNIQUE (`workspace_id`, `skill_id`),
  CONSTRAINT `managed_skills_code_check` CHECK (`skill_id` REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$')
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_skill_installable_versions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `skill_id` VARCHAR(64) NOT NULL,
  `version_number` INT NOT NULL,
  `draft_commit` VARCHAR(64) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `icon` VARCHAR(64),
  `scenario` VARCHAR(1000) NOT NULL,
  `trial_result` VARCHAR(2000) NOT NULL,
  `confirmed_by` VARCHAR(128) NOT NULL,
  `confirmed_at` DATETIME(3) NOT NULL,
  `first_installed_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_skill_versions_number_key` UNIQUE (`skill_id`, `version_number`),
  CONSTRAINT `managed_skill_versions_number_check` CHECK (`version_number` > 0),
  CONSTRAINT `managed_skill_versions_commit_check` CHECK ((char_length(`draft_commit`) = 40 OR char_length(`draft_commit`) = 64))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_skill_market_publications` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `skill_id` VARCHAR(64) NOT NULL,
  `request_id` VARCHAR(128) NOT NULL,
  `version_number` INT NOT NULL,
  `market_commit` VARCHAR(64) NOT NULL,
  `category_id` VARCHAR(128) NOT NULL,
  `category` VARCHAR(64) NOT NULL,
  `category_key` VARBINARY(256) NOT NULL,
  `published_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_skill_releases_request_key` UNIQUE (`skill_id`, `request_id`),
  CONSTRAINT `managed_skill_releases_commit_check` CHECK ((char_length(`market_commit`) = 40 OR char_length(`market_commit`) = 64))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_skill_installations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128),
  `scope_type` VARCHAR(16) NOT NULL,
  `user_id` VARCHAR(128),
  `project_id` BIGINT,
  `skill_id` VARCHAR(64),
  `repository_item_id` BIGINT,
  `version_number` INT,
  `source` VARCHAR(16) NOT NULL,
  `source_commit` VARCHAR(64),
  `release_request_id` VARCHAR(128),
  `installed_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  `_skill_install_system_key` VARCHAR(64) GENERATED ALWAYS AS (CASE WHEN `scope_type` = 'system' THEN `skill_id` ELSE NULL END) VIRTUAL,
  PRIMARY KEY (`id`),
  CONSTRAINT `skill_install_user_key` UNIQUE (`workspace_id`, `user_id`, `skill_id`),
  CONSTRAINT `skill_install_project_key` UNIQUE (`workspace_id`, `project_id`, `skill_id`),
  CONSTRAINT `skill_install_repo_user_key` UNIQUE (`workspace_id`, `user_id`, `repository_item_id`),
  CONSTRAINT `skill_install_repo_project_key` UNIQUE (`workspace_id`, `project_id`, `repository_item_id`),
  CONSTRAINT `skill_install_identity_check` CHECK ((`source` = 'repository' AND `skill_id` IS NULL AND `repository_item_id` IS NOT NULL) OR (`source` <> 'repository' AND `skill_id` IS NOT NULL AND `repository_item_id` IS NULL)),
  CONSTRAINT `skill_install_source_check` CHECK ((`scope_type` = 'system' AND `source` = 'system' AND `release_request_id` IS NULL) OR (`scope_type` <> 'system' AND ((`source` IN ('mine', 'repository') AND `release_request_id` IS NULL) OR (`source` = 'market' AND `release_request_id` IS NOT NULL)))),
  CONSTRAINT `skill_install_commit_check` CHECK ((`scope_type` = 'system' AND `source_commit` IS NULL AND `version_number` IS NULL) OR (`scope_type` <> 'system' AND ((`source` = 'repository' AND `version_number` IS NULL) OR (`source` <> 'repository' AND `version_number` IS NOT NULL)) AND `source_commit` IS NOT NULL AND char_length(`source_commit`) IN (40, 64)))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_plugins` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `plugin_id` VARCHAR(64) NOT NULL,
  `owner_user_id` VARCHAR(128) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `icon` VARCHAR(64),
  `archived_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_plugins_code_key` UNIQUE (`plugin_id`),
  CONSTRAINT `managed_plugins_workspace_code_key` UNIQUE (`workspace_id`, `plugin_id`),
  CONSTRAINT `managed_plugins_code_check` CHECK (`plugin_id` REGEXP '^[a-z0-9]+(-[a-z0-9]+)*$')
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_plugin_versions` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `plugin_id` VARCHAR(64) NOT NULL,
  `version_number` INT NOT NULL,
  `draft_commit` VARCHAR(64) NOT NULL,
  `package_version` VARCHAR(64) NOT NULL,
  `package_digest` VARCHAR(64) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `icon` VARCHAR(64),
  `scenario` VARCHAR(1000) NOT NULL,
  `trial_result` VARCHAR(2000) NOT NULL,
  `confirmed_by` VARCHAR(128) NOT NULL,
  `confirmed_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_plugin_versions_number_key` UNIQUE (`plugin_id`, `version_number`),
  CONSTRAINT `managed_plugin_versions_package_key` UNIQUE (`plugin_id`, `package_version`),
  CONSTRAINT `managed_plugin_versions_digest_check` CHECK (char_length(`package_digest`) = 64),
  CONSTRAINT `managed_plugin_versions_number_check` CHECK (`version_number` > 0),
  CONSTRAINT `managed_plugin_versions_commit_check` CHECK ((char_length(`draft_commit`) = 40 OR char_length(`draft_commit`) = 64))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_plugin_releases` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `plugin_id` VARCHAR(64) NOT NULL,
  `request_id` VARCHAR(128) NOT NULL,
  `version_number` INT NOT NULL,
  `market_commit` VARCHAR(64) NOT NULL,
  `category` VARCHAR(64) NOT NULL,
  `category_key` VARBINARY(256) NOT NULL,
  `published_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_plugin_releases_request_key` UNIQUE (`plugin_id`, `request_id`),
  CONSTRAINT `managed_plugin_releases_commit_check` CHECK ((char_length(`market_commit`) = 40 OR char_length(`market_commit`) = 64))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_plugin_listings` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `plugin_id` VARCHAR(64) NOT NULL,
  `request_id` VARCHAR(128) NOT NULL,
  `enabled` BOOLEAN NOT NULL CHECK (`enabled` IN (0, 1)),
  `published_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_plugin_listings_plugin_key` UNIQUE (`plugin_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `managed_plugin_installations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `plugin_id` VARCHAR(64) NOT NULL,
  `version_number` INT NOT NULL,
  `source` VARCHAR(16) NOT NULL,
  `source_commit` VARCHAR(64) NOT NULL,
  `release_request_id` VARCHAR(128),
  `installed_at` DATETIME(3) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `managed_plugin_installations_user_key` UNIQUE (`workspace_id`, `user_id`, `plugin_id`),
  CONSTRAINT `managed_plugin_installations_source_check` CHECK ((`source` = 'mine' AND `release_request_id` IS NULL) OR (`source` = 'market' AND `release_request_id` IS NOT NULL)),
  CONSTRAINT `managed_plugin_installations_commit_check` CHECK ((char_length(`source_commit`) = 40 OR char_length(`source_commit`) = 64))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `home_work_items` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `title` VARCHAR(200) NOT NULL,
  `summary` VARCHAR(2000),
  `source_label` VARCHAR(120),
  `reference_code` VARCHAR(120),
  `task` VARCHAR(200),
  `due_date` VARCHAR(10),
  `completion_note` VARCHAR(2000),
  `completed_at` DATETIME(3),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `home_work_items_owner_key` UNIQUE (`workspace_id`, `user_id`, `id`),
  CONSTRAINT `home_work_items_kind_check` CHECK (`kind` IN ('issue','work-order','verification')),
  CONSTRAINT `home_work_items_task_check` CHECK (`due_date` IS NULL OR `task` IS NOT NULL),
  CONSTRAINT `home_work_items_completion_check` CHECK ((`completed_at` IS NULL AND `completion_note` IS NULL) OR (`completed_at` IS NOT NULL AND `completion_note` IS NOT NULL AND `task` IS NOT NULL))
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `home_work_item_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `legacy_id` VARCHAR(36) NOT NULL,
  `work_item_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `home_work_item_legacy_ids_key` UNIQUE (`workspace_id`, `user_id`, `legacy_id`),
  CONSTRAINT `home_work_item_legacy_ids_work_item_key` UNIQUE (`workspace_id`, `user_id`, `work_item_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `business_dashboard_folders` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `business_dashboard_folders_key` UNIQUE (`workspace_id`, `id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `business_dashboard_reports` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `folder_id` BIGINT NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `embed_url` LONGTEXT NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `business_dashboard_reports_key` UNIQUE (`workspace_id`, `id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `business_dashboard_pins` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `user_id` VARCHAR(128) NOT NULL,
  `report_id` BIGINT NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `business_dashboard_pins_key` UNIQUE (`workspace_id`, `user_id`, `report_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `business_dashboard_legacy_ids` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `resource_type` VARCHAR(16) NOT NULL,
  `legacy_id` VARCHAR(36) NOT NULL,
  `folder_id` BIGINT,
  `report_id` BIGINT,
  `created_at` DATETIME(3) DEFAULT (UTC_TIMESTAMP(3)),
  `updated_at` DATETIME(3),
  `created_by_user_id` VARCHAR(128),
  `updated_by_user_id` VARCHAR(128),
  PRIMARY KEY (`id`),
  CONSTRAINT `business_dashboard_legacy_ids_type_check` CHECK ((`resource_type` = 'folder' AND `folder_id` IS NOT NULL AND `report_id` IS NULL) OR (`resource_type` = 'report' AND `folder_id` IS NULL AND `report_id` IS NOT NULL)),
  CONSTRAINT `business_dashboard_legacy_ids_key` UNIQUE (`workspace_id`, `resource_type`, `legacy_id`),
  CONSTRAINT `business_dashboard_legacy_ids_folder_key` UNIQUE (`workspace_id`, `folder_id`),
  CONSTRAINT `business_dashboard_legacy_ids_report_key` UNIQUE (`workspace_id`, `report_id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `data_dictionary_types` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `code` VARBINARY(64) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `structure` VARCHAR(16) NOT NULL,
  `description` VARCHAR(1000),
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `icon` VARCHAR(32),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `data_dictionary_types_code_key` UNIQUE (`code`),
  CONSTRAINT `data_dictionary_types_structure_check` CHECK (`structure` IN ('flat', 'two_level')),
  CONSTRAINT `data_dictionary_types_name_check` CHECK (char_length(trim(`name`)) > 0 AND char_length(`code`) > 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `data_dictionary_values` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `type_id` BIGINT NOT NULL,
  `parent_id` BIGINT,
  `code` VARBINARY(64) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `value_json` JSON,
  `sort_order` INT NOT NULL DEFAULT 0,
  `enabled` BOOLEAN NOT NULL DEFAULT TRUE CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `data_dictionary_values_code_key` UNIQUE (`type_id`, `code`),
  CONSTRAINT `data_dictionary_values_type_id_key` UNIQUE (`type_id`, `id`),
  CONSTRAINT `data_dictionary_values_name_check` CHECK (char_length(trim(`name`)) > 0 AND char_length(`code`) > 0),
  CONSTRAINT `data_dictionary_values_sort_check` CHECK (`sort_order` >= 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `skill_install_git_operations` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `workspace_id` VARCHAR(128) NOT NULL,
  `owner_user_id` VARCHAR(128) NOT NULL,
  `scope_type` VARCHAR(16) NOT NULL,
  `scope_id` VARCHAR(128) NOT NULL,
  `skill_key` VARCHAR(64) NOT NULL,
  `kind` VARCHAR(16) NOT NULL,
  `source` VARCHAR(16) NOT NULL,
  `source_commit` VARCHAR(64),
  `version_number` INT,
  `release_request_id` VARCHAR(128),
  `old_path` VARCHAR(1024),
  `target_path` VARCHAR(1024),
  `payload` JSON NOT NULL,
  `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
  `attempt_count` INT NOT NULL DEFAULT 0,
  `next_attempt_at` DATETIME(3) NOT NULL,
  `last_error` VARCHAR(500),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `skill_install_git_scope_check` CHECK (`scope_type` IN ('user', 'project') AND (`scope_type` <> 'user' OR `owner_user_id` = `scope_id`)),
  CONSTRAINT `skill_install_git_source_check` CHECK (`source` IN ('mine', 'market', 'repository')),
  CONSTRAINT `skill_install_git_kind_check` CHECK ((`kind` = 'install' AND `target_path` IS NOT NULL AND `source_commit` IS NOT NULL) OR (`kind` = 'remove' AND `target_path` IS NULL) OR (`kind` = 'cleanup' AND `target_path` IS NULL AND `old_path` IS NOT NULL)),
  CONSTRAINT `skill_install_git_status_check` CHECK (`status` IN ('pending', 'complete', 'superseded') AND `attempt_count` >= 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `server_work_directories` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `dir_type_code` VARBINARY(64) NOT NULL,
  `directory_path` VARCHAR(4096) NOT NULL,
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `server_work_directories_path_check` CHECK (char_length(trim(`directory_path`)) > 0)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE TABLE `auth_identity_providers` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `provider_code` VARCHAR(64) NOT NULL,
  `display_name` VARCHAR(255) NOT NULL,
  `adapter_type` VARCHAR(64) NOT NULL,
  `issuer` VARBINARY(2048) NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT FALSE CHECK (`enabled` IN (0, 1)),
  `created_at` DATETIME(3) NOT NULL,
  `updated_at` DATETIME(3) NOT NULL,
  `created_by_user_id` VARCHAR(128) NOT NULL,
  `updated_by_user_id` VARCHAR(128) NOT NULL,
  PRIMARY KEY (`id`),
  CONSTRAINT `auth_identity_providers_code_key` UNIQUE (`provider_code`),
  CONSTRAINT `auth_identity_providers_issuer_key` UNIQUE (`issuer`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin;

CREATE INDEX `auth_oidc_flows_expiry` ON `auth_oidc_flows` (`expires_at`);

CREATE INDEX `auth_sessions_active_user` ON `auth_sessions` (`user_id`);

CREATE INDEX `conversation_pinned` ON `conversation_user_states` (`workspace_id`, `user_id`, `pinned_at` DESC, `conversation_id` DESC);

CREATE INDEX `conversation_library_space` ON `conversations` (`workspace_id`, `owner_id`, `library_space_id`, `last_activity_at` DESC, `id` DESC);

CREATE INDEX `conversation_project` ON `conversations` (`workspace_id`, `owner_id`, `project_id`, `last_activity_at` DESC, `id` DESC);

CREATE INDEX `conversation_recent` ON `conversations` (`workspace_id`, `owner_id`, `last_activity_at` DESC, `id` DESC);

CREATE INDEX `execution_jobs_expiry` ON `execution_jobs` (`lease_until`, `turn_id`);

CREATE INDEX `execution_jobs_queue` ON `execution_jobs` (`created_at`, `turn_id`);

CREATE INDEX `message_library_versions` ON `message_files` (`conversation_id`, `library_version_id`);

CREATE INDEX `scheduled_task_runs_recent` ON `scheduled_task_runs` (`task_id`, `started_at` DESC, `turn_id` DESC);

CREATE INDEX `scheduled_tasks_due` ON `scheduled_tasks` (`next_run_at`, `id`);

CREATE INDEX `scheduled_tasks_owner` ON `scheduled_tasks` (`workspace_id`, `owner_id`, `created_at` DESC, `id` DESC);

CREATE UNIQUE INDEX `one_active_turn` ON `turns` (`_one_active_turn`);

CREATE UNIQUE INDEX `users_display_name_key` ON `users` (`display_name`);

CREATE INDEX `business_systems_category` ON `business_systems` (`workspace_id`, `category_id`);

CREATE UNIQUE INDEX `expert_category_default_kind` ON `expert_folders` (`workspace_id`, `_expert_category_default_kind`);

CREATE UNIQUE INDEX `active_expert_code` ON `experts` (`workspace_id`, `_active_expert_code`);

CREATE INDEX `library_feishu_flows_expiry` ON `library_feishu_flows` (`expires_at`);

CREATE INDEX `library_feishu_flows_session` ON `library_feishu_flows` (`session_id`);

CREATE INDEX `library_item_recent` ON `library_item_recents` (`workspace_id`, `user_id`, `used_at` DESC, `item_id` DESC);

CREATE INDEX `library_item_catalog` ON `library_items` (`workspace_id`, `updated_at` DESC, `id` DESC);

CREATE INDEX `library_item_spaces` ON `library_space_items` (`workspace_id`, `item_id`, `space_id`);

CREATE INDEX `library_space_member` ON `library_space_memberships` (`workspace_id`, `user_id`, `space_id`);

CREATE UNIQUE INDEX `library_space_owner` ON `library_space_memberships` (`workspace_id`, `_library_space_owner`);

CREATE UNIQUE INDEX `library_space_name` ON `library_spaces` (`workspace_id`, `source_id`, `_library_space_name`);

CREATE UNIQUE INDEX `market_source_official_kind` ON `market_sources` (`workspace_id`, `_market_source_official_kind`);

CREATE INDEX `market_source_list` ON `market_sources` (`workspace_id`, `enabled`, `sort_order`, `source_code`);

CREATE INDEX `market_item_list` ON `market_items` (`workspace_id`, `kind`, `status`, `published_at` DESC, `id` DESC);

CREATE INDEX `market_item_source_list` ON `market_items` (`workspace_id`, `source_code`, `kind`, `status`, `published_at` DESC, `id` DESC);

CREATE INDEX `market_item_category_list` ON `market_items` (`workspace_id`, `kind`, `status`, `category_key`, `published_at` DESC, `id` DESC);

CREATE INDEX `skill_market_categories_enabled_order` ON `skill_market_categories` (`enabled`, `sort_order`, `category_id`);

CREATE INDEX `managed_skills_owner_list` ON `managed_skills` (`workspace_id`, `owner_user_id`, `archived_at`, `updated_at` DESC, `skill_id`);

CREATE INDEX `managed_skill_releases_category` ON `managed_skill_market_publications` (`category_id`);

CREATE UNIQUE INDEX `skill_install_system_key` ON `managed_skill_installations` (`_skill_install_system_key`);

CREATE INDEX `skill_install_skill` ON `managed_skill_installations` (`skill_id`);

CREATE INDEX `managed_plugins_owner_list` ON `managed_plugins` (`workspace_id`, `owner_user_id`, `archived_at`, `updated_at` DESC, `plugin_id`);

CREATE INDEX `managed_plugin_listings_market` ON `managed_plugin_listings` (`workspace_id`, `enabled`, `published_at` DESC, `plugin_id` DESC);

CREATE INDEX `managed_plugin_installations_plugin` ON `managed_plugin_installations` (`plugin_id`);

CREATE INDEX `home_work_items_recent` ON `home_work_items` (`workspace_id`, `user_id`, `updated_at` DESC, `id` DESC);

CREATE INDEX `business_dashboard_reports_folder` ON `business_dashboard_reports` (`workspace_id`, `folder_id`);

CREATE INDEX `business_dashboard_pins_recent` ON `business_dashboard_pins` (`workspace_id`, `user_id`, `created_at` DESC, `id` DESC);

CREATE INDEX `business_dashboard_pins_report` ON `business_dashboard_pins` (`workspace_id`, `report_id`);

CREATE INDEX `data_dictionary_values_parent_order` ON `data_dictionary_values` (`type_id`, `parent_id`, `sort_order`, `id`);

CREATE INDEX `skill_install_git_location` ON `skill_install_git_operations` (`workspace_id`, `scope_type`, `scope_id`, `skill_key`, `id`);

CREATE INDEX `skill_install_git_due` ON `skill_install_git_operations` (`status`, `next_attempt_at`, `id`);

ALTER TABLE `auth_account_tokens` ADD CONSTRAINT `auth_account_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`);

ALTER TABLE `auth_account_tokens` ADD CONSTRAINT `auth_account_tokens_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `auth_sessions` ADD CONSTRAINT `auth_sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`);

ALTER TABLE `conversation_events` ADD CONSTRAINT `conversation_events_workspace_id_conversation_id_turn_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `turn_id`);

ALTER TABLE `conversation_legacy_ids` ADD CONSTRAINT `conversation_legacy_ids_workspace_id_conversation_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`) REFERENCES `conversations` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `conversation_user_states` ADD CONSTRAINT `conversation_user_states_workspace_id_conversation_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`) REFERENCES `conversations` (`workspace_id`, `id`);

ALTER TABLE `conversation_user_states` ADD CONSTRAINT `conversation_user_states_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `conversations` ADD CONSTRAINT `conversations_workspace_id_library_space_id_fkey` FOREIGN KEY (`workspace_id`, `library_space_id`) REFERENCES `library_spaces` (`workspace_id`, `id`);

ALTER TABLE `conversations` ADD CONSTRAINT `conversations_workspace_id_owner_id_fkey` FOREIGN KEY (`workspace_id`, `owner_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `conversations` ADD CONSTRAINT `conversations_workspace_id_project_id_fkey` FOREIGN KEY (`workspace_id`, `project_id`) REFERENCES `projects` (`workspace_id`, `id`);

ALTER TABLE `execution_jobs` ADD CONSTRAINT `execution_jobs_workspace_id_conversation_id_turn_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `turn_id`);

ALTER TABLE `external_identities` ADD CONSTRAINT `external_identities_issuer_fkey` FOREIGN KEY (`issuer`) REFERENCES `auth_identity_providers` (`issuer`);

ALTER TABLE `external_identities` ADD CONSTRAINT `external_identities_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`);

ALTER TABLE `idempotency_requests` ADD CONSTRAINT `idempotency_requests_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `local_credentials` ADD CONSTRAINT `local_credentials_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`);

ALTER TABLE `message_files` ADD CONSTRAINT `message_files_workspace_id_conversation_id_message_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `message_id`) REFERENCES `messages` (`workspace_id`, `conversation_id`, `message_id`);

ALTER TABLE `message_files` ADD CONSTRAINT `message_files_workspace_id_library_version_id_fkey` FOREIGN KEY (`workspace_id`, `library_version_id`) REFERENCES `library_item_versions` (`workspace_id`, `id`);

ALTER TABLE `messages` ADD CONSTRAINT `messages_workspace_id_conversation_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`) REFERENCES `conversations` (`workspace_id`, `id`);

ALTER TABLE `messages` ADD CONSTRAINT `messages_workspace_id_conversation_id_reply_to_turn_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `reply_to_turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `turn_id`);

ALTER TABLE `provider_threads` ADD CONSTRAINT `provider_threads_workspace_id_conversation_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`) REFERENCES `conversations` (`workspace_id`, `id`);

ALTER TABLE `provider_turn_refs` ADD CONSTRAINT `provider_turn_refs_workspace_id_conversation_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`) REFERENCES `provider_threads` (`workspace_id`, `conversation_id`);

ALTER TABLE `provider_turn_refs` ADD CONSTRAINT `provider_turn_refs_workspace_id_conversation_id_turn_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `turn_id`);

ALTER TABLE `scheduled_task_runs` ADD CONSTRAINT `scheduled_task_runs_task_id_workspace_id_conversation_id_fkey` FOREIGN KEY (`task_id`, `workspace_id`, `conversation_id`) REFERENCES `scheduled_tasks` (`id`, `workspace_id`, `conversation_id`);

ALTER TABLE `scheduled_task_runs` ADD CONSTRAINT `scheduled_task_runs_workspace_id_conversation_id_turn_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `turn_id`);

ALTER TABLE `scheduled_tasks` ADD CONSTRAINT `scheduled_tasks_workspace_id_conversation_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`) REFERENCES `conversations` (`workspace_id`, `id`);

ALTER TABLE `scheduled_tasks` ADD CONSTRAINT `scheduled_tasks_workspace_id_owner_id_fkey` FOREIGN KEY (`workspace_id`, `owner_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `scheduled_task_legacy_ids` ADD CONSTRAINT `scheduled_task_legacy_ids_workspace_task_fkey` FOREIGN KEY (`workspace_id`, `task_id`) REFERENCES `scheduled_tasks` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `turn_library_inputs` ADD CONSTRAINT `turn_library_inputs_workspace_id_conversation_id_turn_id_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `turn_id`);

ALTER TABLE `turn_library_inputs` ADD CONSTRAINT `turn_library_inputs_workspace_id_version_id_fkey` FOREIGN KEY (`workspace_id`, `version_id`) REFERENCES `library_item_versions` (`workspace_id`, `id`);

ALTER TABLE `turns` ADD CONSTRAINT `turns_workspace_id_conversation_id_user_message_id_input_r_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `user_message_id`, `input_role`) REFERENCES `messages` (`workspace_id`, `conversation_id`, `message_id`, `role`);

ALTER TABLE `turns` ADD CONSTRAINT `turns_workspace_id_conversation_id_user_message_id_retry_o_fkey` FOREIGN KEY (`workspace_id`, `conversation_id`, `user_message_id`, `retry_of_turn_id`) REFERENCES `turns` (`workspace_id`, `conversation_id`, `user_message_id`, `turn_id`);

ALTER TABLE `workspace_memberships` ADD CONSTRAINT `workspace_memberships_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`);

ALTER TABLE `workspace_memberships` ADD CONSTRAINT `workspace_memberships_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `business_system_categories` ADD CONSTRAINT `business_system_categories_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `business_systems` ADD CONSTRAINT `business_systems_workspace_id_category_id_fkey` FOREIGN KEY (`workspace_id`, `category_id`) REFERENCES `business_system_categories` (`workspace_id`, `category_id`);

ALTER TABLE `expert_category_initializations` ADD CONSTRAINT `expert_category_initializations_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`) ON DELETE CASCADE;

ALTER TABLE `expert_folders` ADD CONSTRAINT `expert_folders_workspace_id_owner_id_fkey` FOREIGN KEY (`workspace_id`, `owner_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `expert_folder_legacy_ids` ADD CONSTRAINT `expert_folder_legacy_ids_folder_fkey` FOREIGN KEY (`workspace_id`, `folder_id`) REFERENCES `expert_folders` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `expert_pins` ADD CONSTRAINT `expert_pins_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`) ON DELETE CASCADE;

ALTER TABLE `expert_revisions` ADD CONSTRAINT `expert_revisions_workspace_id_expert_id_fkey` FOREIGN KEY (`workspace_id`, `expert_id`) REFERENCES `experts` (`workspace_id`, `id`);

ALTER TABLE `experts` ADD CONSTRAINT `experts_workspace_id_folder_id_fkey` FOREIGN KEY (`workspace_id`, `folder_id`) REFERENCES `expert_folders` (`workspace_id`, `id`);

ALTER TABLE `experts` ADD CONSTRAINT `experts_workspace_id_id_version_fkey` FOREIGN KEY (`workspace_id`, `id`, `version`) REFERENCES `expert_revisions` (`workspace_id`, `expert_id`, `version`);

ALTER TABLE `experts` ADD CONSTRAINT `experts_workspace_id_owner_id_fkey` FOREIGN KEY (`workspace_id`, `owner_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `expert_shares` ADD CONSTRAINT `expert_shares_expert_fkey` FOREIGN KEY (`workspace_id`, `expert_id`) REFERENCES `experts` (`workspace_id`, `id`);

ALTER TABLE `expert_shares` ADD CONSTRAINT `expert_shares_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`) ON DELETE CASCADE;

ALTER TABLE `expert_market_categories` ADD CONSTRAINT `expert_market_categories_domain_fkey` FOREIGN KEY (`domain_id`) REFERENCES `expert_market_domains` (`domain_id`);

ALTER TABLE `expert_market_listings` ADD CONSTRAINT `expert_market_listings_revision_fkey` FOREIGN KEY (`workspace_id`, `expert_id`, `version`) REFERENCES `expert_revisions` (`workspace_id`, `expert_id`, `version`);

ALTER TABLE `expert_market_listings` ADD CONSTRAINT `expert_market_listings_category_fkey` FOREIGN KEY (`category_id`) REFERENCES `expert_market_categories` (`category_id`);

ALTER TABLE `expert_market_installs` ADD CONSTRAINT `expert_market_installs_revision_fkey` FOREIGN KEY (`workspace_id`, `expert_id`, `version`) REFERENCES `expert_revisions` (`workspace_id`, `expert_id`, `version`);

ALTER TABLE `expert_market_installs` ADD CONSTRAINT `expert_market_installs_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`) ON DELETE CASCADE;

ALTER TABLE `expert_availability_events` ADD CONSTRAINT `expert_availability_events_expert_fkey` FOREIGN KEY (`workspace_id`, `expert_id`) REFERENCES `experts` (`workspace_id`, `id`);

ALTER TABLE `expert_availability_events` ADD CONSTRAINT `expert_availability_events_actor_fkey` FOREIGN KEY (`workspace_id`, `actor_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `library_feishu_flows` ADD CONSTRAINT `library_feishu_flows_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `auth_sessions` (`session_id`) ON DELETE CASCADE;

ALTER TABLE `library_feishu_flows` ADD CONSTRAINT `library_feishu_flows_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`) ON DELETE CASCADE;

ALTER TABLE `library_feishu_grants` ADD CONSTRAINT `library_feishu_grants_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`) ON DELETE CASCADE;

ALTER TABLE `library_item_recents` ADD CONSTRAINT `library_item_recents_workspace_id_item_id_fkey` FOREIGN KEY (`workspace_id`, `item_id`) REFERENCES `library_items` (`workspace_id`, `id`);

ALTER TABLE `library_item_recents` ADD CONSTRAINT `library_item_recents_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `library_item_saves` ADD CONSTRAINT `library_item_saves_workspace_id_item_id_fkey` FOREIGN KEY (`workspace_id`, `item_id`) REFERENCES `library_items` (`workspace_id`, `id`);

ALTER TABLE `library_item_saves` ADD CONSTRAINT `library_item_saves_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `library_item_versions` ADD CONSTRAINT `library_item_versions_workspace_id_item_id_fkey` FOREIGN KEY (`workspace_id`, `item_id`) REFERENCES `library_items` (`workspace_id`, `id`);

ALTER TABLE `library_items` ADD CONSTRAINT `library_items_workspace_id_id_version_id_fkey` FOREIGN KEY (`workspace_id`, `id`, `version_id`) REFERENCES `library_item_versions` (`workspace_id`, `item_id`, `id`);

ALTER TABLE `library_items` ADD CONSTRAINT `library_items_workspace_id_source_id_fkey` FOREIGN KEY (`workspace_id`, `source_id`) REFERENCES `library_sources` (`workspace_id`, `id`);

ALTER TABLE `library_legacy_ids` ADD CONSTRAINT `library_legacy_ids_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`) ON DELETE CASCADE;

ALTER TABLE `library_sources` ADD CONSTRAINT `library_sources_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `library_space_items` ADD CONSTRAINT `library_space_items_workspace_id_source_id_item_id_fkey` FOREIGN KEY (`workspace_id`, `source_id`, `item_id`) REFERENCES `library_items` (`workspace_id`, `source_id`, `id`);

ALTER TABLE `library_space_items` ADD CONSTRAINT `library_space_items_workspace_id_source_id_space_id_fkey` FOREIGN KEY (`workspace_id`, `source_id`, `space_id`) REFERENCES `library_spaces` (`workspace_id`, `source_id`, `id`);

ALTER TABLE `library_space_memberships` ADD CONSTRAINT `library_space_memberships_workspace_id_space_id_fkey` FOREIGN KEY (`workspace_id`, `space_id`) REFERENCES `library_spaces` (`workspace_id`, `id`);

ALTER TABLE `library_space_memberships` ADD CONSTRAINT `library_space_memberships_workspace_id_user_id_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `library_spaces` ADD CONSTRAINT `library_spaces_workspace_id_overview_edited_by_fkey` FOREIGN KEY (`workspace_id`, `overview_edited_by`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `library_spaces` ADD CONSTRAINT `library_spaces_workspace_id_source_id_fkey` FOREIGN KEY (`workspace_id`, `source_id`) REFERENCES `library_sources` (`workspace_id`, `id`);

ALTER TABLE `project_catalog_items` ADD CONSTRAINT `project_catalog_items_workspace_id_item_id_fkey` FOREIGN KEY (`workspace_id`, `item_id`) REFERENCES `library_items` (`workspace_id`, `id`);

ALTER TABLE `project_catalog_items` ADD CONSTRAINT `project_catalog_items_workspace_id_project_id_fkey` FOREIGN KEY (`workspace_id`, `project_id`) REFERENCES `projects` (`workspace_id`, `id`);

ALTER TABLE `project_library_files` ADD CONSTRAINT `project_library_files_workspace_id_project_id_fkey` FOREIGN KEY (`workspace_id`, `project_id`) REFERENCES `projects` (`workspace_id`, `id`);

ALTER TABLE `project_pins` ADD CONSTRAINT `project_pins_project_owner_fkey` FOREIGN KEY (`workspace_id`, `project_id`, `user_id`) REFERENCES `projects` (`workspace_id`, `id`, `owner_user_id`);

ALTER TABLE `projects` ADD CONSTRAINT `projects_directory_owner_id_fkey` FOREIGN KEY (`directory_owner_id`) REFERENCES `users` (`user_id`);

ALTER TABLE `projects` ADD CONSTRAINT `projects_workspace_owner_fkey` FOREIGN KEY (`workspace_id`, `owner_user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `projects` ADD CONSTRAINT `projects_workspace_id_personal_owner_id_fkey` FOREIGN KEY (`workspace_id`, `personal_owner_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `projects` ADD CONSTRAINT `projects_workspace_id_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `market_sources` ADD CONSTRAINT `market_sources_workspace_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `market_items` ADD CONSTRAINT `market_items_typed_source_fkey` FOREIGN KEY (`workspace_id`, `source_code`, `kind`, `source_type`) REFERENCES `market_sources` (`workspace_id`, `source_code`, `kind`, `source_type`);

ALTER TABLE `market_items` ADD CONSTRAINT `market_items_skill_fkey` FOREIGN KEY (`workspace_id`, `skill_id`) REFERENCES `managed_skills` (`workspace_id`, `skill_id`);

ALTER TABLE `market_items` ADD CONSTRAINT `market_items_publication_fkey` FOREIGN KEY (`skill_id`, `request_id`) REFERENCES `managed_skill_market_publications` (`skill_id`, `request_id`);

ALTER TABLE `market_item_legacy_ids` ADD CONSTRAINT `market_item_legacy_item_fkey` FOREIGN KEY (`workspace_id`, `item_id`) REFERENCES `market_items` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `repository_skill_snapshots` ADD CONSTRAINT `repo_skill_snapshot_item_fkey` FOREIGN KEY (`workspace_id`, `item_id`) REFERENCES `market_items` (`workspace_id`, `id`);

ALTER TABLE `managed_skill_spaces` ADD CONSTRAINT `managed_skill_spaces_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `managed_skills` ADD CONSTRAINT `managed_skills_space_fkey` FOREIGN KEY (`workspace_id`, `owner_user_id`) REFERENCES `managed_skill_spaces` (`workspace_id`, `user_id`);

ALTER TABLE `managed_skill_installable_versions` ADD CONSTRAINT `managed_skill_versions_skill_fkey` FOREIGN KEY (`skill_id`) REFERENCES `managed_skills` (`skill_id`);

ALTER TABLE `managed_skill_market_publications` ADD CONSTRAINT `managed_skill_releases_category_fkey` FOREIGN KEY (`category_id`) REFERENCES `skill_market_categories` (`category_id`);

ALTER TABLE `managed_skill_market_publications` ADD CONSTRAINT `managed_skill_releases_version_fkey` FOREIGN KEY (`skill_id`, `version_number`) REFERENCES `managed_skill_installable_versions` (`skill_id`, `version_number`);

ALTER TABLE `managed_skill_installations` ADD CONSTRAINT `skill_install_snapshot_fkey` FOREIGN KEY (`workspace_id`, `repository_item_id`, `source_commit`) REFERENCES `repository_skill_snapshots` (`workspace_id`, `item_id`, `commit_sha`);

ALTER TABLE `managed_skill_installations` ADD CONSTRAINT `skill_install_project_fkey` FOREIGN KEY (`workspace_id`, `project_id`) REFERENCES `projects` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `managed_skill_installations` ADD CONSTRAINT `skill_install_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `managed_skill_installations` ADD CONSTRAINT `skill_install_skill_fkey` FOREIGN KEY (`workspace_id`, `skill_id`) REFERENCES `managed_skills` (`workspace_id`, `skill_id`);

ALTER TABLE `managed_skill_installations` ADD CONSTRAINT `skill_install_version_fkey` FOREIGN KEY (`skill_id`, `version_number`) REFERENCES `managed_skill_installable_versions` (`skill_id`, `version_number`);

ALTER TABLE `managed_skill_installations` ADD CONSTRAINT `skill_install_release_fkey` FOREIGN KEY (`skill_id`, `release_request_id`) REFERENCES `managed_skill_market_publications` (`skill_id`, `request_id`);

ALTER TABLE `managed_plugins` ADD CONSTRAINT `managed_plugins_space_fkey` FOREIGN KEY (`workspace_id`, `owner_user_id`) REFERENCES `managed_skill_spaces` (`workspace_id`, `user_id`);

ALTER TABLE `managed_plugin_versions` ADD CONSTRAINT `managed_plugin_versions_plugin_fkey` FOREIGN KEY (`plugin_id`) REFERENCES `managed_plugins` (`plugin_id`);

ALTER TABLE `managed_plugin_releases` ADD CONSTRAINT `managed_plugin_releases_version_fkey` FOREIGN KEY (`plugin_id`, `version_number`) REFERENCES `managed_plugin_versions` (`plugin_id`, `version_number`);

ALTER TABLE `managed_plugin_listings` ADD CONSTRAINT `managed_plugin_listings_plugin_fkey` FOREIGN KEY (`workspace_id`, `plugin_id`) REFERENCES `managed_plugins` (`workspace_id`, `plugin_id`);

ALTER TABLE `managed_plugin_listings` ADD CONSTRAINT `managed_plugin_listings_release_fkey` FOREIGN KEY (`plugin_id`, `request_id`) REFERENCES `managed_plugin_releases` (`plugin_id`, `request_id`);

ALTER TABLE `managed_plugin_installations` ADD CONSTRAINT `managed_plugin_installations_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `managed_plugin_installations` ADD CONSTRAINT `managed_plugin_installations_plugin_fkey` FOREIGN KEY (`workspace_id`, `plugin_id`) REFERENCES `managed_plugins` (`workspace_id`, `plugin_id`);

ALTER TABLE `managed_plugin_installations` ADD CONSTRAINT `managed_plugin_installations_version_fkey` FOREIGN KEY (`plugin_id`, `version_number`) REFERENCES `managed_plugin_versions` (`plugin_id`, `version_number`);

ALTER TABLE `managed_plugin_installations` ADD CONSTRAINT `managed_plugin_installations_release_fkey` FOREIGN KEY (`plugin_id`, `release_request_id`) REFERENCES `managed_plugin_releases` (`plugin_id`, `request_id`);

ALTER TABLE `home_work_items` ADD CONSTRAINT `home_work_items_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`);

ALTER TABLE `home_work_item_legacy_ids` ADD CONSTRAINT `home_work_item_legacy_ids_work_item_fkey` FOREIGN KEY (`workspace_id`, `user_id`, `work_item_id`) REFERENCES `home_work_items` (`workspace_id`, `user_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `business_dashboard_folders` ADD CONSTRAINT `business_dashboard_folders_workspace_fkey` FOREIGN KEY (`workspace_id`) REFERENCES `workspaces` (`workspace_id`);

ALTER TABLE `business_dashboard_reports` ADD CONSTRAINT `business_dashboard_reports_folder_fkey` FOREIGN KEY (`workspace_id`, `folder_id`) REFERENCES `business_dashboard_folders` (`workspace_id`, `id`);

ALTER TABLE `business_dashboard_pins` ADD CONSTRAINT `business_dashboard_pins_member_fkey` FOREIGN KEY (`workspace_id`, `user_id`) REFERENCES `workspace_memberships` (`workspace_id`, `user_id`) ON DELETE CASCADE;

ALTER TABLE `business_dashboard_pins` ADD CONSTRAINT `business_dashboard_pins_report_fkey` FOREIGN KEY (`workspace_id`, `report_id`) REFERENCES `business_dashboard_reports` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `business_dashboard_legacy_ids` ADD CONSTRAINT `business_dashboard_legacy_ids_folder_fkey` FOREIGN KEY (`workspace_id`, `folder_id`) REFERENCES `business_dashboard_folders` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `business_dashboard_legacy_ids` ADD CONSTRAINT `business_dashboard_legacy_ids_report_fkey` FOREIGN KEY (`workspace_id`, `report_id`) REFERENCES `business_dashboard_reports` (`workspace_id`, `id`) ON DELETE CASCADE;

ALTER TABLE `data_dictionary_values` ADD CONSTRAINT `data_dictionary_values_type_fkey` FOREIGN KEY (`type_id`) REFERENCES `data_dictionary_types` (`id`);

ALTER TABLE `data_dictionary_values` ADD CONSTRAINT `data_dictionary_values_parent_fkey` FOREIGN KEY (`type_id`, `parent_id`) REFERENCES `data_dictionary_values` (`type_id`, `id`);

DELIMITER //
CREATE TRIGGER `skill_install_scope_check_insert` BEFORE INSERT ON `managed_skill_installations` FOR EACH ROW
BEGIN
  IF ((NEW.`scope_type` = 'user' AND NEW.`user_id` IS NOT NULL AND NEW.`project_id` IS NULL AND NEW.`workspace_id` IS NOT NULL) OR (NEW.`scope_type` = 'project' AND NEW.`user_id` IS NULL AND NEW.`project_id` IS NOT NULL AND NEW.`workspace_id` IS NOT NULL) OR (NEW.`scope_type` = 'system' AND NEW.`workspace_id` IS NULL AND NEW.`user_id` IS NULL AND NEW.`project_id` IS NULL)) IS NOT TRUE THEN
    SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 3819, MESSAGE_TEXT = 'skill_install_scope_check';
  END IF;
END//
DELIMITER ;

DELIMITER //
CREATE TRIGGER `skill_install_scope_check_update` BEFORE UPDATE ON `managed_skill_installations` FOR EACH ROW
BEGIN
  IF ((NEW.`scope_type` = 'user' AND NEW.`user_id` IS NOT NULL AND NEW.`project_id` IS NULL AND NEW.`workspace_id` IS NOT NULL) OR (NEW.`scope_type` = 'project' AND NEW.`user_id` IS NULL AND NEW.`project_id` IS NOT NULL AND NEW.`workspace_id` IS NOT NULL) OR (NEW.`scope_type` = 'system' AND NEW.`workspace_id` IS NULL AND NEW.`user_id` IS NULL AND NEW.`project_id` IS NULL)) IS NOT TRUE THEN
    SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 3819, MESSAGE_TEXT = 'skill_install_scope_check';
  END IF;
END//
DELIMITER ;

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety', '质量安全', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'quality-safety');

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-manufacturing', '供应制造', 2, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'supply-manufacturing');

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-logistics', '供应物流', 3, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'supply-logistics');

INSERT INTO expert_market_domains (domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-chain', '供应链', 4, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_domains WHERE domain_id = 'supply-chain');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-planning', 'quality-safety', '质量策划', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-planning');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-control', 'quality-safety', '质量控制', 2, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-control');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-improvement', 'quality-safety', '质量改进', 3, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-improvement');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'quality-safety-data-analysis', 'quality-safety', '质量数据分析', 4, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'quality-safety-data-analysis');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-manufacturing-general', 'supply-manufacturing', '通用', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'supply-manufacturing-general');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-logistics-general', 'supply-logistics', '通用', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'supply-logistics-general');

INSERT INTO expert_market_categories (category_id, domain_id, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'supply-chain-general', 'supply-chain', '通用', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM expert_market_categories WHERE category_id = 'supply-chain-general');

INSERT INTO managed_skill_installations
  (skill_id, scope_type, source, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'skill-creator', 'system', 'system', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM managed_skill_installations WHERE scope_type = 'system' AND skill_id = 'skill-creator');

INSERT INTO managed_skill_installations
  (skill_id, scope_type, source, installed_at, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'skill-installer', 'system', 'system', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM managed_skill_installations WHERE scope_type = 'system' AND skill_id = 'skill-installer');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'development', '开发', '开发', 10, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'development');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'testing', '测试', '测试', 20, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'testing');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'operations', '运维', '运维', 30, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'operations');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'data-analysis', '数据分析', '数据分析', 40, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'data-analysis');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'office', '办公', '办公', 50, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'office');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'collaboration', '协作', '协作', 60, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'collaboration');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'review', '审核', '审核', 70, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'review');

INSERT INTO skill_market_categories (category_id, name, name_key, sort_order, enabled, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'other', '其他', '其他', 80, true, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM skill_market_categories WHERE category_id = 'other');

INSERT INTO data_dictionary_types (code, name, structure, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT 'sys_server_dir_type', '系统配置-目录类型', 'flat', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM data_dictionary_types WHERE code = 'sys_server_dir_type');

INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, 'skill_repo_dir', 'skill仓库目录', 10, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = 'skill_repo_dir');

INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, 'plugin_repo_dir', 'plugin仓库目录', 20, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = 'plugin_repo_dir');

INSERT INTO data_dictionary_values (type_id, code, name, sort_order, created_at, updated_at, created_by_user_id, updated_by_user_id)
SELECT t.id, 'project-root-dir', '项目根目录', 30, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system' FROM data_dictionary_types t
WHERE t.code = 'sys_server_dir_type' AND NOT EXISTS (SELECT 1 FROM data_dictionary_values v WHERE v.type_id = t.id AND v.code = 'project-root-dir');

INSERT INTO schema_migrations (version, created_at, updated_at, created_by_user_id, updated_by_user_id)
    VALUES (66, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'system', 'system');
