import { expect, it } from 'vitest'
import { databaseTarget } from '../src/adapters/persistence/database.js'

it('selects an explicit engine without falling back on malformed configuration', () => {
  expect(databaseTarget({ dataDir: 'test' })).toEqual({ engine: 'pglite', path: 'test' })
  for (const protocol of ['mysql', 'postgres', 'postgresql']) {
    const databaseUrl = `${protocol}://localhost/test`
    expect(databaseTarget({ databaseUrl }).engine).toBe(protocol === 'mysql' ? 'mysql' : 'postgres')
  }
  expect(databaseTarget({ databaseUrl: 'sqlite::memory:' })).toEqual({ engine: 'sqlite', path: ':memory:' })
  expect(databaseTarget({ databaseUrl: 'sqlite:///tmp/test.db' })).toEqual({ engine: 'sqlite', path: '/tmp/test.db' })
  for (const databaseUrl of ['sqlite:', 'sqlite:./agent.db', 'sqlite://remote/x', 'sqlite:file?mode=ro', 'other://host/db', 'mysql://host', 'mysql://host/db?multipleStatements=true']) {
    expect(() => databaseTarget({ databaseUrl })).toThrow()
  }
})
