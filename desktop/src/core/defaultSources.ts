/**
 * Preset real TVBox/CMS sources bundled with the desktop app so first launch
 * works without importing JSON (public site metadata only; no credentials).
 */

import defaults from './defaultSources.json'
import { parseConfigDocumentJSON } from './multiRepo'
import { TVBoxConfig } from './tvbox'

export interface PresetSourceDefinition {
  key: string
  name: string
  type: number
  api: string
  searchable?: number
  quickSearch?: number
  filterable?: number
  /** Absolute public rule/script URL; a combined preset has no repository base URL. */
  ext?: string
  /** Android Spider only. It is downloaded and run solely after per-site authorization. */
  jar?: string
}

export interface PresetDefaultsFile {
  name?: string
  author?: string
  sites: PresetSourceDefinition[]
}

export const DEFAULT_SOURCES_JSON = defaults as PresetDefaultsFile

export const DEFAULT_SOURCES_RAW = JSON.stringify(DEFAULT_SOURCES_JSON, null, 2)

export function parseDefaultSources(): TVBoxConfig {
  const document = parseConfigDocumentJSON(DEFAULT_SOURCES_JSON as unknown as import('./jsonValue').JsonValue)
  if (document.kind !== 'config') throw new Error('内置配置必须是 TVBox 单配置文档')
  return document.config
}
