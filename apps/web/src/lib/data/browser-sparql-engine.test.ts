import { describe, expect, it, vi } from 'vitest'
import * as sparqlJsonSerializer from '@comunica/actor-query-result-serialize-sparql-json'
import * as statsSerializer from '@comunica/actor-query-result-serialize-stats'
import {
  createBrowserSparqlEngine,
  patchBrowserComunicaObservers,
  type ComunicaEngineLike,
} from './browser-sparql-engine'

describe('browser-sparql-engine', () => {
  it('patches Comunica HTTP observers when observedActors is missing', async () => {
    await expect(patchBrowserComunicaObservers()).resolves.toBe(true)

    expectObserverDefaultsMissingActors(sparqlJsonSerializer)
    expectObserverDefaultsMissingActors(statsSerializer)
  })

  it('executes SPARQL endpoint SELECT and ASK directly over HTTP without loading Comunica', async () => {
    const loadFallbackEngine = vi.fn<() => Promise<ComunicaEngineLike>>()
    const mockFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            results: {
              bindings: [
                {
                  subject: { type: 'uri', value: 'https://pod.example/chats/c1#this' },
                  count: { type: 'literal', value: '3', datatype: 'http://www.w3.org/2001/XMLSchema#integer' },
                  node: { type: 'bnode', value: 'b0' },
                },
              ],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/sparql-results+json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ boolean: true }),
          { status: 200, headers: { 'Content-Type': 'application/sparql-results+json' } },
        ),
      )

    const engine = createBrowserSparqlEngine({ loadFallbackEngine })

    const stream = await engine.queryBindings('SELECT ?subject ?count ?node WHERE { ?subject ?p ?count }', {
      sources: [{ type: 'sparql', value: 'https://pod.example/-/sparql' }],
      fetch: mockFetch,
    })
    const bindings = await stream.toArray()

    expect(bindings).toHaveLength(1)
    expect(bindings[0]?.get('subject')).toEqual({
      termType: 'NamedNode',
      value: 'https://pod.example/chats/c1#this',
    })
    expect(bindings[0]?.get('count')).toEqual({
      termType: 'Literal',
      value: '3',
      datatype: { value: 'http://www.w3.org/2001/XMLSchema#integer' },
    })
    expect(bindings[0]?.get('node')).toEqual({
      termType: 'BlankNode',
      value: 'b0',
    })

    const askResult = await engine.queryBoolean('ASK { ?s ?p ?o }', {
      sources: ['https://pod.example/-/sparql'],
      fetch: mockFetch,
    })
    expect(askResult).toBe(true)

    expect(loadFallbackEngine).not.toHaveBeenCalled()
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('https://pod.example/-/sparql?query='),
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    )
  })

  it('switches to POST application/sparql-query for long queries on SPARQL endpoints', async () => {
    const loadFallbackEngine = vi.fn<() => Promise<ComunicaEngineLike>>()
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ results: { bindings: [] } }), { status: 200 }),
    )
    const engine = createBrowserSparqlEngine({ loadFallbackEngine })
    const longQuery = `SELECT ?s WHERE { # ${'x'.repeat(2200)}\n ?s ?p ?o }`

    await engine.queryBindings(longQuery, {
      sources: [{ type: 'sparql', value: 'https://pod.example/-/sparql' }],
      fetch: mockFetch,
    })

    expect(mockFetch).toHaveBeenCalledWith(
      'https://pod.example/-/sparql',
      expect.objectContaining({
        method: 'POST',
        cache: 'no-store',
        headers: expect.objectContaining({
          'Content-Type': 'application/sparql-query',
          Accept: 'application/sparql-results+json',
        }),
        body: longQuery,
      }),
    )
    expect(loadFallbackEngine).not.toHaveBeenCalled()
  })

  it('skips loading Comunica on invalidateHttpCache until fallback engine is used, then delegates LDP queries', async () => {
    const fallbackInvalidate = vi.fn(async () => undefined)
    const fallbackQueryBindings = vi.fn(async () => ({
      toArray: async () => [],
      async *[Symbol.asyncIterator]() {},
    }))
    const fallbackEngine: ComunicaEngineLike = {
      queryBindings: fallbackQueryBindings,
      queryBoolean: vi.fn(async () => false),
      invalidateHttpCache: fallbackInvalidate,
    }
    const loadFallbackEngine = vi.fn(async () => fallbackEngine)

    const engine = createBrowserSparqlEngine({ loadFallbackEngine })

    await engine.invalidateHttpCache?.('https://pod.example/.data/chat/index.ttl')
    expect(loadFallbackEngine).not.toHaveBeenCalled()
    expect(fallbackInvalidate).not.toHaveBeenCalled()

    await engine.queryBindings('SELECT ?s WHERE { ?s ?p ?o }', {
      sources: ['https://pod.example/.data/chat/index.ttl'],
    })
    expect(loadFallbackEngine).toHaveBeenCalledTimes(1)
    expect(fallbackQueryBindings).toHaveBeenCalledTimes(1)

    await engine.invalidateHttpCache?.('https://pod.example/.data/chat/index.ttl')
    expect(fallbackInvalidate).toHaveBeenCalledWith('https://pod.example/.data/chat/index.ttl')
  })

  it('resolves ldp:contains container listing via direct HTTP GET without loading Comunica', async () => {
    const loadFallbackEngine = vi.fn<() => Promise<ComunicaEngineLike>>()
    const turtle = [
      '@prefix ldp: <http://www.w3.org/ns/ldp#>.',
      '<> a ldp:BasicContainer;',
      '  ldp:contains <notes/>, <README.md>.',
    ].join('\n')
    const mockFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(turtle, {
          status: 200,
          headers: { 'Content-Type': 'text/turtle; charset=utf-8' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(turtle, {
          status: 200,
          headers: { 'Content-Type': 'text/turtle' },
        }),
      )

    const engine = createBrowserSparqlEngine({ loadFallbackEngine })

    const stream = await engine.queryBindings(
      `
        PREFIX ldp: <http://www.w3.org/ns/ldp#>
        SELECT ?resource WHERE {
          <https://pod.example/alice/> ldp:contains ?resource .
        }
      `,
      {
        sources: ['https://pod.example/alice/'],
        fetch: mockFetch,
      },
    )
    const bindings = await stream.toArray()

    expect(bindings.map((row) => row.get('resource'))).toEqual([
      { termType: 'NamedNode', value: 'https://pod.example/alice/notes/' },
      { termType: 'NamedNode', value: 'https://pod.example/alice/README.md' },
    ])

    const fullIriStream = await engine.queryBindings(
      'SELECT DISTINCT ?item WHERE { <https://pod.example/alice/> <http://www.w3.org/ns/ldp#contains> ?item }',
      {
        sources: [{ value: 'https://pod.example/alice/' }],
        fetch: mockFetch,
      },
    )
    const fullIriBindings = await fullIriStream.toArray()

    expect(fullIriBindings.map((row) => row.get('item')?.value)).toEqual([
      'https://pod.example/alice/notes/',
      'https://pod.example/alice/README.md',
    ])
    expect(loadFallbackEngine).not.toHaveBeenCalled()
    expect(mockFetch).toHaveBeenCalledTimes(2)
    expect(mockFetch).toHaveBeenNthCalledWith(
      1,
      'https://pod.example/alice/',
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'text/turtle, application/ld+json;q=0.5',
        },
      }),
    )
  })

  it('falls back to Comunica when an ldp:contains container response cannot be parsed', async () => {
    const fallbackQueryBindings = vi.fn(async () => ({
      toArray: async () => [
        new Map([['resource', { termType: 'NamedNode' as const, value: 'https://pod.example/alice/fallback.md' }]]),
      ],
      async *[Symbol.asyncIterator]() {},
    }))
    const loadFallbackEngine = vi.fn<() => Promise<ComunicaEngineLike>>(async () => ({
      queryBindings: fallbackQueryBindings,
      queryBoolean: vi.fn(async () => false),
    }))
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response('<<< not valid turtle >>>', {
        status: 200,
        headers: { 'Content-Type': 'text/turtle' },
      }),
    )

    const engine = createBrowserSparqlEngine({ loadFallbackEngine })
    const stream = await engine.queryBindings(
      'PREFIX ldp: <http://www.w3.org/ns/ldp#> SELECT ?resource WHERE { <https://pod.example/alice/> ldp:contains ?resource . }',
      {
        sources: ['https://pod.example/alice/'],
        fetch: mockFetch,
      },
    )
    const bindings = await stream.toArray()

    expect(loadFallbackEngine).toHaveBeenCalledTimes(1)
    expect(fallbackQueryBindings).toHaveBeenCalledTimes(1)
    expect(bindings[0]?.get('resource')?.value).toBe('https://pod.example/alice/fallback.md')
  })
})

function expectObserverDefaultsMissingActors(module: unknown): void {
  const prototype = (module as {
    ActionObserverHttp?: {
      prototype?: {
        onRun?: (this: { observedActors?: unknown; requests: number }, actor: { name: string }) => void
      }
    }
  }).ActionObserverHttp?.prototype

  if (!prototype?.onRun) {
    throw new Error('ActionObserverHttp.onRun is unavailable')
  }

  const observer = { requests: 0, observedActors: undefined as unknown }
  expect(() => prototype.onRun?.call(observer, { name: 'urn:comunica:default:http/actors#fetch' })).not.toThrow()
  expect(observer.observedActors).toEqual([])
  expect(observer.requests).toBe(0)
}
