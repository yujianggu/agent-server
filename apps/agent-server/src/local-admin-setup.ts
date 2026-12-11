import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootstrapLocalAdmin, localAdminEmail } from './adapters/persistence/auth-accounts.js'
import type { Database } from './adapters/persistence/database.js'

// Only the file path is logged. The one-time credential stays in the owner's private directory.
export async function prepareLocalAdminSetup(database: Database, origin: string) {
  let directory: string | undefined
  try {
    await bootstrapLocalAdmin(database, async grant => {
      directory = await mkdtemp(join(tmpdir(), 'agent-admin-setup-'))
      const link = new URL('/login', origin)
      link.hash = new URLSearchParams({ invite: grant.token }).toString()
      const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<title>本地管理员首次登录</title>
<h1>本地管理员首次登录</h1>
<p>为 ${localAdminEmail} 设置密码后，可使用 admin 或该邮箱登录。</p>
<p><a href="${link.href}">设置管理员密码</a></p>
<p>此链接仅可使用一次，有效期为 48 小时。</p></html>\n`
      await writeFile(join(directory, 'setup.html'), html, { flag: 'wx', mode: 0o600 })
    })
    return directory && join(directory, 'setup.html')
  } catch (error) {
    if (directory) await rm(directory, { recursive: true, force: true })
    throw error
  }
}
