import { create } from 'zustand'
import type { ProjectTrackStage } from '../data/project-track-schema'

export type OverviewProjectSubTab = 'roadmap' | 'autonomy' | 'wiki'
export type OverviewRoadmapFilter = 'all' | 'pending' | 'blocked' | ProjectTrackStage | `tag:${string}`
export type OverviewCompactLevel = 'projects' | 'project' | 'track' | 'uncategorized'

export interface OverviewStoreState {
  selectedProjectUri: string | null
  selectedTrackId: string | null
  projectSubTab: OverviewProjectSubTab
  roadmapFilter: OverviewRoadmapFilter
  compactLevel: OverviewCompactLevel

  selectProject: (uri: string | null) => void
  selectUncategorized: () => void
  selectTrack: (id: string | null) => void
  setProjectSubTab: (tab: OverviewProjectSubTab) => void
  setRoadmapFilter: (filter: OverviewRoadmapFilter) => void
  setCompactLevel: (level: OverviewCompactLevel) => void
  goBackCompact: () => void
}

export const useOverviewStore = create<OverviewStoreState>((set) => ({
  selectedProjectUri: null,
  selectedTrackId: null,
  projectSubTab: 'roadmap',
  roadmapFilter: 'all',
  compactLevel: 'projects',

  selectProject: (uri) => set({
    selectedProjectUri: uri,
    selectedTrackId: null,
    projectSubTab: 'roadmap',
    roadmapFilter: 'all',
    compactLevel: uri ? 'project' : 'projects',
  }),
  selectUncategorized: () => set({
    selectedProjectUri: null,
    selectedTrackId: null,
    compactLevel: 'uncategorized',
  }),
  selectTrack: (id) => set((state) => ({
    selectedTrackId: id,
    compactLevel: id ? 'track' : (state.selectedProjectUri ? 'project' : 'projects'),
  })),
  setProjectSubTab: (projectSubTab) => set({ projectSubTab }),
  setRoadmapFilter: (roadmapFilter) => set({ roadmapFilter }),
  setCompactLevel: (compactLevel) => set({ compactLevel }),
  goBackCompact: () => set((state) => {
    if (state.compactLevel === 'track') {
      return { selectedTrackId: null, compactLevel: state.selectedProjectUri ? 'project' : 'projects' }
    }
    if (state.compactLevel === 'project' || state.compactLevel === 'uncategorized') {
      return { selectedProjectUri: null, selectedTrackId: null, compactLevel: 'projects' }
    }
    return state
  }),
}))
