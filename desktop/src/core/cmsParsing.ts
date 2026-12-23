/**
 * Compatibility entry point for Apple CMS parsers. Canonical Catalog and
 * Resource Detail parsing live in their respective modules.
 */

export { parseSourceCategories as parseCMSCategories, parseCatalogPage as parseCMSList } from './catalogParsing'
export { decodeJson as decodeCMSJson } from './cmsParsingShared'
export {
  parseResourceDetail as parseCMSDetail,
  parseResourcePlaySources as parsePlaySources
} from './resourceDetailParsing'
