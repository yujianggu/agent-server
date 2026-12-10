import { sqliteUserTableStatements } from '../../../schema/index.mjs'
import { usernameFromDisplayName } from '../../modules/auth/username.js'
import type { Engine, Transaction } from './database.js'

type LegacyUser = { id: string | number; display_name: string; verified_email: string | null }

function allocateUsernames(users: LegacyUser[]) {
  const names = new Map<LegacyUser['id'], string>()
  const used = new Set<string>()
  for (const user of users) {
    const candidate = usernameFromDisplayName(user.display_name)
    if (!candidate || used.has(candidate)) continue
    names.set(user.id, candidate)
    used.add(candidate)
  }
  for (const user of users) {
    if (names.has(user.id)) continue
    const base = 'user_' + user.id
    let candidate = base
    let suffix = 0
    while (used.has(candidate)) candidate = base + '_' + ++suffix
    names.set(user.id, candidate)
    used.add(candidate)
  }
  return names
}

const usernameFormat = '^[a-z0-9][a-z0-9._-]{0,63}$'
const postgresUsernameDefault = "('user_' || replace(gen_random_uuid()::text, '-', ''))"
const mysqlUsernameDefault = "(CONCAT('user_', REPLACE(UUID(), '-', '')))"
const roles = "platform_role IN ('member', 'admin')"
const legacyColumns = 'id, user_id, display_name, active, auth_version, created_at, updated_at, created_by_user_id, updated_by_user_id'

function platformRole(user: LegacyUser) {
  // Match the verified mailbox used by v57's admin gate during this migration only.
  return user.verified_email === 'yuwujian@lixiang.com' ? 'admin' : 'member'
}

async function rebuildSqliteUsers(tx: Transaction, users: LegacyUser[], names: Map<LegacyUser['id'], string>) {
  // Rebuild the parent with its original ids. Deferred references temporarily
  // point at the missing table during the swap; check them before committing.
  await tx.exec('PRAGMA defer_foreign_keys = ON')
  const [definition, ...indexes] = sqliteUserTableStatements()
  await tx.exec(definition!.replace('CREATE TABLE "users"', 'CREATE TABLE "users_v58"'))
  for (const user of users) {
    await tx.run(`INSERT INTO users_v58 (${legacyColumns}, username, platform_role)
      SELECT ${legacyColumns}, $2, $3 FROM users WHERE id = $1`, [user.id, names.get(user.id), platformRole(user)])
  }
  await tx.exec('DROP TABLE users')
  await tx.exec('ALTER TABLE users_v58 RENAME TO users')
  for (const index of indexes) await tx.exec(index)
  if ((await tx.rows('PRAGMA foreign_key_check')).length) throw new UserProfileMigrationError('Foreign key check failed during users migration.')
  await tx.exec('PRAGMA defer_foreign_keys = OFF')
}

export class UserProfileMigrationError extends Error {}

export async function migrateUserProfiles(tx: Transaction, engine: Engine) {
  // Lock parent rows until username, role, and table constraints are published together.
  if (engine === 'postgres') await tx.exec('LOCK TABLE users IN ACCESS EXCLUSIVE MODE')
  const users = await tx.rows<LegacyUser>(`SELECT u.id, u.display_name, c.email AS verified_email FROM users u
    LEFT JOIN local_credentials c ON u.user_id = c.user_id AND c.verified_at IS NOT NULL ORDER BY u.id`)
  if (users.some(user => [...user.display_name].length > 255)) {
    throw new UserProfileMigrationError('Cannot upgrade users: shorten display names longer than 255 characters, then restart.')
  }
  const names = allocateUsernames(users)

  if (engine === 'sqlite') return rebuildSqliteUsers(tx, users, names)
  if (engine === 'postgres') {
    await tx.exec(`ALTER TABLE users ADD COLUMN username TEXT, ADD COLUMN avatar_key TEXT,
      ADD COLUMN platform_role TEXT NOT NULL DEFAULT 'member', ADD COLUMN last_login_at TIMESTAMP(3),
      ADD CONSTRAINT display_name_portable_length CHECK (char_length(display_name) <= 255),
      ADD CONSTRAINT avatar_key_portable_length CHECK (char_length(avatar_key) <= 512),
      ADD CONSTRAINT users_platform_role_check CHECK (${roles})`)
  } else {
    // MySQL commits each ALTER. These two DDL statements are atomic separately;
    // a restart can resume after column creation or after the final constraints.
    const [column] = await tx.rows<{ nullable: string }>(`SELECT is_nullable AS nullable FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'username'`)
    if (column?.nullable === 'NO') return
    if (!column) await tx.exec(`ALTER TABLE users ADD COLUMN username VARCHAR(64),
      ADD COLUMN avatar_key VARCHAR(512), ADD COLUMN platform_role VARCHAR(16) NOT NULL DEFAULT 'member',
      ADD COLUMN last_login_at DATETIME(3), ADD CONSTRAINT users_platform_role_check CHECK (${roles})`)
  }
  for (const user of users) {
    await tx.run('UPDATE users SET username = $2, platform_role = $3 WHERE id = $1', [user.id, names.get(user.id), platformRole(user)])
  }
  if (engine === 'postgres') {
    await tx.exec(`ALTER TABLE users ALTER COLUMN username SET NOT NULL, ALTER COLUMN username SET DEFAULT ${postgresUsernameDefault},
      ADD CONSTRAINT users_username_key UNIQUE (username), ADD CONSTRAINT users_username_format CHECK (username ~ '${usernameFormat}')`)
  } else {
    await tx.exec(`ALTER TABLE users MODIFY COLUMN username VARCHAR(64) NOT NULL DEFAULT ${mysqlUsernameDefault},
      ADD CONSTRAINT users_username_key UNIQUE (username), ADD CONSTRAINT users_username_format CHECK (username REGEXP '${usernameFormat}')`)
  }
}
