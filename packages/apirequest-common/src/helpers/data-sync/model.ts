import { workbenchSyncModel } from "@apirequest/data"

export const {
  kinds, EntrySchema, PackageSchema, makePackage, MAX_PACKAGE_BYTES, canonical, fingerprint,
  withDependencies, mergeCatalog, restoreOmitted, sanitizeEntry, compare, encodePackage, decodePackage,
} = workbenchSyncModel
export type Entry = workbenchSyncModel.Entry
export type ConfigPackage = workbenchSyncModel.ConfigPackage
export type SyncRow = workbenchSyncModel.SyncRow
