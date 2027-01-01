import type { Request } from 'express'

/** Most JSON bodies stay small. */
export const JSON_LIMIT = '100kb'
/** Saving an edited file or sending the list of paths confirmed for Replace All. */
export const FILE_LIMIT = '2mb'
/** A prompt can carry files (10 MB, as base64). */
export const PROMPT_LIMIT = '15mb'
/**
 * Environment configs: up to 3 global + 100×3 repo scripts of 50k chars and
 * 100 + 200 env vars of 32k chars, with realistic escaping/UTF-8 (~50 MB).
 */
export const ENVIRONMENT_LIMIT = '50mb'
/** Sandbox envs: up to 100 values of 32,768 code units, with escaping/UTF-8 (~20 MB). */
export const SANDBOX_LIMIT = '20mb'

/** The pre-auth JSON body limit for a request under `/api`. */
export const bodyLimitFor = (req: Pick<Request, 'method' | 'path'>): string => {
  if (req.method === 'PUT' && /^\/tasks\/[^/]+\/files\/content\/?$/i.test(req.path)) return FILE_LIMIT
  if (req.method === 'POST' && /^\/tasks\/[^/]+\/files\/replace\/?$/i.test(req.path)) return FILE_LIMIT
  if (req.method === 'POST' && /^\/tasks(\/[^/]+\/messages)?\/?$/i.test(req.path)) return PROMPT_LIMIT
  return JSON_LIMIT
}

/** The larger limit for a config write route, parsed by the router after auth; null otherwise. */
export const configBodyLimitFor = (req: Pick<Request, 'method' | 'path'>): string | null => {
  if (req.method === 'POST' && /^\/environments\/?$/i.test(req.path)) return ENVIRONMENT_LIMIT
  if (req.method === 'PATCH' && /^\/environments\/[^/]+\/?$/i.test(req.path)) return ENVIRONMENT_LIMIT
  if (req.method === 'POST' && /^\/sandboxes\/?$/i.test(req.path)) return SANDBOX_LIMIT
  return null
}
