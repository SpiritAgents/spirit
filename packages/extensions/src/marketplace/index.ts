export {
  ALL_MARKETPLACE_SOURCE_ID,
  BUILT_IN_MARKETPLACE_SOURCE_ID,
  PERSONAL_MARKETPLACE_SOURCE_ID,
  type MarketplaceRegistryRoot,
  type MarketplaceSourceIndexRead,
  type MarketplaceSourceKind,
  type MarketplaceSourceRecord,
} from "./types.js";
export {
  classifyMarketplaceLocator,
  type ClassifiedMarketplaceLocator,
  type ClassifyMarketplaceLocatorOptions,
} from "./locator.js";
export {
  MARKETPLACES_DIR_NAME,
  MARKETPLACES_REGISTRY_FILE_NAME,
  marketplacesDirPath,
  marketplaceSourceDirPath,
  marketplaceSourceIdForLocator,
  readMarketplaceSourceRegistry,
  writeMarketplaceSourceRegistry,
} from "./registry-store.js";
export { ensureGitSourceClone, gitSourceRepoDir, type MarketplaceGitRunner } from "./git-source.js";
export {
  httpIndexSnapshotPath,
  readHttpIndexSource,
  type MarketplaceIndexFetch,
  type MarketplaceIndexFetchResponse,
} from "./http-index-source.js";
export {
  addMarketplaceSource,
  readMarketplaceSourceIndex,
  removeMarketplaceSource,
  type MarketplaceSourceManagerContext,
} from "./sources.js";
export {
  buildExtensionDumpFromEntry,
  installMarketplaceExtensionEntry,
  type InstallMarketplaceExtensionEntryRequest,
  type MarketplaceInstallContext,
} from "./install.js";
export {
  ensurePersonalMarketplace,
  personalRegistryRoot,
  personalSourceRecord,
  readPersonalMarketplaceIndex,
  removePersonalRegistryEntry,
  upsertPersonalRegistryEntry,
} from "./personal.js";
export {
  checkExtensionUpdate,
  installMarketplaceExtensionByName,
  listAllMarketplaceSources,
  readMarketplaceIndexForSource,
  resolveMarketplaceExtensionEntry,
  updateExtensionById,
  type MarketplaceExtensionUpdate,
  type MarketplaceHostContext,
  type MarketplaceResolvedEntry,
} from "./resolve.js";
export {
  importPreparedDirectoryToPersonal,
  type ImportPreparedDirectoryToPersonalRequest,
} from "./import-zip.js";
export {
  compareMarketplaceDisplayOrder,
  readMarketplaceCatalog,
  readMarketplaceCatalogForSource,
  type MarketplaceCatalogItem,
} from "./catalog.js";
