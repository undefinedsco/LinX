/**
 * useEntity Hook
 * 
 * 查询和订阅单个实体（支持本地和远程 IRI）。
 * 
 * 查询使用 drizzle-solid 的 findByIri。
 * 订阅暂未启用。
 * 
 * - 进入页面时自动 fetch
 * - 自动订阅变更（待实现）
 * - 离开页面时自动取消订阅
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { useSolidDatabase } from '@/providers/solid-database-provider'
import type { PodResource as PodResourceSchema, InferTableData } from '@undefineds.co/drizzle-solid'

type PodResource = PodResourceSchema<any>

export interface UseEntityOptions<T> {
  /** 数据更新时的回调（除了更新内部 state，还可以做额外操作如更新缓存） */
  onUpdate?: (data: T, iri: string) => void
  /** 实体被删除时的回调 */
  onDelete?: () => void
  /** 发生错误时的回调 */
  onError?: (error: Error) => void
  /** 是否启用（默认 true，设为 false 可暂停查询/订阅） */
  enabled?: boolean
}

interface EntityTarget {
  db: unknown
  resource: PodResource
  iri: string
}

interface EntityState<T> {
  data: T | null
  isLoading: boolean
  error: Error | null
  target: EntityTarget | null
}

function matchesEntityTarget(
  target: EntityTarget | null,
  db: unknown,
  resource: PodResource,
  iri: string | null | undefined,
): boolean {
  return Boolean(
    target &&
    db &&
    iri &&
    target.db === db &&
    target.resource === resource &&
    target.iri === iri
  )
}

export interface UseEntityResult<T> {
  /** 实体数据 */
  data: T | null
  /** 是否正在加载 */
  isLoading: boolean
  /** 错误信息 */
  error: Error | null
  /** 手动刷新 */
  refresh: () => Promise<void>
}

/**
 * 查询和订阅单个实体
 * 
 * @param resource - Pod resource schema definition
 * @param iri - 实体的完整 IRI（本地或远程），为 null 时不查询
 * @param options - 可选配置
 * 
 * @example
 * ```typescript
 * // 查询联系人的 Profile（可能是远程的）
 * const { data: profile, isLoading, refresh } = useEntity(
 *   solidProfileResource,
 *   contact.about
 * )
 * 
 * // 查询 Agent（可能是本地或远程的）
 * const { data: agent } = useEntity(
 *   agentResource,
 *   contact.about,
 *   {
 *     onUpdate: (data) => {
 *       // 同步更新本地缓存
 *       contactOps.updateContact(contactId, {
 *         name: data.name,
 *         avatarUrl: data.avatarUrl,
 *         lastSyncedAt: new Date(),
 *       })
 *     }
 *   }
 * )
 * ```
 */
export function useEntity<TResource extends PodResource>(
  resource: TResource,
  iri: string | null | undefined,
  options: UseEntityOptions<InferTableData<TResource>> = {}
): UseEntityResult<InferTableData<TResource>> {
  const { db } = useSolidDatabase()
  const { onUpdate, onDelete, onError, enabled = true } = options
  
  // 用 ref 保存 callbacks，避免 effect 依赖变化导致重复请求
  const callbacksRef = useRef({ onUpdate, onDelete, onError })
  callbacksRef.current = { onUpdate, onDelete, onError }

  const requestIdRef = useRef(0)
  const activeTargetRef = useRef<{
    db: typeof db
    resource: TResource
    iri: string | null | undefined
    enabled: boolean
  }>({ db, resource, iri, enabled })
  activeTargetRef.current = { db, resource, iri, enabled }

  const [state, setState] = useState<EntityState<InferTableData<TResource>>>({
    data: null,
    isLoading: false,
    error: null,
    target: null,
  })

  // Fetch 数据
  const fetchData = useCallback(async () => {
    if (!db || !iri || !enabled) return

    const active = activeTargetRef.current
    if (
      active.db !== db ||
      active.resource !== resource ||
      active.iri !== iri ||
      active.enabled !== true
    ) {
      return
    }

    const currentRequestId = ++requestIdRef.current
    const target: EntityTarget = { db, resource, iri }
    const isCurrentRequest = () => {
      const currentActive = activeTargetRef.current
      return (
        requestIdRef.current === currentRequestId &&
        currentActive.db === target.db &&
        currentActive.resource === target.resource &&
        currentActive.iri === target.iri &&
        currentActive.enabled === true
      )
    }

    setState((prev) => ({
      data: matchesEntityTarget(prev.target, db, resource, iri) ? prev.data : null,
      isLoading: true,
      error: null,
      target,
    }))

    try {
      if (typeof (db as any).findByIri !== 'function') {
        throw new Error('Solid database is missing findByIri support.')
      }
      const result = await (db as any).findByIri(resource as any, iri)
      if (!isCurrentRequest()) return
      setState({
        data: result,
        isLoading: false,
        error: null,
        target,
      })
      if (result) {
        callbacksRef.current.onUpdate?.(result, iri)
      }
    } catch (err) {
      if (!isCurrentRequest()) return
      const nextError = err instanceof Error ? err : new Error(String(err))
      setState({
        data: null,
        isLoading: false,
        error: nextError,
        target,
      })
      callbacksRef.current.onError?.(nextError)
    }
  }, [db, resource, iri, enabled])

  // 手动刷新
  const refresh = useCallback(async () => {
    await fetchData()
  }, [fetchData])

  // 自动 fetch + 订阅
  useEffect(() => {
    if (!db || !iri || !enabled) {
      requestIdRef.current += 1
      setState({
        data: null,
        isLoading: false,
        error: null,
        target: null,
      })
      return
    }

    // 首次 fetch
    fetchData()

    // TODO: 等 drizzle-solid 支持后启用订阅
    // const unsubscribe = db.subscribeByIri(resource, iri, {
    //   onUpdate: (newData) => {
    //     setData(newData)
    //     callbacksRef.current.onUpdate?.(newData)
    //   },
    //   onDelete: () => {
    //     setData(null)
    //     callbacksRef.current.onDelete?.()
    //   },
    //   onError: (err) => {
    //     setError(err)
    //     callbacksRef.current.onError?.(err)
    //   },
    // })
    // return () => unsubscribe()

    return () => {
      requestIdRef.current += 1
    }
  }, [db, resource, iri, enabled, fetchData])

  const isTargetCurrent = enabled && matchesEntityTarget(state.target, db, resource, iri)
  return {
    data: isTargetCurrent ? state.data : null,
    isLoading: isTargetCurrent ? state.isLoading : false,
    error: isTargetCurrent ? state.error : null,
    refresh,
  }
}
