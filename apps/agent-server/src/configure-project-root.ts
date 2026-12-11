import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { databaseTarget, openDatabase, type Database } from './adapters/persistence/database.js'
import { DataDictionaryRepository } from './adapters/persistence/data-dictionaries.js'
import { IncompatibleDatabaseSchemaError } from './adapters/persistence/initialize.js'
import { WorkDirectoryRepository } from './adapters/persistence/work-directories.js'
import { defaultDataDirectory } from './auth-config.js'
import { ServiceError } from './service-error.js'
import { projectRootCode, projectRootPath, validateProjectRoot } from './work-directory-runtime.js'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const dictionaryCode = 'sys_server_dir_type'

async function restoreProjectRootType(database: Database) {
  const dictionaries = new DataDictionaryRepository(database)
  const type = await dictionaries.detail(dictionaryCode).catch(error => {
    if (!(error instanceof ServiceError) || error.code !== 'NOT_FOUND') throw error
    return dictionaries.create({ code: dictionaryCode, name: '系统配置-目录类型', structure: 'flat' })
  })
  if (!type.values.some(({ code }) => code === projectRootCode)) {
    await dictionaries.addValue(dictionaryCode, { code: projectRootCode, name: '项目根目录', sortOrder: 30 })
  }
}

export async function configureProjectRoot(path: string | undefined, env: NodeJS.ProcessEnv) {
  const directory = projectRootPath(path)
  const defaultDir = defaultDataDirectory(env.AGENT_AUTH_MODE ?? 'development', env.AGENT_PROVIDER ?? 'codex')
  const dataDir = resolve(repoRoot, env.AGENT_DATA_DIR ?? defaultDir)
  const databaseOptions = { databaseUrl: env.DATABASE_URL, dataDir }
  const target = databaseTarget(databaseOptions)
  const paths = [dataDir]
  if (target.engine === 'sqlite' && target.path !== ':memory:') paths.push(target.path)
  await validateProjectRoot(directory, paths)
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  const database = await openDatabase(databaseOptions)
  try {
    const repository = new WorkDirectoryRepository(database)
    if ((await repository.configured())[projectRootCode] !== directory) {
      await restoreProjectRootType(database)
      await repository.create(projectRootCode, directory)
    }
  } finally { await database.close() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void configureProjectRoot(process.argv[2], process.env).catch(error => {
    process.exitCode = 1
    if (error instanceof IncompatibleDatabaseSchemaError) {
      console.error(error.message)
      return
    }
    const reason = error instanceof ServiceError ? error.details?.workDirectory?.reason ?? error.code : undefined
    const help = reason === 'WORK_DIRECTORY_TYPE_INVALID' ? `Check that ${dictionaryCode} and ${projectRootCode} are enabled.`
      : 'Usage: npm run config:project-root -- /absolute/path'
    console.error(`Could not save ${projectRootCode}${reason ? ` (${reason})` : ''}. ${help}`)
  })
}
