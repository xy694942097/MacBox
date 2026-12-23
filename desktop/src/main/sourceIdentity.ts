import type { PlaybackHistoryEntry, SourceLibraryPreferences } from '../core'
import { playbackKey } from '../core/playbackHistory'
import { siteIdentity } from '../core/tvbox'
import type { StoredConfig } from './configCatalog'

/**
 * A source keeps its ID when the warehouse reorders or renames it.
 * Exact duplicate key/API entries are distinguished only by their occurrence.
 */
export function siteEntryIds(config: Pick<StoredConfig, 'id' | 'sites'>): string[] {
  const occurrences = new Map<string, number>()
  return config.sites.map((site) => {
    const key = JSON.stringify([site.key, site.api])
    const occurrence = (occurrences.get(key) ?? 0) + 1
    occurrences.set(key, occurrence)
    const duplicateSuffix = occurrence === 1 ? '' : `::${occurrence}`
    return `${config.id}::${key}${duplicateSuffix}`
  })
}

interface LegacySiteIdState {
  selectedSiteId?: string
  preferences?: SourceLibraryPreferences
  playbackHistory: PlaybackHistoryEntry[]
}

function migrateIds(ids: string[], migrations: Map<string, string>): string[] {
  return [...new Set(ids.map((id) => migrations.get(id) ?? id))]
}

/** Migrate version-1 state in memory; StateStore persists it through its normal atomic write. */
export function migrateLegacySiteIds(configs: StoredConfig[], state: LegacySiteIdState): void {
  const migrations = new Map<string, string>()
  for (const config of configs) {
    const nextIds = siteEntryIds(config)
    config.sites.forEach((site, index) => {
      const legacyId = `${config.id}::${index}::${siteIdentity(site)}`
      migrations.set(legacyId, nextIds[index])
    })
  }

  if (state.selectedSiteId) {
    state.selectedSiteId = migrations.get(state.selectedSiteId) ?? state.selectedSiteId
  }

  const preferences = state.preferences
  if (preferences) {
    preferences.hiddenSiteIds = migrateIds(preferences.hiddenSiteIds, migrations)
    preferences.searchSourceIds = migrateIds(preferences.searchSourceIds, migrations)
    preferences.enabledSpiderSiteIds = migrateIds(preferences.enabledSpiderSiteIds, migrations)
    for (const [configId, siteIds] of Object.entries(preferences.siteOrderByRepo)) {
      preferences.siteOrderByRepo[configId] = migrateIds(siteIds, migrations)
    }
  }

  for (const entry of state.playbackHistory) {
    const nextSiteId = migrations.get(entry.siteId)
    if (!nextSiteId) continue
    entry.siteId = nextSiteId
    entry.id = playbackKey(entry)
  }
}
