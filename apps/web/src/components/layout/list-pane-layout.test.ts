import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { listModuleSourceFiles } from '@/test/module-architecture'

/**
 * Every list pane takes its header from `ListPaneShell`: one search box, one ⋯,
 * views in a strip below. A pane that builds its own header drifts from the rest.
 *
 * These files did so before this rule and are not search lists: fixed category
 * menus, and headers of a detail pane. The list may only get shorter.
 */
const OWN_HEADER_ALLOWED = [
  'src/modules/chat/components/HostSessionListView.tsx',
  'src/modules/files/features/list/FilesListPane.tsx',
  'src/modules/model-services/features/detail/ModelServicesContentPane.tsx',
  'src/modules/model-services/features/list/ModelServicesListPane.tsx',
  'src/modules/settings/features/list/SettingsListPane.tsx',
  'src/modules/settings/ui/SettingsContentView.tsx',
]

it('lets only the shared layout build a list header', () => {
  const own = listModuleSourceFiles('src/modules')
    .filter((file) => /bg-layout-list-header|LIST_PANE_HEADER_CLASS/u.test(readFileSync(file, 'utf8')))
    .sort()
  expect(own, 'Use ListPaneShell (components/layout) for a list pane, with `back` for a secondary list').toEqual(OWN_HEADER_ALLOWED)
})
