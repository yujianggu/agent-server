import { createHash } from 'node:crypto'
import {
  dataDictionaryMaxBytes, dataDictionaryMaxValues,
  type CreateDataDictionaryInput, type CreateDataDictionaryValueInput, type DataDictionaryDetail,
  type DataDictionaryDocument, type DataDictionaryImportPreview, type DataDictionaryJson,
  type DataDictionarySummary, type DataDictionaryValue, type UpdateDataDictionaryInput, type UpdateDataDictionaryValueInput,
} from '@agent-server/protocol'
import { ServiceError } from '../../service-error.js'
import { protectWorkDirectoryReferences } from './work-directories.js'
import type { Database, Transaction } from './database.js'

type Id = number | string
type DictionaryType = Omit<DataDictionarySummary, 'valueCount'>
type DictionaryRow = DictionaryType & { id: Id; created_at: string | Date; value_count: number }
type EntryRow = {
  id: Id; code: string; name: string; enabled: boolean; parent_code: string | null
  parent_id: Id | null; json_text: string | null; sort_order: number
}
type TransferType = DataDictionaryDocument['type']
type DictionaryLock = 'FOR UPDATE' | 'FOR SHARE'

const notFound = () => new ServiceError('NOT_FOUND', 404)
const changed = () => new ServiceError('DICTIONARY_IMPORT_CHANGED', 409)
const invalidParent = () => new ServiceError('DICTIONARY_INVALID_PARENT', 400)
const codeTaken = () => new ServiceError('DICTIONARY_CODE_TAKEN', 409)
const tooLarge = () => new ServiceError('REQUEST_TOO_LARGE', 413)

async function mapUnique<T>(write: () => Promise<T>, conflict = codeTaken): Promise<T> {
  try { return await write() } catch (error) {
    if ((error as { code?: string }).code === '23505') throw conflict()
    throw error
  }
}

function info({ code, name, structure, description, enabled, icon }: DictionaryRow): DictionaryType {
  return { code, name, structure, description, enabled, icon }
}

function valueView(row: EntryRow): DataDictionaryValue {
  return { code: row.code, name: row.name, parentCode: row.parent_code, enabled: row.enabled, sortOrder: row.sort_order,
    valueJson: row.json_text === null ? null : JSON.parse(row.json_text) as DataDictionaryJson }
}

function jsonParameter(value: DataDictionaryJson) {
  return value === null ? null : JSON.stringify(value)
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, child]) => JSON.stringify(key) + ':' + canonicalJson(child)).join(',') + '}'
  }
  return JSON.stringify(value)
}

function normalizedTransfer(type: TransferType) {
  return { ...type, description: type.description || null,
    values: [...type.values].sort((left, right) => left.code < right.code ? -1 : left.code > right.code ? 1 : 0) }
}

function checkCapacity(type: TransferType) {
  if (type.values.length > dataDictionaryMaxValues
    || Buffer.byteLength(JSON.stringify({ schemaVersion: 1, type })) > dataDictionaryMaxBytes) throw tooLarge()
}

function importPlan(current: TransferType | null, next: TransferType): DataDictionaryImportPreview {
  if (current && current.structure !== next.structure) throw new ServiceError('DICTIONARY_STRUCTURE_CONFLICT', 409)
  const previous = new Map((current?.values ?? []).map(value => [value.code, canonicalJson(value)]))
  const incoming = new Map(next.values.map(value => [value.code, canonicalJson(value)]))
  const count = (keys: Iterable<string>, include: (key: string) => boolean) => [...keys].filter(include).length
  const revision = createHash('sha256').update(canonicalJson({ current: current && normalizedTransfer(current), next })).digest('hex')
  return { code: next.code, name: next.name, added: count(incoming.keys(), code => !previous.has(code)),
    updated: count(incoming.keys(), code => previous.has(code) && previous.get(code) !== incoming.get(code)),
    removed: count(previous.keys(), code => !incoming.has(code)), revision }
}

async function findType(tx: Transaction, code: string, lock: DictionaryLock): Promise<DictionaryRow | undefined> {
  const [row] = await tx.rows<DictionaryRow>('SELECT * FROM data_dictionary_types WHERE code = $1 ' + lock, [code])
  return row
}

async function typeOrError(tx: Transaction, code: string, lock: DictionaryLock): Promise<DictionaryRow> {
  const row = await findType(tx, code, lock)
  if (!row) throw notFound()
  return row
}

function valueRows(tx: Transaction, typeId: Id) {
  // Read raw JSON text because some portable drivers cannot distinguish a
  // decoded JSON string from serialized JSON by looking at the JavaScript type.
  const textType = tx.engine === 'mysql' ? 'CHAR' : 'TEXT'
  return tx.rows<EntryRow>(`
    SELECT v.id, v.code, v.name, v.enabled, v.sort_order, v.parent_id, p.code AS parent_code,
      CAST(v.value_json AS ${textType}) AS json_text
    FROM data_dictionary_values v LEFT JOIN data_dictionary_values p ON p.id = v.parent_id
    WHERE v.type_id = $1 ORDER BY CASE WHEN v.parent_id IS NULL THEN 0 ELSE 1 END, v.sort_order, v.code
  `, [typeId])
}

async function detailOf(tx: Transaction, type: DictionaryRow, enabledOnly = false): Promise<DataDictionaryDetail> {
  const raw = await valueRows(tx, type.id)
  const activeRoots = new Set(raw.filter(row => row.enabled && row.parent_id === null).map(row => row.id))
  const values = (enabledOnly ? raw.filter(row => row.enabled
    && (row.parent_id === null || activeRoots.has(row.parent_id))) : raw).map(valueView)
  return { ...info(type), valueCount: values.length, values }
}

function dictionaryRevision(type: DictionaryRow, detail: DataDictionaryDetail) {
  const createdAt = type.created_at instanceof Date ? type.created_at.toISOString() : type.created_at
  const digest = createHash('sha256').update(canonicalJson([type.id, createdAt, detail])).digest('hex')
  return `"${digest}"`
}

function transferType({ valueCount: _valueCount, ...type }: DataDictionaryDetail): TransferType { return type }

async function addType(tx: Transaction, input: CreateDataDictionaryInput) {
  await tx.run(`
    INSERT INTO data_dictionary_types (code, name, structure, description, enabled, icon)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [input.code, input.name, input.structure, input.description || null, input.enabled ?? true, input.icon ?? null])
  return typeOrError(tx, input.code, 'FOR UPDATE')
}

async function editType(tx: Transaction, row: DictionaryRow, patch: UpdateDataDictionaryInput) {
  const next = { ...info(row), ...patch }
  const description = next.description || null
  await tx.run('UPDATE data_dictionary_types SET name = $1, description = $2, enabled = $3, icon = $4 WHERE id = $5',
    [next.name, description, next.enabled, next.icon, row.id])
  return { ...row, ...next, description }
}

function addValueRow(tx: Transaction, typeId: Id, parentId: Id | null, value: DataDictionaryValue) {
  return tx.run(`
    INSERT INTO data_dictionary_values (type_id, parent_id, code, name, value_json, sort_order, enabled)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
  `, [typeId, parentId, value.code, value.name, jsonParameter(value.valueJson), value.sortOrder, value.enabled])
}

function editValueRow(tx: Transaction, id: Id, parentId: Id | null, value: DataDictionaryValue) {
  return tx.run(`
    UPDATE data_dictionary_values SET parent_id = $1, name = $2, value_json = $3::jsonb, sort_order = $4, enabled = $5 WHERE id = $6
  `, [parentId, value.name, jsonParameter(value.valueJson), value.sortOrder, value.enabled, id])
}

async function reconcileValues(tx: Transaction, typeId: Id, existing: EntryRow[], values: DataDictionaryValue[]) {
  const old = new Map(existing.map(row => [row.code, row]))
  const ids = new Map(existing.map(row => [row.code, row.id]))
  const incoming = new Set(values.map(value => value.code))
  const ordered = [...values].sort((left, right) => Number(left.parentCode !== null) - Number(right.parentCode !== null))

  for (const value of ordered) {
    const parentId = value.parentCode === null ? null : ids.get(value.parentCode)
    if (parentId === undefined) throw invalidParent()
    const row = old.get(value.code)
    if (row) {
      if (canonicalJson(valueView(row)) !== canonicalJson(value)) await editValueRow(tx, row.id, parentId, value)
    } else {
      await addValueRow(tx, typeId, parentId, value)
      if (parentId === null) {
        const [inserted] = await tx.rows<{ id: Id }>('SELECT id FROM data_dictionary_values WHERE type_id = $1 AND code = $2',
          [typeId, value.code])
        if (!inserted) throw notFound()
        ids.set(value.code, inserted.id)
      }
    }
  }

  // All retained children are reparented before deleting obsolete rows.
  const removed = existing.filter(row => !incoming.has(row.code))
    .sort((left, right) => Number(right.parent_id !== null) - Number(left.parent_id !== null))
  for (const row of removed) await tx.run('DELETE FROM data_dictionary_values WHERE id = $1', [row.id])
}

export class DataDictionaryRepository {
  constructor(private readonly database: Database) {}

  async list(): Promise<{ items: DataDictionarySummary[] }> {
    return this.database.transaction(async tx => ({
      items: (await tx.rows<DictionaryRow>(`
        SELECT t.*, (SELECT COUNT(*) FROM data_dictionary_values v WHERE v.type_id = t.id)::integer AS value_count
        FROM data_dictionary_types t ORDER BY t.code
      `)).map(row => ({ ...info(row), valueCount: Number(row.value_count) })),
    }))
  }

  detail(code: string, enabledOnly = false): Promise<DataDictionaryDetail> {
    return this.database.transaction(async tx => {
      const row = await typeOrError(tx, code, 'FOR SHARE')
      if (enabledOnly && !row.enabled) throw notFound()
      return detailOf(tx, row, enabledOnly)
    })
  }

  versionedDetail(code: string): Promise<{ detail: DataDictionaryDetail; revision: string }> {
    return this.database.transaction(async tx => {
      const type = await typeOrError(tx, code, 'FOR SHARE')
      const detail = await detailOf(tx, type)
      return { detail, revision: dictionaryRevision(type, detail) }
    })
  }

  create(input: CreateDataDictionaryInput): Promise<DataDictionaryDetail> {
    return mapUnique(() => this.database.transaction(async tx => detailOf(tx, await addType(tx, input))))
  }

  update(code: string, patch: UpdateDataDictionaryInput): Promise<DataDictionaryDetail> {
    return this.database.transaction(async tx => {
      const type = await typeOrError(tx, code, 'FOR UPDATE')
      if (patch.enabled === false) await protectWorkDirectoryReferences(tx, code, false, [])
      const result = await detailOf(tx, await editType(tx, type, patch))
      checkCapacity(transferType(result))
      return result
    })
  }

  deleteType(code: string, revision?: string): Promise<string> {
    return this.database.transaction(async tx => {
      const type = await typeOrError(tx, code, 'FOR UPDATE')
      if (revision !== undefined && revision !== dictionaryRevision(type, await detailOf(tx, type))) {
        throw new ServiceError('DICTIONARY_DELETE_CHANGED', 412)
      }
      await protectWorkDirectoryReferences(tx, code, false, [])
      await tx.run('DELETE FROM data_dictionary_values WHERE type_id = $1 AND parent_id IS NOT NULL', [type.id])
      await tx.run('DELETE FROM data_dictionary_values WHERE type_id = $1', [type.id])
      await tx.run('DELETE FROM data_dictionary_types WHERE id = $1', [type.id])
      return type.code
    })
  }

  addValue(code: string, input: CreateDataDictionaryValueInput): Promise<DataDictionaryDetail> {
    return mapUnique(() => this.database.transaction(async tx => {
      const type = await typeOrError(tx, code, 'FOR UPDATE')
      const value = { ...input, parentCode: input.parentCode ?? null, valueJson: input.valueJson ?? null,
        enabled: input.enabled ?? true, sortOrder: input.sortOrder ?? 0 }
      let parentId: Id | null = null
      if (value.parentCode !== null) {
        if (type.structure !== 'two_level') throw invalidParent()
        const [parent] = await tx.rows<{ id: Id }>('SELECT id FROM data_dictionary_values WHERE type_id = $1 AND code = $2 AND parent_id IS NULL',
          [type.id, value.parentCode])
        if (!parent) throw invalidParent()
        parentId = parent.id
      }
      await addValueRow(tx, type.id, parentId, value)
      const result = await detailOf(tx, type)
      checkCapacity(transferType(result))
      return result
    }))
  }

  updateValue(code: string, valueCode: string, patch: UpdateDataDictionaryValueInput): Promise<DataDictionaryDetail> {
    return this.database.transaction(async tx => {
      const type = await typeOrError(tx, code, 'FOR UPDATE')
      const row = (await valueRows(tx, type.id)).find(value => value.code === valueCode)
      if (!row) throw notFound()
      await editValueRow(tx, row.id, row.parent_id, { ...valueView(row), ...patch })
      const result = await detailOf(tx, type)
      if (patch.enabled === false) await protectWorkDirectoryReferences(tx, code, type.enabled, result.values)
      checkCapacity(transferType(result))
      return result
    })
  }

  deleteValue(code: string, valueCode: string): Promise<DataDictionaryDetail> {
    return this.database.transaction(async tx => {
      const type = await typeOrError(tx, code, 'FOR UPDATE')
      const [row] = await tx.rows<{ id: Id }>('SELECT id FROM data_dictionary_values WHERE type_id = $1 AND code = $2', [type.id, valueCode])
      if (!row) throw notFound()
      await tx.run('DELETE FROM data_dictionary_values WHERE type_id = $1 AND parent_id = $2', [type.id, row.id])
      await tx.run('DELETE FROM data_dictionary_values WHERE id = $1', [row.id])
      const result = await detailOf(tx, type)
      await protectWorkDirectoryReferences(tx, code, type.enabled, result.values)
      return result
    })
  }

  async export(code: string): Promise<DataDictionaryDocument> {
    return { schemaVersion: 1, type: transferType(await this.detail(code)) }
  }

  previewImport(document: DataDictionaryDocument): Promise<DataDictionaryImportPreview> {
    const next = normalizedTransfer(document.type)
    checkCapacity(next)
    return this.database.transaction(async tx => {
      const row = await findType(tx, next.code, 'FOR SHARE')
      const current = row ? transferType(await detailOf(tx, row)) : null
      await protectWorkDirectoryReferences(tx, next.code, next.enabled, next.values)
      return importPlan(current, next)
    })
  }

  confirmImport(document: DataDictionaryDocument, revision: string): Promise<DataDictionaryDetail> {
    const next = normalizedTransfer(document.type)
    checkCapacity(next)
    return mapUnique(() => this.database.transaction(async tx => {
      const previous = await findType(tx, next.code, 'FOR UPDATE')
      const rows = previous ? await valueRows(tx, previous.id) : []
      const current = previous ? { ...info(previous), values: rows.map(valueView) } : null
      if (revision !== importPlan(current, next).revision) throw changed()
      await protectWorkDirectoryReferences(tx, next.code, next.enabled, next.values)
      const type = previous ? await editType(tx, previous, next) : await addType(tx, next)
      await reconcileValues(tx, type.id, rows, next.values)
      return detailOf(tx, type)
    }), changed)
  }
}
