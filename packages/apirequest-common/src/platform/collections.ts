export type CollectionsPlatformDef = {
  initCollectionsSync: () => void | Promise<void>
  loadUserCollections?: (collectionType: "REST" | "GQL") => Promise<void>
}
