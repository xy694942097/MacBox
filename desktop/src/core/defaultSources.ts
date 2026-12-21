/**
 * Preset real TVBox/CMS sources bundled with the desktop app so first launch
 * works without importing JSON. The JSON is copied verbatim from
 * MacBox/DefaultSources.json (public site metadata only; no credentials).
 */

import defaults from './defaultSources.json'
import { parseTVBoxConfigJSON, TVBoxConfig } from './tvbox'

export interface PresetSourceDefinition {
  key: string
  name: string
  type: number
  api: string
  searchable?: number
  quickSearch?: number
}

export interface PresetDefaultsFile {
  name?: string
  author?: string
  sites: PresetSourceDefinition[]
}

export const DEFAULT_SOURCES_JSON = defaults as PresetDefaultsFile

export const DEFAULT_SOURCES_RAW = JSON.stringify(DEFAULT_SOURCES_JSON, null, 2)

export function parseDefaultSources(): TVBoxConfig {
  return parseTVBoxConfigJSON(DEFAULT_SOURCES_JSON as unknown as import('./jsonValue').JsonValue)
}
