import type { DataDictionaryValue } from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import type { Database, Transaction } from './database.js'

const directoryDictionary = 'sys_server_dir_type'
type DirectoryRow = { id: string | number; dir_type_code: string; name: string; directory_path: string }
const records = `SELECT d.id, d.dir_type_code, COALESCE(v.name, d.dir_type_code) AS name, d.directory_path
  FROM server_work_directories d LEFT JOIN data_dictionary_types t ON t.code = $1
  LEFT JOIN data_dictionary_values v ON v.type_id = t.id AND v.code = d.dir_type_code`
const enabledValues = `FROM data_dictionary_types t JOIN data_dictionary_values v ON v.type_id = t.id
  LEFT JOIN data_dictionary_values parent ON parent.id = v.parent_id`
const enabled = 't.code = $1 AND t.enabled = TRUE AND v.enabled = TRUE AND (v.parent_id IS NULL OR parent.enabled = TRUE)'
const notFound = () => new ServiceError('NOT_FOUND', 404)

function view(row: DirectoryRow) {
  return { id: String(row.id), dirTypeCode: row.dir_type_code, name: row.name, directoryPath: row.directory_path }
}

function idParam(tx: Transaction, placeholder: string) {
  return tx.engine === 'mysql' ? `CAST(${placeholder} AS SIGNED)` : `CAST(${placeholder} AS BIGINT)`
}

async function readRecord(tx: Transaction, id: string) {
  const [row] = await tx.rows<DirectoryRow>(`${records} WHERE d.id = ${idParam(tx, '$2')}`, [directoryDictionary, id])
  if (!row) throw notFound()
  return view(row)
}

async function validateType(tx: Transaction, code: string) {
  // Serialize type validation with dictionary edits/imports so a checked value survives the write.
  await tx.rows('SELECT id FROM data_dictionary_types WHERE code = $1 FOR UPDATE', [directoryDictionary])
  const [value] = await tx.rows(`SELECT v.id ${enabledValues} WHERE ${enabled} AND v.code = $2`, [directoryDictionary, code])
  if (!value) throw new ServiceError('WORK_DIRECTORY_TYPE_INVALID', 400)
}

export async function protectWorkDirectoryReferences(tx: Transaction, type: string, enabled: boolean,
  values: Pick<DataDictionaryValue, 'code' | 'enabled' | 'parentCode'>[]) {
  if (type !== directoryDictionary) return
  const roots = new Set(values.filter(v => v.enabled && v.parentCode === null).map(v => v.code))
  const available = new Set(values.filter(v => enabled && v.enabled && (v.parentCode === null || roots.has(v.parentCode))).map(v => v.code))
  const referenced = await tx.rows<{ dir_type_code: string }>('SELECT DISTINCT dir_type_code FROM server_work_directories')
  if (referenced.some(row => !available.has(row.dir_type_code))) throw new ServiceError('DICTIONARY_VALUE_IN_USE', 409)
}

export class WorkDirectoryRepository {
  constructor(private readonly database: Database) {}

  list() {
    return this.database.transaction(async tx => {
      const rows = await tx.rows<DirectoryRow>(`${records} ORDER BY d.id DESC`, [directoryDictionary])
      const types = await tx.rows<{ code: string; name: string }>(
        `SELECT v.code, v.name ${enabledValues} WHERE ${enabled} ORDER BY v.sort_order, v.code`, [directoryDictionary])
      return { items: rows.map(view), types }
    })
  }

  get(id: string) {
    return this.database.transaction(tx => readRecord(tx, id))
  }

  configured(): Promise<Record<string, string>> {
    return this.database.transaction(async tx => {
      // Ordered oldest first so the most recently saved row for each type supplies the runtime root.
      const rows = await tx.rows<{ dir_type_code: string; directory_path: string }>(
        `SELECT d.dir_type_code, d.directory_path ${enabledValues} JOIN server_work_directories d ON d.dir_type_code = v.code
         WHERE ${enabled} ORDER BY d.updated_at, d.id`, [directoryDictionary])
      return Object.fromEntries(rows.map(row => [row.dir_type_code, row.directory_path]))
    })
  }

  create(code: string, path: string) {
    return this.database.transaction(async tx => {
      await validateType(tx, code)
      const insert = 'INSERT INTO server_work_directories (dir_type_code, directory_path) VALUES ($1, $2)'
      if (tx.engine === 'mysql') await tx.run(insert, [code, path])
      const [row] = tx.engine === 'mysql'
        ? await tx.rows<{ id: number | string }>('SELECT LAST_INSERT_ID() AS id')
        : await tx.rows<{ id: number | string }>(insert + ' RETURNING id', [code, path])
      return readRecord(tx, String(row!.id))
    })
  }

  update(id: string, code: string, path: string) {
    return this.database.transaction(async tx => {
      await validateType(tx, code)
      await tx.run(`UPDATE server_work_directories SET dir_type_code = $2, directory_path = $3 WHERE id = ${idParam(tx, '$1')}`, [id, code, path])
      return readRecord(tx, id)
    })
  }

  remove(id: string) {
    return this.database.transaction(async tx => {
      const count = await tx.run(`DELETE FROM server_work_directories WHERE id = ${idParam(tx, '$1')}`, [id])
      if (!count) throw notFound()
    })
  }
}
