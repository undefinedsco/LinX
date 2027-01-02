import { useEffect, useState } from 'react'

import { useCardDialog } from '@/lib/card-dialog'
import { copyFilesText } from '../../app/platform-actions'
import { useFilesStore } from '../../app/store'
import {
  planFolderChildOpenEffect,
  projectFolderChildCopyText,
  projectSelectedFolderChildCopyText,
  shouldClearFolderChildSheet,
  type FolderChildOpenTrigger,
} from './folder-navigation-workflow-model'
import type { FilesDetail, FilesEntry } from '../../domain/resource/resource-model'

export function useFolderDetailNavigationController({
  childUriSet,
  selectedChildren,
  siblingUris = [],
}: {
  childUriSet: Set<string>
  selectedChildren: FilesEntry[]
  /** Cards of this folder in display order, for ‹ › in the card popup. */
  siblingUris?: string[]
}) {
  const openCard = useCardDialog((state) => state.open)
  const selectTreeNode = useFilesStore((state) => state.selectTreeNode)
  const selectFile = useFilesStore((state) => state.selectFile)
  const setDetailTab = useFilesStore((state) => state.setDetailTab)
  const requestEditableFileInlineEdit = useFilesStore((state) => state.requestEditableFileInlineEdit)
  const [sheetChild, setSheetChild] = useState<FilesDetail | null>(null)

  useEffect(() => {
    if (shouldClearFolderChildSheet({ sheetChild, childUriSet })) {
      setSheetChild(null)
    }
  }, [childUriSet, sheetChild])

  function openUploadedResource(uri: string) {
    selectFile(uri)
    setDetailTab('preview')
  }

  function openChild(
    child: FilesEntry,
    trigger: FolderChildOpenTrigger,
    options?: { singleTapOpen?: boolean },
  ) {
    const effect = planFolderChildOpenEffect(child, trigger, options)
    switch (effect.type) {
      case 'browse-container':
        selectTreeNode(effect.treeNodeId, child.uri)
        break
      case 'open-editable-inline':
        selectFile(effect.file.uri)
        setDetailTab('preview')
        requestEditableFileInlineEdit(effect.file.uri)
        break
      case 'open-editable-sheet':
        setSheetChild(effect.file)
        break
      case 'open-card':
        openCard({ uri: effect.uri, siblings: siblingUris, from: 'folder' })
        break
      case 'select-file-preview':
        selectFile(effect.fileUri)
        setDetailTab('preview')
        break
      case 'noop':
        break
    }
  }

  function copyChildUri(child: FilesEntry) {
    void copyFilesText(projectFolderChildCopyText(child))
  }

  function copySelectedChildUris() {
    void copyFilesText(projectSelectedFolderChildCopyText(selectedChildren))
  }

  function closeSheetChild() {
    setSheetChild(null)
  }

  return {
    closeSheetChild,
    copyChildUri,
    copySelectedChildUris,
    openChild,
    openUploadedResource,
    sheetChild,
  }
}
