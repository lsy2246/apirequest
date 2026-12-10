import { z } from "zod"
import type { PublicationVariable } from "./documentation-variables"
import {
  translateToNewEnvironmentVariables,
  type EnvironmentVariable,
} from "./environment"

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
}

export type PublicationDetails = Publication & {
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
  version: string
  updatedOn: string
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
  variableOverrides?: PublicationVariableOverride[]
}

export type PublicationVariableOverride = { key: string; value: string | null }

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
export const publicationInput = z.object({
  title: z.string().trim().min(1).max(300),
  requestIDs: z.array(z.string().min(1).max(200)).min(1),
  environmentID: z.string().min(1).max(200).nullable().optional(),
  variableSettings: z
    .array(
      z.object({
        key: z.string().min(1).max(256),
        enabled: z.boolean().optional(),
        value: z.string().max(16384).optional(),
        requests: z
          .array(
            z.object({
              id: z.string().min(1).max(200),
              value: z.string().max(16384),
            })
          )
          .optional(),
      })
    )
    .optional(),
})

export type PublicationInput = z.infer<typeof publicationInput>
export type PublicationVariableSetting = NonNullable<
  PublicationInput["variableSettings"]
>[number]
export const publicationVariableInput = publicationInput.pick({
  requestIDs: true,
  environmentID: true,
})

const publicationVariable = z.object({
  key: z.string().min(1),
  secret: z.boolean().optional(),
  initialValue: z.string().optional(),
  currentValue: z.string().optional(),
  value: z.string().optional(),
})

export function publicationEnvironmentVariables(
  value: unknown
): EnvironmentVariable[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const parsed = publicationVariable.safeParse(item)
    if (!parsed.success) return []
    const variable = translateToNewEnvironmentVariables(parsed.data)
    return [
      {
        ...variable,
        initialValue: variable.secret ? "" : variable.initialValue,
        currentValue: variable.secret ? "" : variable.currentValue,
      },
    ]
  })
}
