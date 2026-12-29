import { describe, expect, it } from 'vitest'
import {
  buildFolderBreadcrumbs,
  popFolderHistory,
  pushFolderHistory,
  projectCurrentFolderPath,
  type FolderHistoryEntry,
} from './folder-history'

describe('folder history', () => {
  const root: FolderHistoryEntry = {
    treeNodeId: 'container:https://pod.example/public/',
    selectedFileId: 'https://pod.example/public/report.md',
    scrollKey: 'public:24',
  }

  it('pushes the current browser location and restores it on back', () => {
    const history = pushFolderHistory([], root)

    expect(popFolderHistory(history)).toEqual({
      history: [],
      target: root,
    })
  })

  it('bounds retained history without duplicating the latest location', () => {
    const history = Array.from({ length: 50 }, (_, index) => ({
      treeNodeId: `container:https://pod.example/${index}/`,
      selectedFileId: null,
      scrollKey: null,
    }))

    const next = pushFolderHistory(history, history[49])
    expect(next).toHaveLength(50)
    expect(next[next.length - 1]).toEqual(history[49])
  })

  it('projects a compact decoded path for the list head', () => {
    expect(projectCurrentFolderPath({
      kind: 'container',
      containerUri: 'https://pod.example/public/Project%20Notes/',
    })).toBe('/public/Project Notes')
    expect(projectCurrentFolderPath({ kind: 'all' })).toBe('全部文件')
  })

  it('builds ordered clickable breadcrumb segments relative to the pod root', () => {
    expect(buildFolderBreadcrumbs({ kind: 'all' })).toEqual([
      { id: 'all', treeNodeId: 'all', label: '全部文件', containerUri: null, isCurrent: true },
    ])

    expect(buildFolderBreadcrumbs({ kind: 'recent' })).toEqual([
      { id: 'all', treeNodeId: 'all', label: '全部文件', containerUri: null, isCurrent: false },
      { id: 'smart-root:recent', treeNodeId: 'smart-root:recent', label: '最近使用', containerUri: null, isCurrent: true },
    ])

    expect(buildFolderBreadcrumbs(
      {
        kind: 'container',
        containerUri: 'https://pod.example/alice/projects/linx%20pod/',
      },
      'https://pod.example/alice/',
    )).toEqual([
      { id: 'all', treeNodeId: 'all', label: '全部文件', containerUri: null, isCurrent: false },
      {
        id: 'https://pod.example/alice/projects/',
        treeNodeId: 'container:https://pod.example/alice/projects/',
        label: 'projects',
        containerUri: 'https://pod.example/alice/projects/',
        isCurrent: false,
      },
      {
        id: 'https://pod.example/alice/projects/linx%20pod/',
        treeNodeId: 'container:https://pod.example/alice/projects/linx%20pod/',
        label: 'linx pod',
        containerUri: 'https://pod.example/alice/projects/linx%20pod/',
        isCurrent: true,
      },
    ])

    expect(buildFolderBreadcrumbs({
      kind: 'local-workspace',
      localPath: '/Users/demo/repo',
    })).toEqual([
      { id: 'all', treeNodeId: 'all', label: '全部文件', containerUri: null, isCurrent: false },
      { id: 'local-workspace', treeNodeId: '/Users/demo/repo', label: '/Users/demo/repo', containerUri: null, isCurrent: true },
    ])
  })
})
