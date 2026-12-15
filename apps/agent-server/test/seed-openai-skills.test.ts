import { isBuiltin } from 'node:module'
import { expect, test } from 'vitest'
import { openDatabase } from '../src/adapters/persistence/database.js'
import { seedOpenAiSkills } from '../src/adapters/persistence/seed-openai-skills.js'

const engines = [
  { engine: 'postgres', databaseUrl: undefined },
  ...(isBuiltin('node:sqlite') ? [{ engine: 'sqlite', databaseUrl: 'sqlite::memory:' }] : []),
]

test.for(engines)('imports one curated openai-docs and preserves operator edits on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  t.onTestFinished(() => database.close())
  const first = await seedOpenAiSkills(database)
  expect(first.skipped).toEqual([{ skillCode: 'openai-docs', repoPath: '.system/openai-docs', keptPath: '.curated/openai-docs' }])
  const docs = () => database.transaction(tx => tx.rows("SELECT repo_path, title FROM market_items WHERE skill_code = 'openai-docs'"))
  expect(await docs()).toEqual([{ repo_path: '.curated/openai-docs', title: 'openai-docs' }])
  await database.transaction(tx => tx.run("UPDATE market_items SET title = '自定义', repo_path = 'custom/path' WHERE skill_code = 'openai-docs'"))
  expect(await seedOpenAiSkills(database)).toEqual({ ...first, inserted: 0, existing: first.inserted })
  expect(await docs()).toEqual([{ repo_path: 'custom/path', title: '自定义' }])
})

test.for(engines)('reports conflicts with other skill directories and rolls back partial imports on $engine', async ({ databaseUrl }, t) => {
  const database = await openDatabase({ databaseUrl })
  t.onTestFinished(() => database.close())
  await database.transaction(async tx => {
    await tx.run(`INSERT INTO market_sources (source_code, kind, name, git_provider, repo_url, default_branch)
      VALUES ('openai-skills', 'skill', 'OpenAI Skills', 'github', 'https://github.com/openai/skills/tree/main/skills', 'main')`)
    await tx.run(`INSERT INTO market_items (source_code, kind, skill_code, title, summary, tags, repo_path)
      VALUES ('openai-skills', 'skill', 'openai-docs', '手动创建', '第三方目录', $1, 'different/path')`, [[]])
  })
  await expect(seedOpenAiSkills(database)).rejects.toThrow(/openai-docs.*different\/path/)
  expect(await database.transaction(tx => tx.rows('SELECT repo_path, title FROM market_items')))
    .toEqual([{ repo_path: 'different/path', title: '手动创建' }])
})
