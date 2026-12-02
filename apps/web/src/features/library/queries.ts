import { useCallback } from 'react'
import { useProjectRequest } from '../projects/queries'
import { libraryApi } from './api'

export function useLibraryDirectory(active: boolean) {
  const load = useCallback((signal: AbortSignal) => libraryApi.sources(signal), [])
  return useProjectRequest(load, '加载存储空间失败', 0, active)
}

export type LibraryDirectory = ReturnType<typeof useLibraryDirectory>
