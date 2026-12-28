import { create } from 'zustand'
import type { ProjectFeatureStage } from '../data/project-feature-schema'

export type OverviewProjectSubTab = 'roadmap' | 'files' | 'context'
export type OverviewRoadmapFilter = 'all' | 'pending' | 'blocked' | ProjectFeatureStage
export type OverviewCompactLevel = 'projects' | 'project' | 'feature' | 'uncategorized'

export interface OverviewStoreState {
  selectedProjectUri: string | null
  selectedFeatureId: string | null
  projectSubTab: OverviewProjectSubTab
  roadmapFilter: OverviewRoadmapFilter
  compactLevel: OverviewCompactLevel

  selectProject: (uri: string | null) => void
  selectUncategorized: () => void
  selectFeature: (id: string | null) => void
  setProjectSubTab: (tab: OverviewProjectSubTab) => void
  setRoadmapFilter: (filter: OverviewRoadmapFilter) => void
  setCompactLevel: (level: OverviewCompactLevel) => void
  goBackCompact: () => void
}

export const useOverviewStore = create<OverviewStoreState>((set) => ({
  selectedProjectUri: null,
  selectedFeatureId: null,
  projectSubTab: 'roadmap',
  roadmapFilter: 'all',
  compactLevel: 'projects',

  selectProject: (uri) => set({
    selectedProjectUri: uri,
    selectedFeatureId: null,
    projectSubTab: 'roadmap',
    compactLevel: uri ? 'project' : 'projects',
  }),
  selectUncategorized: () => set({
    selectedProjectUri: null,
    selectedFeatureId: null,
    compactLevel: 'uncategorized',
  }),
  selectFeature: (id) => set((state) => ({
    selectedFeatureId: id,
    compactLevel: id ? 'feature' : (state.selectedProjectUri ? 'project' : 'projects'),
  })),
  setProjectSubTab: (projectSubTab) => set({ projectSubTab }),
  setRoadmapFilter: (roadmapFilter) => set({ roadmapFilter }),
  setCompactLevel: (compactLevel) => set({ compactLevel }),
  goBackCompact: () => set((state) => {
    if (state.compactLevel === 'feature') {
      return { selectedFeatureId: null, compactLevel: state.selectedProjectUri ? 'project' : 'projects' }
    }
    if (state.compactLevel === 'project' || state.compactLevel === 'uncategorized') {
      return { selectedProjectUri: null, selectedFeatureId: null, compactLevel: 'projects' }
    }
    return state
  }),
}))
