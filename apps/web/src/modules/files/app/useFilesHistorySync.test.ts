import { renderHook, act } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useFilesStore } from './store'
import {
  LINX_FILES_NAV_STATE_KEY,
  navigateFilesBack,
  navigateToFilesBreadcrumb,
  readFilesNavHistoryState,
  useFilesHistorySync,
} from './useFilesHistorySync'

describe('useFilesHistorySync & breadcrumb rewind', () => {
  const all = 'all'
  const aUri = 'https://pod.example/a/'
  const aNode = `container:${aUri}`
  const bUri = 'https://pod.example/a/b/'
  const bNode = `container:${bUri}`
  const cUri = 'https://pod.example/a/b/c/'
  const cNode = `container:${cUri}`

  beforeEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/files')
    useFilesStore.setState({
      selectedTreeNodeId: all,
      selectedFileId: null,
      selectedFileIds: new Set<string>(),
      folderHistory: [],
      editableFileSheetOpenRequestUri: null,
    })
  })

  it('rewinds window.history on compact breadcrumb jump so back steps to root instead of stale child b', () => {
    const stack: unknown[] = [{}]
    let cursor = 0

    vi.spyOn(window.history, 'pushState').mockImplementation((state) => {
      stack.splice(cursor + 1)
      stack.push(state)
      cursor = stack.length - 1
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
    })
    vi.spyOn(window.history, 'replaceState').mockImplementation((state) => {
      stack[cursor] = state
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
    })
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation((delta = 0) => {
      const next = cursor + delta
      if (next < 0 || next >= stack.length) return
      cursor = next
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
      window.dispatchEvent(new PopStateEvent('popstate', { state: stack[cursor] }))
    })
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => {
      window.history.go(-1)
    })

    Object.defineProperty(window.history, 'state', { configurable: true, value: stack[0] })

    renderHook(() => useFilesHistorySync({ compact: true }))

    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: aNode, containerUri: aUri, selectContainerDetail: false })
    })
    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: bNode, containerUri: bUri, selectContainerDetail: false })
    })
    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: cNode, containerUri: cUri, selectContainerDetail: false })
    })

    expect(stack).toHaveLength(4)
    expect(readFilesNavHistoryState(window.history.state)).toEqual({
      selectedFileId: null,
      selectedTreeNodeId: cNode,
      depth: 3,
    })

    // Click breadcrumb `a` from `c` -> rewinds history by -2 to `a` (depth 1).
    act(() => {
      const rewound = navigateToFilesBreadcrumb({
        compact: true,
        target: { treeNodeId: aNode, containerUri: aUri },
        folderHistory: useFilesStore.getState().folderHistory,
        navigateToBreadcrumb: useFilesStore.getState().navigateToBreadcrumb,
      })
      expect(rewound).toBe(true)
    })

    expect(goSpy).toHaveBeenCalledWith(-2)
    expect(cursor).toBe(1)
    expect(useFilesStore.getState()).toMatchObject({
      selectedTreeNodeId: aNode,
      selectedFileId: null,
      folderHistory: [{ treeNodeId: all, selectedFileId: null, scrollKey: null }],
    })

    // Clicking `<` from `a` MUST step back to `all` (root), NEVER forward into `b`.
    act(() => {
      navigateFilesBack({
        compact: true,
        selectFile: useFilesStore.getState().selectFile,
        goBackFolder: useFilesStore.getState().goBackFolder,
      })
    })

    expect(backSpy).toHaveBeenCalledTimes(1)
    expect(cursor).toBe(0)
    expect(useFilesStore.getState()).toMatchObject({
      selectedTreeNodeId: all,
      selectedFileId: null,
      folderHistory: [],
    })
  })

  it('rewinds window.history to depth 0 when clicking root breadcrumb 全部文件 from c', () => {
    const stack: unknown[] = [{}]
    let cursor = 0

    vi.spyOn(window.history, 'pushState').mockImplementation((state) => {
      stack.splice(cursor + 1)
      stack.push(state)
      cursor = stack.length - 1
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
    })
    const goSpy = vi.spyOn(window.history, 'go').mockImplementation((delta = 0) => {
      const next = cursor + delta
      if (next < 0 || next >= stack.length) return
      cursor = next
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
      window.dispatchEvent(new PopStateEvent('popstate', { state: stack[cursor] }))
    })
    Object.defineProperty(window.history, 'state', { configurable: true, value: stack[0] })

    renderHook(() => useFilesHistorySync({ compact: true }))

    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: aNode, containerUri: aUri, selectContainerDetail: false })
    })
    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: bNode, containerUri: bUri, selectContainerDetail: false })
    })
    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: cNode, containerUri: cUri, selectContainerDetail: false })
    })

    act(() => {
      const rewound = navigateToFilesBreadcrumb({
        compact: true,
        target: { treeNodeId: all, containerUri: null },
        folderHistory: useFilesStore.getState().folderHistory,
        navigateToBreadcrumb: useFilesStore.getState().navigateToBreadcrumb,
      })
      expect(rewound).toBe(true)
    })

    expect(goSpy).toHaveBeenCalledWith(-3)
    expect(cursor).toBe(0)
    expect(readFilesNavHistoryState(window.history.state)).toBeNull()
    expect(useFilesStore.getState()).toMatchObject({
      selectedTreeNodeId: all,
      selectedFileId: null,
      folderHistory: [],
    })
  })

  it('falls back to direct navigateToBreadcrumb and replaces stale history entry when ancestor is not in folderHistory', () => {
    const stack: unknown[] = [{}]
    let cursor = 0

    vi.spyOn(window.history, 'pushState').mockImplementation((state) => {
      stack.splice(cursor + 1)
      stack.push(state)
      cursor = stack.length - 1
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
    })
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState').mockImplementation((state) => {
      stack[cursor] = state
      Object.defineProperty(window.history, 'state', { configurable: true, value: stack[cursor] })
    })
    const goSpy = vi.spyOn(window.history, 'go')
    Object.defineProperty(window.history, 'state', { configurable: true, value: stack[0] })

    // Deep-linked straight into `c` with empty folderHistory, then entered `d`.
    const dUri = 'https://pod.example/a/b/c/d/'
    const dNode = `container:${dUri}`
    useFilesStore.setState({ selectedTreeNodeId: cNode, selectedFileId: null, folderHistory: [] })

    renderHook(() => useFilesHistorySync({ compact: true }))

    act(() => {
      useFilesStore.getState().enterFolder({ treeNodeId: dNode, containerUri: dUri, selectContainerDetail: false })
    })

    expect(readFilesNavHistoryState(window.history.state)).toEqual({
      selectedFileId: null,
      selectedTreeNodeId: dNode,
      depth: 1,
    })

    act(() => {
      const rewound = navigateToFilesBreadcrumb({
        compact: true,
        target: { treeNodeId: bNode, containerUri: bUri },
        folderHistory: useFilesStore.getState().folderHistory,
        navigateToBreadcrumb: useFilesStore.getState().navigateToBreadcrumb,
      })
      expect(rewound).toBe(false)
    })

    expect(goSpy).not.toHaveBeenCalled()
    expect(replaceStateSpy).toHaveBeenCalled()
    expect((window.history.state as Record<string, unknown>)[LINX_FILES_NAV_STATE_KEY]).toBeUndefined()
    expect(useFilesStore.getState()).toMatchObject({
      selectedTreeNodeId: bNode,
      selectedFileId: null,
      folderHistory: [],
    })
  })

  it('skips window.history.go in non-compact mode', () => {
    const goSpy = vi.spyOn(window.history, 'go')
    useFilesStore.setState({
      selectedTreeNodeId: cNode,
      selectedFileId: cUri,
      folderHistory: [
        { treeNodeId: all, selectedFileId: null, scrollKey: null },
        { treeNodeId: aNode, selectedFileId: null, scrollKey: null },
        { treeNodeId: bNode, selectedFileId: null, scrollKey: null },
      ],
    })

    const rewound = navigateToFilesBreadcrumb({
      compact: false,
      target: { treeNodeId: aNode, containerUri: aUri },
      folderHistory: useFilesStore.getState().folderHistory,
      navigateToBreadcrumb: useFilesStore.getState().navigateToBreadcrumb,
    })

    expect(rewound).toBe(false)
    expect(goSpy).not.toHaveBeenCalled()
    expect(useFilesStore.getState()).toMatchObject({
      selectedTreeNodeId: aNode,
      selectedFileId: null,
      folderHistory: [{ treeNodeId: all, selectedFileId: null, scrollKey: null }],
    })
  })
})
