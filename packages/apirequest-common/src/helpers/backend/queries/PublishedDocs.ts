import { backendOperation } from "~/helpers/backend/operation"
import * as TE from "fp-ts/TaskEither"
import * as E from "fp-ts/Either"
import { runGQLQuery } from "../GQLClient"
import type {
  UserPublishedDocsListQuery,
  PublishedDocs,
  PublishedDocQuery as GqlPublishedDocQuery,
} from "../graphql"
import {
  HoppCollection,
  HoppGQLRequest,
  HoppRESTRequest,
  makeCollection,
  parseGQLRequest,
  parseRESTRequest,
  type PublicationFolder,
  type PublishedDocumentOutline,
  type PublishedDocumentSection,
} from "@apirequest/data"
import { summaryAsNavigationRequest } from "~/helpers/collection-summary"
import type { CollectionDataProps } from "../helpers"
type GetUserPublishedDocsError = "user/not_authenticated"
type GetTeamPublishedDocsError = "team/not_found" | "team/access_denied"
// Type for a published doc item returned from list queries
export type PublishedDocListItem = {
  id: string
  title: string
  version: string
  autoSync: boolean
  url: string
  environmentName?: string | null
  collection: {
    id: string
  }
  createdOn: string
  updatedOn: string
}
// Type for a full published doc returned from single doc query
export type PublishedDoc = PublishedDocListItem & {
  metadata?: string
  creator?: {
    uid: string
    displayName: string
    email: string
    photoURL: string
  }
  collection: {
    id: string
    title: string
  }
  versions?: PublishedDocListItem[]
}
// Type for the GraphQL query response
export type PublishedDocQuery = {
  publishedDoc: PublishedDoc
}
export type CollectionFolder = {
  id?: string
  folders: CollectionFolder[]
  // Opaque JSON on the backend. Each request is shape-detected client-side
  // and routed through `parseRESTRequest` (REST) or `parseGQLRequest` (GQL).
  requests: any[]
  name: string
  data?: string
}
// Unified-collection requests can be REST or GQL bodies. Discriminate by shape
// using the same predicate the data package uses internally — `isGQLRequest`
// is gated on `query` + `url` + no `endpoint`.
export function translatePublishedRequest(req: any): HoppRESTRequest | HoppGQLRequest {
  // Object check first — `in` throws on primitives
  if (
    !!req &&
    typeof req === "object" &&
    "query" in req &&
    "url" in req &&
    !("endpoint" in req)
  ) {
    return parseGQLRequest(req)
  }
  return parseRESTRequest(req)
}
// Type for the versions list in the REST response source of truth: packages/apirequest-backend/src/published-docs/published-docs.model.ts
export type PublishedDocsVersion = {
  id: string
  slug: string
  version: string
  title: string
  autoSync: boolean
  url: string
  workspaceID: string
  workspaceType: string
  createdOn: string
  updatedOn: string
  creatorUid: string
  metadata: string
  documentTree: string
}
export type PublishedDocREST = PublishedDocsVersion & {
  versions?: PublishedDocsVersion[]
}
/**
 * Parses the data field (stringified JSON) to extract auth, headers, variables, and description
 * @param data The stringified JSON data from CollectionFolder
 * @returns Parsed CollectionDataProps with defaults if parsing fails
 */
function parseCollectionDataFromString(data?: string): CollectionDataProps {
  const defaultDataProps: CollectionDataProps = {
    auth: { authType: "inherit", authActive: true },
    headers: [],
    variables: [],
    description: null,
    preRequestScript: "",
    testScript: "",
  }
  if (!data) {
    return defaultDataProps
  }
  try {
    const parsed = JSON.parse(data) as Partial<CollectionDataProps>
    return {
      auth: parsed.auth || defaultDataProps.auth,
      headers: parsed.headers || defaultDataProps.headers,
      variables: parsed.variables || defaultDataProps.variables,
      description: parsed.description || defaultDataProps.description,
      preRequestScript:
        parsed.preRequestScript || defaultDataProps.preRequestScript,
      testScript: parsed.testScript || defaultDataProps.testScript,
    }
  } catch (error) {
    console.error("Failed to parse collection data:", error)
    return defaultDataProps
  }
}
/**
 * Converts a CollectionFolder (from backend REST API) to HoppCollection format
 * @param folder The CollectionFolder to convert
 * @returns HoppCollection in the proper format
 */
export function collectionFolderToHoppCollection(
  folder: CollectionFolder
): HoppCollection {
  // Parse the data field to extract auth, headers, variables, and description
  const {
    auth,
    headers,
    variables,
    description,
    preRequestScript,
    testScript,
  } = parseCollectionDataFromString(folder.data)
  return makeCollection({
    name: folder.name,
    folders: folder.folders.map(collectionFolderToHoppCollection),
    requests: (folder.requests || []).map(translatePublishedRequest),
    auth,
    headers,
    variables,
    description,
    id: folder.id,
    preRequestScript: preRequestScript ?? "",
    testScript: testScript ?? "",
  })
}

export function publishedOutlineToCollection(outline: PublishedDocumentOutline): HoppCollection {
  const visit = (node: PublicationFolder, data?: string): HoppCollection =>
    makeCollection({
      ...parseCollectionDataFromString(data),
      id: node.id,
      name: node.name,
      folders: node.folders.map((folder) => visit(folder)),
      requests: node.requests.map(({ id, name, method }) => summaryAsNavigationRequest({
        id,
        name,
        _ref_id: id,
        __workbenchSummary: true,
        __revision: outline.updatedOn,
        __hasResponses: false,
        responses: {},
        ...(method === "GraphQL" ? { url: "", query: "" } : { endpoint: "", method }),
      })),
    })
  return visit(outline.directory, outline.overview.data)
}
export const getUserPublishedDocs = (skip: number = 0, take: number = 100) =>
  TE.tryCatch(
    async () => {
      const result = await runGQLQuery({
        query: backendOperation("UserPublishedDocsListDocument"),
        variables: { skip, take },
      })
      if (E.isLeft(result)) {
        throw result.left
      }
      const data = result.right as UserPublishedDocsListQuery
      return data.userPublishedDocsList
    },
    (error) => error as GetUserPublishedDocsError
  )
// Helper to find published doc for a specific collection
export const findPublishedDocForCollection = (
  collectionID: string,
  isTeam: boolean,
  teamID?: string
): TE.TaskEither<
  | GetUserPublishedDocsError
  | GetTeamPublishedDocsError
  | "published_docs/not_found",
  PublishedDocListItem
> => {
  const query: TE.TaskEither<
    GetUserPublishedDocsError | GetTeamPublishedDocsError,
    PublishedDocListItem[]
  > = getUserPublishedDocs() as TE.TaskEither<
    GetUserPublishedDocsError | GetTeamPublishedDocsError,
    PublishedDocListItem[]
  >
  return TE.chain(
    (
      docs: PublishedDocListItem[]
    ): TE.TaskEither<
      | GetUserPublishedDocsError
      | GetTeamPublishedDocsError
      | "published_docs/not_found",
      PublishedDocListItem
    > => {
      const publishedDoc = docs.find(
        (doc) => doc.collection.id === collectionID
      )
      return publishedDoc
        ? TE.right(publishedDoc)
        : TE.left("published_docs/not_found" as const)
    }
  )(query)
}
type GetPublishedDocError =
  | "published_docs/not_found"
  | "published_docs/unauthorized"
  | "published_docs/load_failed"
// Get a single published doc by ID (GraphQL)
export const getPublishedDocByID = (id: string) =>
  TE.tryCatch(
    async () => {
      const result = await runGQLQuery({
        query: backendOperation("PublishedDocDocument"),
        variables: { id },
      })
      if (E.isLeft(result)) {
        throw result.left
      }
      const data = result.right as GqlPublishedDocQuery
      return data.publishedDoc
    },
    (error) => {
      console.error("Error fetching published doc:", error)
      return "published_docs/not_found" as GetPublishedDocError
    }
  )
/**
 *
 * @param slug - The slug of the published doc to fetch
 * @param version - The version of the published doc to fetch
 * @returns The published doc with the specified slug
 */
export const getPublishedDocBySlugREST = (
  slug: string,
  version?: string
): TE.TaskEither<GetPublishedDocError, PublishedDocs> =>
  readPublishedDocument(publishedDocumentURL(slug, version))

export function publishedDocumentURL(slug: string, version?: string) {
  const backend = (import.meta.env.VITE_BACKEND_API_URL || "").replace(/\/$/, "")
  const base = `${backend}/published-docs/${encodeURIComponent(slug)}`
  return version ? `${base}/${encodeURIComponent(version)}` : base
}

export function getPublishedDocOutline(slug: string, version: string, signal?: AbortSignal) {
  return readPublishedDocument<PublishedDocumentOutline>(
    `${publishedDocumentURL(slug, version)}/outline`, "outline", signal
  )
}

export function getPublishedDocSection(slug: string, version: string, section: string, signal?: AbortSignal) {
  return readPublishedDocument<PublishedDocumentSection>(
    `${publishedDocumentURL(slug, version)}/sections/${encodeURIComponent(section)}`, "section", signal
  )
}

const readPublishedDocument = <T>(
  url: string,
  slot?: "outline" | "section",
  signal?: AbortSignal,
): TE.TaskEither<GetPublishedDocError, T> =>
  TE.tryCatch(
    async () => {
      const startup = window.__WORKBENCH_PUBLISHED_DOCUMENT__
      const preloaded = slot && startup ? startup[slot] : undefined
      if (slot && startup) delete startup[slot]
      const response =
        preloaded?.url === new URL(url, window.location.href).href
          ? await preloaded.response
          : await (signal ? fetch(url, { signal }) : fetch(url))
      if (!response.ok) {
        throw Object.assign(
          new Error(`HTTP error! status: ${response.status}`),
          { status: response.status }
        )
      }
      return await response.json()
    },
    (error) => {
      if (!signal?.aborted) console.error("Error fetching published doc via REST:", error)
      const status =
        error && typeof error === "object" && "status" in error
          ? error.status
          : undefined
      return (
        status === 404 || status === 410
          ? "published_docs/not_found"
          : status === 401 || status === 403
            ? "published_docs/unauthorized"
            : "published_docs/load_failed"
      ) as GetPublishedDocError
    }
  )
