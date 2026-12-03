import { modelCatalogSchema, type ModelCatalog } from '@agent-server/protocol'
import { ServiceError } from '../../../service-error.js'
import type { TurnProvider } from '../ports/turn-provider.js'

export type ModelCatalogSource = Pick<TurnProvider, 'listModels'>

export async function availableModels(provider: ModelCatalogSource): Promise<ModelCatalog | undefined> {
  try {
    const parsed = modelCatalogSchema.safeParse(await provider.listModels?.())
    if (!parsed.success) return undefined
    const { models, defaultModelId } = parsed.data
    return models.some(({ id }) => id === defaultModelId) ? parsed.data : { models }
  } catch {
    // The existing runtime default remains usable during a catalog outage.
    return undefined
  }
}

export function validateSelectedModel(modelId: string | undefined, catalog: ModelCatalog | undefined): void {
  if (modelId === undefined) return
  if (!catalog) throw new ServiceError('MODEL_LIST_UNAVAILABLE', 503)
  if (!catalog.models.some(({ id }) => id === modelId)) throw new ServiceError('MODEL_UNAVAILABLE', 422)
}
