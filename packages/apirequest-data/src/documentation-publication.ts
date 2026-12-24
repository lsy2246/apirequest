import { publicationOptions, type PublicationOptions } from "./publication-history"
import { z } from "zod"
import type { PublicationVariable } from "./documentation-variables"
import { EnvironmentVariable } from "./environment"

export type PublicationRequest = { id: string; name: string; method?: string }

export type PublicationFolder = {
  id: string
  name: string
  folders: PublicationFolder[]
  requests: PublicationRequest[]
}

export type Publication = {
  id: string
  title: string
  url: string
  requestCount?: number
  revision?: number
  options?: PublicationOptions
  changed?: boolean
}

export type PublicationDetails = Publication & {
  followFolderIDs?: string[]
  requests: (PublicationRequest & { path: string[] })[]
  environmentID?: string | null
  environmentName?: string | null
  variableSettings?: PublicationVariableSetting[]
  variables?: PublicationVariable[]
}

export type PublishedFolderInfo = { id?: string; name: string; data?: string }

export type PublishedDocumentOutline = {
  id: string
  title: string
  updatedOn: string
  shareHistory?: boolean
  environmentName: string | null
  overview: PublishedFolderInfo
  directory: PublicationFolder
}

export type PublishedSectionContent = {
  ancestors: PublishedFolderInfo[]
} & (
  | { type: "request"; request: unknown }
  | { type: "folder"; folder: PublishedFolderInfo }
)

export type PublishedDocumentSection = PublishedSectionContent & {
  updatedOn: string
  environmentVariables: unknown
}

type SourceRequest = {
  id?: string | null
  _ref_id?: string | null
  name: string
  method?: string
}

type SourceFolder = {
  id?: string | null
  _ref_id?: string | null
  name: string
  requests: SourceRequest[]
  folders: SourceFolder[]
}

export const publicationID = (item: Pick<SourceRequest, "id" | "_ref_id">) =>
  item.id || item._ref_id || ""

const publicationRootID = "publication-root"

export function publicationRoot<T extends SourceFolder>(
  folders: T[],
  name = ""
) {
  return { id: publicationRootID, name, folders, requests: [] }
}

// 子目录单独发布后，后续更新仍应从该目录找到原文档。选区跨目录时沿用首个根集合。
export function publicationCollectionID(root: SourceFolder, sourceID?: string) {
  const first = root.folders[0]
  if (!first) throw new Error("Missing published collection")
  let folder = root
  while (sourceID && !folder.requests.length && folder.folders.length === 1) {
    folder = folder.folders[0]
    if (publicationID(folder) === sourceID) return sourceID
  }
  return publicationID(first)
}

export function publicationDisplayRoot<
  T extends {
    id?: string | null
    name: string
    folders: T[]
    requests: readonly unknown[]
  },
>(root: T): T {
  if (
    root.id === publicationRootID &&
    root.folders.length === 1 &&
    !root.requests.length
  )
    return { ...root.folders[0], name: root.name }
  return root
}

export function publicationCatalog(folder: SourceFolder): PublicationFolder {
  return {
    id: publicationID(folder),
    name: folder.name,
    folders: folder.folders.map(publicationCatalog),
    requests: folder.requests.flatMap((request) => {
      const id = publicationID(request)
      return id ? [{ id, name: request.name, method: request.method }] : []
    }),
  }
}

export function publicationRequests(folder: PublicationFolder) {
  const entries: PublicationDetails["requests"] = []
  function visit(node: PublicationFolder, path: string[]) {
    for (const request of node.requests) entries.push({ ...request, path })
    for (const child of node.folders) visit(child, [...path, child.name])
  }
  visit(folder, [])
  return entries
}

export function selectPublicationRequests<T extends SourceFolder>(
  root: T,
  requestIDs: readonly string[]
): T {
  const remaining = new Set(requestIDs)
  function visit<F extends SourceFolder>(folder: F): F {
    const requests = folder.requests.filter((request) =>
      remaining.delete(publicationID(request))
    )
    const folders = folder.folders
      .map(visit)
      .filter((child) => child.requests.length || child.folders.length)
    return { ...folder, requests, folders }
  }
  const selected = visit(root)
  if (!requestIDs.length || remaining.size)
    throw new Error(
      "Selected requests are no longer available in the workspace"
    )
  return selected
}
// 只接受单个地址段，域名和 JSON 后缀由发布站管理，避免与历史路径混淆。
export const publicationSlug = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)

export const publicationInput = z.object({
  slug: publicationSlug.optional(),
  options: publicationOptions.optional(),
  title: z.string().trim().min(1),
  requestIDs: z.array(z.string().min(1).max(200)).min(1),
  environmentID: z.string().min(1).max(200).nullable().optional(),
  variableSettings: z.array(z.object({
    key: z.string().min(1),
    value: z.string().min(1),
  }).strict()).optional(),
})

export type PublicationInput = z.infer<typeof publicationInput>
export type PublicationVariableSetting = NonNullable<
  PublicationInput["variableSettings"]
>[number]
export const publicationVariableInput = publicationInput.pick({
  requestIDs: true,
  environmentID: true,
})

const publicationVariablesSchema = z.array(EnvironmentVariable)

export function publicationEnvironmentVariables(value: unknown): EnvironmentVariable[] {
  return publicationVariablesSchema.parse(value ?? []).map((variable) => ({
    ...variable,
    initialValue: variable.secret ? "" : variable.initialValue,
    currentValue: variable.secret ? "" : variable.currentValue,
  }))
}
