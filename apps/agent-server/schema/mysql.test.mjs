import assert from 'node:assert/strict'
import test from 'node:test'
import { renderMysql } from './mysql.mjs'

test('creates all tables before adding immediate foreign keys and keeps generated inputs checkable', () => {
  const sql = renderMysql([
    {
      name: 'experts',
      columns: [
        { name: 'id', type: 'bigint', nullable: false, identity: true },
        { name: 'version', type: 'integer', nullable: false },
        { name: 'input_role', type: 'text', nullable: true, limit: 32, generatedValue: 'user' },
        { name: 'created_at', type: 'instant', nullable: false, precision: 3, default: { now: true } },
        { name: 'label', type: 'text', nullable: false, default: '' },
      ],
      constraints: [
        { name: 'experts_pkey', kind: 'primary', columns: ['id'] },
        { name: 'experts_version_fkey', kind: 'foreign', columns: ['version'],
          references: { table: 'expert_revisions', columns: ['version'] }, deferred: true },
      ],
      indexes: [],
    },
    {
      name: 'expert_revisions', columns: [{ name: 'version', type: 'integer', nullable: false }],
      constraints: [{ name: 'expert_revisions_pkey', kind: 'primary', columns: ['version'] }], indexes: [],
    },
  ])
  assert.match(sql, /`id` BIGINT NOT NULL AUTO_INCREMENT/)
  assert.match(sql, /`version` INT,\n/)
  assert.match(sql, /`input_role` VARCHAR\(32\) NOT NULL DEFAULT 'user' CHECK \(`input_role` = 'user'\)/)
  assert.match(sql, /`created_at` DATETIME\(3\) NOT NULL DEFAULT \(UTC_TIMESTAMP\(3\)\)/)
  assert.match(sql, /`label` LONGTEXT NOT NULL DEFAULT \(''\)/)
  assert.match(sql, /CREATE TABLE `expert_revisions`[\s\S]*ALTER TABLE `experts` ADD CONSTRAINT `experts_version_fkey` FOREIGN KEY/)
  assert.doesNotMatch(sql, /DEFERRABLE/)
})

test('enforces conditional uniqueness with a nullable generated index part', () => {
  const sql = renderMysql([{
    name: 'library_spaces',
    columns: [
      { name: 'workspace_id', type: 'uuid', nullable: false },
      { name: 'remote_key', type: 'text', nullable: true, byteLimit: 2048 },
      { name: 'name', type: 'text', nullable: false, limit: 160 },
      { name: 'archived_at', type: 'instant', nullable: true },
    ],
    constraints: [
      { name: 'named_space', kind: 'check', expression: "char_length(trim(name)) > 0 AND name <> 'name'" },
    ],
    indexes: [
      { name: 'active_names', unique: true, columns: ['workspace_id', 'lower(name)'], where: 'archived_at IS NULL' },
      { name: 'recent_spaces', unique: false, columns: ['workspace_id', 'archived_at DESC'], where: 'archived_at IS NOT NULL' },
    ],
  }])
  assert.match(sql, /`_active_names` VARCHAR\(160\) GENERATED ALWAYS AS \(CASE WHEN `archived_at` IS NULL THEN lower\(`name`\) ELSE NULL END\) VIRTUAL/)
  assert.match(sql, /CREATE UNIQUE INDEX `active_names` ON `library_spaces` \(`workspace_id`, `_active_names`\)/)
  assert.match(sql, /CREATE INDEX `recent_spaces` ON `library_spaces` \(`workspace_id`, `archived_at` DESC\);/)
  assert.match(sql, /CHECK \(char_length\(trim\(`name`\)\) > 0 AND `name` <> 'name'\)/)
  assert.match(sql, /`remote_key` VARBINARY\(2048\)/)
})
