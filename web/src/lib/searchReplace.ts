import type { UseQueryResult } from '@tanstack/react-query'
import type { SearchParams, SearchResults } from '@/hooks/useTasks'

/** The panel can still show the previous search while typing or waiting for results. */
export const replaceScope = (
  params: SearchParams,
  settled: SearchParams | null,
  search: Pick<UseQueryResult<SearchResults>, 'isSuccess' | 'isPlaceholderData' | 'fetchStatus'>,
  files: { path: string }[],
) => {
  // The debounce saves the exact params object that started this search.
  if (params !== settled || !search.isSuccess || search.isPlaceholderData || search.fetchStatus !== 'idle' || !files.length) return null
  return { ...settled, paths: files.map((file) => file.path) }
}
