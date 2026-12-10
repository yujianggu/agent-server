import {
  dataDictionaryCodeSchema,
  dataDictionaryDetailSchema,
  dataDictionaryDocumentSchema,
  dataDictionaryImportPreviewSchema,
  dataDictionaryListSchema,
  type CreateDataDictionaryInput,
  type CreateDataDictionaryValueInput,
  type DataDictionaryDetail,
  type DataDictionaryDocument,
  type UpdateDataDictionaryInput,
  type UpdateDataDictionaryValueInput,
} from '@agent-server/protocol'
import { request, write } from '../../api/client'

const path = '/admin/dictionaries'
const typePath = (code: string) => path + '/' + encodeURIComponent(code)
const valuesPath = (code: string) => typePath(code) + '/values'
const valuePath = (code: string, valueCode: string) => valuesPath(code) + '/' + encodeURIComponent(valueCode)

export const dictionaryApi = {
  list: (signal: AbortSignal) => request(path, dataDictionaryListSchema, { signal, cache: 'no-store' }),
  async detail(code: string, signal: AbortSignal): Promise<DataDictionaryDetail & { revision: string | null }> {
    let revision: string | null = null
    const detail = await request(typePath(code), dataDictionaryDetailSchema, { signal, cache: 'no-store' }, headers => {
      revision = headers.get('ETag')
    })
    return { ...detail, revision }
  },
  createType: (input: CreateDataDictionaryInput) => request(path, dataDictionaryDetailSchema, write(input)),
  updateType: (code: string, input: UpdateDataDictionaryInput) =>
    request(typePath(code), dataDictionaryDetailSchema, write(input, 'PATCH')),
  deleteType: (code: string, revision: string) => request(typePath(code), dataDictionaryCodeSchema, {
    method: 'DELETE', headers: { 'If-Match': revision },
  }),
  createValue: (code: string, input: CreateDataDictionaryValueInput) =>
    request(valuesPath(code), dataDictionaryDetailSchema, write(input)),
  updateValue: (code: string, valueCode: string, input: UpdateDataDictionaryValueInput) =>
    request(valuePath(code, valueCode), dataDictionaryDetailSchema, write(input, 'PATCH')),
  deleteValue: (code: string, valueCode: string) => request(valuePath(code, valueCode), dataDictionaryDetailSchema, { method: 'DELETE' }),
  export: (code: string) => request(typePath(code) + '/export', dataDictionaryDocumentSchema, { cache: 'no-store' }),
  previewImport: (document: DataDictionaryDocument) =>
    request(path + '/import/preview', dataDictionaryImportPreviewSchema, write(document)),
  import: (document: DataDictionaryDocument, revision: string) =>
    request(path + '/import', dataDictionaryDetailSchema, write({ document, revision })),
}
