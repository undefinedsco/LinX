import { getContainedResourceUrlAll, responseToSolidDataset } from '@inrupt/solid-client'
import { configureSparqlEngine } from '@undefineds.co/drizzle-solid'

type QueryEngineConstructor = new () => ComunicaEngineLike
type ComunicaModuleShape = {
  QueryEngine?: QueryEngineConstructor
  default?: {
    QueryEngine?: QueryEngineConstructor
  }
  'module.exports'?: {
    QueryEngine?: QueryEngineConstructor
  }
}
type ActionObserverHttpConstructor = {
  prototype?: {
    onRun?: (actor: unknown, action: unknown, output: unknown) => unknown
    __linxObservedActorsPatchApplied?: boolean
  }
}
type ObserverModuleShape = {
  ActionObserverHttp?: ActionObserverHttpConstructor
  default?: {
    ActionObserverHttp?: ActionObserverHttpConstructor
  }
  'module.exports'?: {
    ActionObserverHttp?: ActionObserverHttpConstructor
  }
}

type SparqlSource = string | { type?: string; value?: string }

interface SparqlQueryContext {
  sources?: SparqlSource[]
  fetch?: typeof fetch
  [key: string]: unknown
}

interface SparqlJsonTerm {
  type?: string
  value?: string
  datatype?: string
  'xml:lang'?: string
}

interface SparqlJsonPayload {
  boolean?: boolean
  results?: {
    bindings?: Array<Record<string, SparqlJsonTerm>>
  }
}

export interface RdfTermLike {
  termType: 'NamedNode' | 'BlankNode' | 'Literal'
  value: string
  datatype?: { value: string }
  language?: string
}

export interface BindingsStreamLike {
  toArray(): Promise<Array<Map<string, RdfTermLike>>>
  [Symbol.asyncIterator](): AsyncIterator<Map<string, RdfTermLike>>
}

export interface ComunicaEngineLike {
  queryBindings(query: string, context?: SparqlQueryContext): Promise<BindingsStreamLike>
  queryBoolean(query: string, context?: SparqlQueryContext): Promise<boolean>
  queryQuads?(query: string, context?: SparqlQueryContext): Promise<unknown>
  queryVoid?(query: string, context?: SparqlQueryContext): Promise<void>
  query?(query: string, context?: SparqlQueryContext): Promise<unknown>
  invalidateHttpCache?(url?: string): Promise<void>
}

export interface CreateBrowserSparqlEngineOptions {
  /** Test seam to observe or replace the lazy Comunica engine loader. */
  loadFallbackEngine?: () => Promise<ComunicaEngineLike>
}

const MAX_GET_QUERY_URL_LENGTH = 2048
const LDP_NAMESPACE = 'http://www.w3.org/ns/ldp#'
const LDP_CONTAINS_IRI = `${LDP_NAMESPACE}contains`

interface LdpContainmentQueryMatch {
  containerUrl: string
  variableName: string
}

let installed = false
let observersPatched = false
let fallbackEnginePromise: Promise<ComunicaEngineLike> | null = null
let resolvedFallbackEngine: ComunicaEngineLike | null = null

export function installBrowserSparqlEngine(): void {
  if (installed) {
    return
  }

  configureSparqlEngine({
    createQueryEngine: () => createBrowserSparqlEngine() as never,
  })
  installed = true
}

/**
 * Lightweight browser SPARQL engine proxy.
 *
 * Direct SPARQL endpoints (`type === 'sparql'` or `/-/sparql`) are queried via
 * standard SPARQL 1.1 Protocol HTTP (`application/sparql-results+json`) without
 * loading `@comunica/query-sparql-solid` (~1.6 MB). Non-SPARQL LDP document
 * queries transparently lazy-load Comunica on first use.
 */
export function createBrowserSparqlEngine(
  options: CreateBrowserSparqlEngineOptions = {},
): ComunicaEngineLike {
  let localFallbackPromise: Promise<ComunicaEngineLike> | null = null
  let localFallbackEngine: ComunicaEngineLike | null = null

  const getFallbackEngine = async (): Promise<ComunicaEngineLike> => {
    if (options.loadFallbackEngine) {
      if (!localFallbackPromise) {
        localFallbackPromise = options.loadFallbackEngine().then((engine) => {
          localFallbackEngine = engine
          return engine
        }).catch((error) => {
          localFallbackPromise = null
          throw error
        })
      }
      return await localFallbackPromise
    }

    return await loadSharedComunicaEngine()
  }

  const getLoadedFallbackEngine = (): ComunicaEngineLike | null =>
    options.loadFallbackEngine ? localFallbackEngine : resolvedFallbackEngine

  return {
    async queryBindings(query: string, context?: SparqlQueryContext): Promise<BindingsStreamLike> {
      const endpointUrl = resolveSingleSparqlEndpoint(context?.sources)
      if (endpointUrl) {
        const payload = await fetchSparqlJson(endpointUrl, query, context?.fetch ?? fetch)
        const bindings = parseSparqlBindings(payload)
        return createBindingsStream(bindings)
      }

      const ldpSourceUrl = resolveSingleLdpSourceUrl(context?.sources)
      const ldpMatch = ldpSourceUrl ? matchLdpContainmentQuery(query) : null
      if (ldpSourceUrl && ldpMatch && urlsMatchForContainer(ldpSourceUrl, ldpMatch.containerUrl)) {
        const fastPathResult = await tryFetchLdpContainmentBindings(
          ldpMatch.containerUrl,
          ldpMatch.variableName,
          context?.fetch ?? fetch,
        )
        if (fastPathResult) {
          return fastPathResult
        }
      }

      const engine = await getFallbackEngine()
      return await engine.queryBindings(query, context)
    },

    async queryBoolean(query: string, context?: SparqlQueryContext): Promise<boolean> {
      const endpointUrl = resolveSingleSparqlEndpoint(context?.sources)
      if (endpointUrl) {
        const payload = await fetchSparqlJson(endpointUrl, query, context?.fetch ?? fetch)
        return payload.boolean === true
      }

      const engine = await getFallbackEngine()
      return await engine.queryBoolean(query, context)
    },

    async queryQuads(query: string, context?: SparqlQueryContext): Promise<unknown> {
      const engine = await getFallbackEngine()
      if (typeof engine.queryQuads !== 'function') {
        throw new Error('SPARQL engine does not support queryQuads.')
      }
      return await engine.queryQuads(query, context)
    },

    async queryVoid(query: string, context?: SparqlQueryContext): Promise<void> {
      const engine = await getFallbackEngine()
      if (typeof engine.queryVoid !== 'function') {
        throw new Error('SPARQL engine does not support queryVoid.')
      }
      await engine.queryVoid(query, context)
    },

    async query(query: string, context?: SparqlQueryContext): Promise<unknown> {
      const engine = await getFallbackEngine()
      if (typeof engine.query !== 'function') {
        throw new Error('SPARQL engine does not support query.')
      }
      return await engine.query(query, context)
    },

    async invalidateHttpCache(url?: string): Promise<void> {
      const loaded = getLoadedFallbackEngine()
      if (!loaded || typeof loaded.invalidateHttpCache !== 'function') {
        return
      }
      await loaded.invalidateHttpCache(url)
    },
  }
}

async function loadSharedComunicaEngine(): Promise<ComunicaEngineLike> {
  if (!fallbackEnginePromise) {
    fallbackEnginePromise = (async () => {
      await patchBrowserComunicaObservers()
      const comunicaModule = (await import('@comunica/query-sparql-solid')) as unknown as ComunicaModuleShape
      const QueryEngine = resolveQueryEngine(comunicaModule)
      const engine = new QueryEngine()
      resolvedFallbackEngine = engine
      return engine
    })().catch((error) => {
      fallbackEnginePromise = null
      throw error
    })
  }
  return await fallbackEnginePromise
}

function resolveSingleSparqlEndpoint(sources?: SparqlSource[]): string | null {
  if (!Array.isArray(sources) || sources.length !== 1) {
    return null
  }

  const [source] = sources
  if (!source) {
    return null
  }

  if (typeof source === 'object') {
    if (source.type === 'sparql' && typeof source.value === 'string' && source.value.trim()) {
      return source.value.trim()
    }
    return null
  }

  if (typeof source === 'string' && isSparqlEndpointUrl(source)) {
    return source.trim()
  }

  return null
}

function isSparqlEndpointUrl(candidate: string): boolean {
  try {
    const pathname = new URL(candidate).pathname
    return pathname.includes('/-/sparql') || pathname.endsWith('/sparql')
  } catch {
    return false
  }
}

function resolveSingleLdpSourceUrl(sources?: SparqlSource[]): string | null {
  if (!Array.isArray(sources) || sources.length !== 1) {
    return null
  }

  const [source] = sources
  if (!source) {
    return null
  }

  const candidate = typeof source === 'string'
    ? source.trim()
    : typeof source === 'object' && source.type !== 'sparql' && typeof source.value === 'string'
      ? source.value.trim()
      : null

  if (!candidate || !/^https?:\/\//i.test(candidate) || isSparqlEndpointUrl(candidate)) {
    return null
  }

  return candidate
}

function urlsMatchForContainer(sourceUrl: string, queryContainerUrl: string): boolean {
  if (sourceUrl === queryContainerUrl) {
    return true
  }
  const normalize = (value: string) => (value.endsWith('/') ? value : `${value}/`)
  return normalize(sourceUrl) === normalize(queryContainerUrl)
}

function matchLdpContainmentQuery(query: string): LdpContainmentQueryMatch | null {
  let rest = query.trim()
  const prefixes = new Map<string, string>()

  const prefixPattern = /^PREFIX\s+([A-Za-z_][\w-]*)?:\s*<([^>\s]+)>\s*/i
  for (;;) {
    const prefixMatch = rest.match(prefixPattern)
    if (!prefixMatch) {
      break
    }
    prefixes.set(prefixMatch[1] ?? '', prefixMatch[2])
    rest = rest.slice(prefixMatch[0].length)
  }

  const selectPattern = /^SELECT\s+(?:(?:DISTINCT|REDUCED)\s+)?([?$][A-Za-z_]\w*)\s+(?:WHERE\s*)?\{\s*<([^>\s]+)>\s+(<[^>\s]+>|(?:[A-Za-z_][\w-]*)?:contains)\s+([?$][A-Za-z_]\w*)\s*\.?\s*\}\s*$/i
  const match = rest.match(selectPattern)
  if (!match) {
    return null
  }

  const [, selectVar, containerUrl, predicateToken, objectVar] = match
  const selectVarName = selectVar.slice(1)
  const objectVarName = objectVar.slice(1)
  if (selectVarName !== objectVarName) {
    return null
  }

  if (predicateToken.startsWith('<')) {
    if (predicateToken.slice(1, -1) !== LDP_CONTAINS_IRI) {
      return null
    }
  } else {
    const prefixName = predicateToken.slice(0, predicateToken.indexOf(':'))
    const declaredNamespace = prefixes.get(prefixName)
    if (declaredNamespace !== undefined) {
      if (declaredNamespace !== LDP_NAMESPACE) {
        return null
      }
    } else if (prefixName !== 'ldp') {
      return null
    }
  }

  return {
    containerUrl,
    variableName: selectVarName,
  }
}

async function tryFetchLdpContainmentBindings(
  containerUrl: string,
  variableName: string,
  fetchFn: typeof fetch,
): Promise<BindingsStreamLike | null> {
  const response = await fetchFn(containerUrl, {
    method: 'GET',
    cache: 'no-store',
    headers: {
      Accept: 'text/turtle, application/ld+json;q=0.5',
    },
  })

  if (!response.ok) {
    if (response.status === 406) {
      return null
    }
    const responseBody = (await response.text().catch(() => '')).trim()
    const detail = responseBody ? `: ${responseBody.slice(0, 500)}` : ''
    throw new Error(`LDP container request returned HTTP ${response.status}${detail}`)
  }

  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
  let containedUrls: string[] | null = null

  if (contentType === 'text/turtle' || contentType === '') {
    containedUrls = await parseTurtleContainedUrls(response, containerUrl, contentType)
  } else if (contentType === 'application/ld+json') {
    containedUrls = await parseJsonLdContainedUrls(response, containerUrl)
  }

  if (!containedUrls) {
    return null
  }

  const uniqueUrls = Array.from(new Set(containedUrls))
  const bindings = uniqueUrls.map((url) => {
    const row = new Map<string, RdfTermLike>()
    row.set(variableName, { termType: 'NamedNode', value: url })
    return row
  })
  return createBindingsStream(bindings)
}

async function parseTurtleContainedUrls(
  response: Response,
  containerUrl: string,
  contentType: string,
): Promise<string[] | null> {
  try {
    let parseResponse = response
    if (!contentType) {
      const headers = new Headers(response.headers)
      headers.set('Content-Type', 'text/turtle')
      parseResponse = new Response(await response.text(), {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    if (!parseResponse.url) {
      Object.defineProperty(parseResponse, 'url', {
        value: containerUrl,
        configurable: true,
      })
    }
    const dataset = await responseToSolidDataset(parseResponse)
    return getContainedResourceUrlAll(dataset)
  } catch {
    return null
  }
}

async function parseJsonLdContainedUrls(
  response: Response,
  containerUrl: string,
): Promise<string[] | null> {
  try {
    const payload = (await response.json()) as unknown
    const nodes = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>)['@graph'])
        ? ((payload as Record<string, unknown>)['@graph'] as unknown[])
        : payload && typeof payload === 'object'
          ? [payload]
          : null

    if (!nodes) {
      return null
    }

    const resolveUrl = (value: string): string | null => {
      try {
        return new URL(value, containerUrl).toString()
      } catch {
        return null
      }
    }

    const urls: string[] = []
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const record = node as Record<string, unknown>
      const rawId = typeof record['@id'] === 'string' ? resolveUrl(record['@id']) : null
      if (rawId && !urlsMatchForContainer(rawId, containerUrl)) continue

      const rawContains = record[LDP_CONTAINS_IRI] ?? record['ldp:contains'] ?? record.contains
      if (!rawContains) continue

      const items = Array.isArray(rawContains) ? rawContains : [rawContains]
      for (const item of items) {
        const candidate = typeof item === 'string'
          ? item
          : item && typeof item === 'object' && typeof (item as Record<string, unknown>)['@id'] === 'string'
            ? ((item as Record<string, unknown>)['@id'] as string)
            : null
        const resolved = candidate ? resolveUrl(candidate) : null
        if (resolved) {
          urls.push(resolved)
        }
      }
    }
    return urls
  } catch {
    return null
  }
}

async function fetchSparqlJson(
  endpointUrl: string,
  query: string,
  fetchFn: typeof fetch,
): Promise<SparqlJsonPayload> {
  const getEndpoint = new URL(endpointUrl)
  getEndpoint.searchParams.set('query', query)

  const usePost = getEndpoint.toString().length > MAX_GET_QUERY_URL_LENGTH
  const response = usePost
    ? await fetchFn(endpointUrl, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          Accept: 'application/sparql-results+json',
          'Content-Type': 'application/sparql-query',
        },
        body: query,
      })
    : await fetchFn(getEndpoint.toString(), {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/sparql-results+json',
        },
      })

  if (!response.ok) {
    const responseBody = (await response.text()).trim()
    const detail = responseBody ? `: ${responseBody.slice(0, 500)}` : ''
    throw new Error(`SPARQL endpoint returned HTTP ${response.status}${detail}`)
  }

  return (await response.json()) as SparqlJsonPayload
}

function parseSparqlBindings(payload: SparqlJsonPayload): Array<Map<string, RdfTermLike>> {
  const bindings = payload.results?.bindings
  if (!Array.isArray(bindings)) {
    return []
  }

  return bindings.map((row) => {
    const map = new Map<string, RdfTermLike>()
    if (!row || typeof row !== 'object') {
      return map
    }
    for (const [key, raw] of Object.entries(row)) {
      if (!raw || typeof raw !== 'object' || typeof raw.value !== 'string') {
        continue
      }
      if (raw.type === 'uri') {
        map.set(key, { termType: 'NamedNode', value: raw.value })
      } else if (raw.type === 'bnode') {
        map.set(key, { termType: 'BlankNode', value: raw.value })
      } else {
        map.set(key, {
          termType: 'Literal',
          value: raw.value,
          ...(raw.datatype ? { datatype: { value: raw.datatype } } : {}),
          ...(raw['xml:lang'] ? { language: raw['xml:lang'] } : {}),
        })
      }
    }
    return map
  })
}

function createBindingsStream(bindings: Array<Map<string, RdfTermLike>>): BindingsStreamLike {
  return {
    async toArray() {
      return bindings
    },
    async *[Symbol.asyncIterator]() {
      for (const binding of bindings) {
        yield binding
      }
    },
  }
}

function resolveQueryEngine(module: ComunicaModuleShape): QueryEngineConstructor {
  const QueryEngine =
    module.QueryEngine
    ?? module.default?.QueryEngine
    ?? module['module.exports']?.QueryEngine

  if (typeof QueryEngine !== 'function') {
    throw new Error('Comunica Solid QueryEngine is unavailable in the browser bundle.')
  }

  return QueryEngine
}

export async function patchBrowserComunicaObservers(): Promise<boolean> {
  if (observersPatched) {
    return true
  }

  const [sparqlJsonSerializer, statsSerializer] = await Promise.all([
    import('@comunica/actor-query-result-serialize-sparql-json'),
    import('@comunica/actor-query-result-serialize-stats'),
  ])

  observersPatched = [
    patchActionObserverModule(sparqlJsonSerializer as ObserverModuleShape),
    patchActionObserverModule(statsSerializer as ObserverModuleShape),
  ].some(Boolean)
  return observersPatched
}

function patchActionObserverModule(module: ObserverModuleShape): boolean {
  const constructors = [
    module.ActionObserverHttp,
    module.default?.ActionObserverHttp,
    module['module.exports']?.ActionObserverHttp,
  ]

  return constructors
    .map((constructor) => patchActionObserverConstructor(constructor))
    .some(Boolean)
}

function patchActionObserverConstructor(constructor: ActionObserverHttpConstructor | undefined): boolean {
  const prototype = constructor?.prototype
  const originalOnRun = prototype?.onRun
  if (!prototype || typeof originalOnRun !== 'function') {
    return false
  }
  if (prototype.__linxObservedActorsPatchApplied) {
    return true
  }

  prototype.onRun = function patchedActionObserverOnRun(
    this: { observedActors?: unknown },
    actor: unknown,
    action: unknown,
    output: unknown,
  ) {
    if (!Array.isArray(this.observedActors)) {
      this.observedActors = []
    }
    return originalOnRun.call(this, actor, action, output)
  }
  prototype.__linxObservedActorsPatchApplied = true
  return true
}
