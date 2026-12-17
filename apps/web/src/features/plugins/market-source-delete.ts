import { marketSourceIdentifierSchema } from '@agent-server/protocol'
import { currentSessionRevision, request } from '../../api/client'
import { runMarketBatch } from './market-batch'

export function deleteMarketSources(codes: string[], session = currentSessionRevision()) {
  return runMarketBatch('删除', codes, code => code, code =>
    request('/admin/market/sources/' + encodeURIComponent(code), marketSourceIdentifierSchema, { method: 'DELETE' }), session)
}
