import {
  HoppCollection,
  HoppGQLRequest,
  HoppRESTRequest,
  isGQLRequest,
  makeCollection,
  parseRESTRequest,
  parseRawKeyValueEntries,
  rawKeyValueEntriesToString,
} from "@apirequest/data"
import { OpenAPIV3_1 } from "openapi-types"
import { assertCollectionLoaded } from "~/helpers/collection-summary"

/**
 * OpenAPI 3.1 PathItem permits only this fixed set of HTTP method keys.
 * Anything else makes the document invalid and must be skipped.
 */
const OPENAPI_METHODS = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
])

/**
 * OpenAPI 3.1 §4.8.14: Content-Type, Accept, and Authorization
 * are expressed via requestBody/responses/security, not header parameters.
 */
const SKIP_HEADER_NAMES = new Set(["content-type", "accept", "authorization"])

/**
 * Convert APIRequest template variables `<<var>>` to OpenAPI path parameters `{var}`
 */
function convertTemplateVars(path: string): string {
  return path.replace(/<<([a-zA-Z0-9_.-]+)>>/g, "{$1}")
}

/**
 * Extract base URL, path, and any URL-embedded query params from an endpoint.
 * Template vars are converted to `{var}` before parsing so the WHATWG parser
 * only encodes ASCII braces; we decode just those pairs back, preserving any
 * other percent-encoding the user placed intentionally (e.g. `%2F`).
 */
function parseEndpoint(endpoint: string): {
  server: string
  path: string
  queryParams: Array<{ key: string; value: string }>
} {
  let converted = convertTemplateVars(endpoint)

  // Protocol-relative URL (`//host/path`) — `new URL` would reject it.
  // Default to https so it still emits a valid server + path pair.
  if (converted.startsWith("//") && !converted.startsWith("///")) {
    converted = `https:${converted}`
  }

  try {
    const url = new URL(converted)
    const server = `${url.protocol}//${url.host}`
    // `new URL` already strips the fragment from `pathname`, so no extra work
    // is needed for absolute URLs.
    const path = url.pathname.replace(/%7B/gi, "{").replace(/%7D/gi, "}") || "/"
    const queryParams: Array<{ key: string; value: string }> = []
    for (const [key, value] of url.searchParams) {
      queryParams.push({ key, value })
    }
    return { server, path, queryParams }
  } catch {
    // Not a valid absolute URL — strip any fragment and query string so they
    // don't end up inside the OpenAPI path key.
    let raw = converted
    const fragIdx = raw.indexOf("#")
    if (fragIdx >= 0) raw = raw.slice(0, fragIdx)

    const queryParams: Array<{ key: string; value: string }> = []
    const queryIdx = raw.indexOf("?")
    if (queryIdx >= 0) {
      const queryStr = raw.slice(queryIdx + 1)
      raw = raw.slice(0, queryIdx)
      try {
        for (const [key, value] of new URLSearchParams(queryStr)) {
          queryParams.push({ key, value })
        }
      } catch {
        // ignore malformed query string
      }
    }

    // A APIRequest endpoint that starts with a template variable like
    // `<<baseUrl>>/pets` is the convention for "use the env-provided host."
    // After convertTemplateVars that leading variable is `{baseUrl}`. Split
    // it off as the server (in original `<<var>>` syntax for round-trip
    // through the importer) so it doesn't end up inside the OpenAPI path key,
    // which would cause `<<baseUrl>>/<<baseUrl>>/pets` doubling on reimport.
    const leadingVarMatch = /^\{([a-zA-Z0-9_.-]+)\}(.*)$/.exec(raw)
    if (leadingVarMatch) {
      const varName = leadingVarMatch[1]
      const rest = leadingVarMatch[2] || ""
      const pathPart = rest.startsWith("/") ? rest : rest ? `/${rest}` : "/"
      return { server: `<<${varName}>>`, path: pathPart, queryParams }
    }

    const pathRaw = raw.startsWith("/") ? raw : `/${raw}`
    return { server: "", path: pathRaw, queryParams }
  }
}

/**
 * Create a safe operationId from a request name
 */
function sanitizeOperationId(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9_\s-]/g, "")
    .replace(/\s+/g, "_")
    .replace(/-+/g, "_")
}

/**
 * Convert request body to OpenAPI requestBody
 */
function convertBody(
  body: HoppRESTRequest["body"]
): OpenAPIV3_1.RequestBodyObject | undefined {
  if (!body || body.contentType === null) return undefined

  if (body.contentType === "multipart/form-data") {
    const properties: Record<string, OpenAPIV3_1.SchemaObject> = {}
    const bodyEntries = Array.isArray(body.body) ? body.body : []

    for (const entry of bodyEntries) {
      if (!entry.active || !entry.key) continue
      properties[entry.key] = entry.isFile
        ? { type: "string", format: "binary" }
        : { type: "string", example: entry.value }
    }

    // Skip emission when there are no active entries — an empty `properties`
    // object produces an OpenAPI media object that some validators reject and
    // misleads importers into creating an empty multipart body.
    if (Object.keys(properties).length === 0) return undefined

    return {
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            properties,
          },
        },
      },
    }
  }

  if (body.contentType === "application/x-www-form-urlencoded") {
    // APIRequest persists urlencoded bodies in RawKeyValue format (`key:
    // value` per line, possibly JSON-quoted), not in querystring form, so
    // parse with the same helper the runtime uses in getFinalBodyFromRequest.
    const bodyStr = typeof body.body === "string" ? body.body : ""
    const properties: Record<string, OpenAPIV3_1.SchemaObject> = {}

    for (const entry of parseRawKeyValueEntries(bodyStr)) {
      if (!entry.active || !entry.key) continue
      properties[entry.key] = { type: "string", example: entry.value }
    }

    if (Object.keys(properties).length === 0) return undefined

    return {
      content: {
        "application/x-www-form-urlencoded": {
          schema: {
            type: "object",
            properties,
          },
        },
      },
    }
  }

  if (body.contentType === "application/octet-stream") {
    const mediaTypeObj: OpenAPIV3_1.MediaTypeObject = {
      schema: {
        type: "string",
        format: "binary",
      },
    }
    // Hopp's schema permits octet-stream body to be `File | null`, but users
    // occasionally save a string snapshot. Surface it as an example rather
    // than silently discarding the data.
    const snapshot: unknown = body.body
    if (typeof snapshot === "string" && snapshot.length > 0) {
      mediaTypeObj.example = snapshot
    }
    return {
      content: {
        "application/octet-stream": mediaTypeObj,
      },
    }
  }

  // Text-based content types (JSON, XML, HTML, plain text, etc.)
  const bodyStr = typeof body.body === "string" ? body.body : ""

  const mediaTypeObj: OpenAPIV3_1.MediaTypeObject = {}
  if (bodyStr) {
    if (body.contentType.includes("json")) {
      try {
        mediaTypeObj.example = JSON.parse(bodyStr)
      } catch {
        mediaTypeObj.example = bodyStr
      }
    } else {
      mediaTypeObj.example = bodyStr
    }
  }

  return {
    content: {
      [body.contentType]: mediaTypeObj,
    },
  }
}

function convertResponses(
  responses: HoppRESTRequest["responses"]
): OpenAPIV3_1.ResponsesObject {
  if (!responses || Object.keys(responses).length === 0) {
    return { "200": { description: "Successful response" } }
  }

  const result: OpenAPIV3_1.ResponsesObject = {}

  for (const [, response] of Object.entries(responses)) {
    // OpenAPI's `responses` map is keyed by HTTP status code; a saved
    // response without a code can't be addressed and is ambiguous, skip it.
    if (response.code === null || response.code === undefined) continue
    const statusCode = response.code.toString()

    const responseObj: OpenAPIV3_1.ResponseObject = {
      description: response.name?.trim() || `${statusCode} response`,
    }

    if (response.headers && response.headers.length > 0) {
      responseObj.headers = {}
      for (const header of response.headers) {
        if (!header.key) continue
        // OpenAPI 3.1 §4.8.17: Content-Type is expressed via the content map key
        if (header.key.toLowerCase() === "content-type") continue
        responseObj.headers[header.key] = {
          schema: { type: "string" },
          example: header.value,
        }
      }
      if (Object.keys(responseObj.headers).length === 0) {
        delete responseObj.headers
      }
    }

    if (response.body) {
      // Try to detect content type from response headers
      const contentTypeHeader = response.headers?.find(
        (h) => h.key.toLowerCase() === "content-type"
      )
      const contentType =
        contentTypeHeader?.value?.split(";")[0].trim() || "application/json"

      const mediaType: OpenAPIV3_1.MediaTypeObject = {}
      if (contentType.includes("json")) {
        try {
          mediaType.example = JSON.parse(response.body)
        } catch {
          mediaType.example = response.body
        }
      } else {
        mediaType.example = response.body
      }

      responseObj.content = { [contentType]: mediaType }
    }

    result[statusCode] = responseObj
  }

  // OpenAPI 3.1 §4.8.10.1 requires at least one entry — if every saved
  // response was skipped (all had null codes), fall back to the default.
  if (Object.keys(result).length === 0) {
    return { "200": { description: "Successful response" } }
  }
  return result
}

function sanitizeDroppedRequestBody(
  body: HoppRESTRequest["body"]
): HoppRESTRequest["body"] {
  if (!body || body.contentType === null) return body

  if (body.contentType === "multipart/form-data") {
    return {
      ...body,
      body: Array.isArray(body.body)
        ? body.body
            .filter((entry) => entry.active && entry.key)
            .map((entry) => (entry.isFile ? { ...entry, value: [] } : entry))
        : [],
    }
  }

  if (body.contentType === "application/x-www-form-urlencoded") {
    const bodyStr = typeof body.body === "string" ? body.body : ""
    return {
      ...body,
      body: rawKeyValueEntriesToString(
        parseRawKeyValueEntries(bodyStr).filter(
          (entry) => entry.active && entry.key
        )
      ),
    }
  }

  return body
}

// Keep dropped-request payloads aligned with export's no-credentials/no-scripts lossiness.
function sanitizeRequestForDroppedExtension(
  request: HoppRESTRequest
): HoppRESTRequest {
  return {
    ...request,
    body: sanitizeDroppedRequestBody(request.body),
    preRequestScript: "",
    testScript: "",
    params: request.params.filter((p) => p.active),
    // Cookie often carries pasted auth but is not in SKIP_HEADER_NAMES.
    headers: request.headers.filter((h) => {
      const key = h.key.trim().toLowerCase()
      return h.active && !SKIP_HEADER_NAMES.has(key) && key !== "cookie"
    }),
    requestVariables: request.requestVariables.filter((v) => v.active),
    // Saved responses can embed original requests and raw secret payloads.
    responses: {},
  }
}

/**
 * Convert a HoppCollection to an OpenAPI 3.1.0 document.
 */
export function hoppCollectionToOpenAPI(collection: HoppCollection): {
  doc: OpenAPIV3_1.Document
} {
  assertCollectionLoaded(collection)
  const paths: OpenAPIV3_1.PathsObject = {}
  const tags: OpenAPIV3_1.TagObject[] = []
  const usedTagNames = new Set<string>()
  const servers = new Set<string>()
  const usedOperationIds = new Set<string>()
  // OpenAPI keeps one operation per (path, method); stash later collisions for re-import.
  const droppedRequests: Array<{
    tagPath: string | null
    request: HoppRESTRequest
  }> = []

  /**
   * Resolve a `<<varName>>` server placeholder to the variable's actual value
   * if one is in scope. Defensive: skips variables flagged `secret` so we
   * don't leak credentials into an exported spec.
   */
  const resolveServerPlaceholder = (
    server: string,
    variableValues: Map<string, string>
  ): string => {
    const match = /^<<([a-zA-Z0-9_.-]+)>>$/.exec(server)
    if (!match) return server
    const value = variableValues.get(match[1])
    return value && value.length > 0 ? value : server
  }

  /**
   * Build the effective variable map for the current scope by walking ancestor
   * variable arrays from root → leaf, with deeper levels overriding shallower.
   * Secret variables are excluded so resolveServerPlaceholder never substitutes
   * them into the doc.
   */
  const buildVariableValues = (
    variableLayers: ReadonlyArray<HoppCollection["variables"]>
  ): Map<string, string> => {
    const result = new Map<string, string>()
    for (const layer of variableLayers) {
      for (const v of layer) {
        if ((v as { secret?: boolean }).secret) continue
        const value =
          (v as { currentValue?: string }).currentValue ||
          (v as { initialValue?: string }).initialValue ||
          ""
        if (value) result.set(v.key, value)
      }
    }
    return result
  }

  /** Collect the keys of every secret variable in scope (any layer). */
  const collectSecretKeys = (
    variableLayers: ReadonlyArray<HoppCollection["variables"]>
  ): Set<string> => {
    const result = new Set<string>()
    for (const layer of variableLayers) {
      for (const v of layer) {
        if ((v as { secret?: boolean }).secret) result.add(v.key)
      }
    }
    return result
  }

  /**
   * Substitute `<<var>>` tokens in a value with their resolved (non-secret)
   * values. Returns `undefined` if any secret variable appears in the string —
   * the param's `example` field should be omitted entirely rather than leak
   * a credential placeholder into the exported spec.
   */
  const resolveExampleValue = (
    value: string | undefined,
    variableValues: Map<string, string>,
    secretKeys: Set<string>
  ): string | undefined => {
    if (!value) return undefined
    let containsSecret = false
    const out = value.replace(/<<([a-zA-Z0-9_.-]+)>>/g, (_match, name) => {
      if (secretKeys.has(name)) {
        containsSecret = true
        return ""
      }
      return variableValues.get(name) ?? `<<${name}>>`
    })
    if (containsSecret) return undefined
    return out
  }

  function processRequests(
    requests: HoppRESTRequest[],
    tagPath: string | null,
    inheritedHeaders: HoppCollection["headers"][],
    inheritedVariables: ReadonlyArray<HoppCollection["variables"]>
  ) {
    const variableValues = buildVariableValues(inheritedVariables)
    const secretKeys = collectSecretKeys(inheritedVariables)
    for (const request of requests) {
      // GQL requests have no OpenAPI representation — skip instead of
      // failing the whole export on a missing endpoint/method
      if (isGQLRequest(request as HoppRESTRequest | HoppGQLRequest)) continue
      const {
        server,
        path: rawPath,
        queryParams: urlQueryParams,
      } = parseEndpoint(request.endpoint)
      const method = request.method.toLowerCase()

      // Substitute non-secret runtime variables that landed inside the path
      // (e.g. `<<env>>/api/<<region>>/users` -> `/prod/api/us-east-1/users`).
      // True path templates — vars listed in `requestVariables` — are kept
      // as `{name}` so they round-trip and remain consumer-supplied. Secret
      // vars are also kept as templates rather than substituted to avoid
      // leaking credentials into the spec.
      const requestVarKeys = new Set(
        request.requestVariables
          .filter((v) => v.active && v.key)
          .map((v) => v.key)
      )
      const path = rawPath.replace(
        /\{([a-zA-Z0-9_.-]+)\}/g,
        (token, name: string) => {
          if (requestVarKeys.has(name)) return token
          if (secretKeys.has(name)) return token
          const resolved = variableValues.get(name)
          return resolved !== undefined ? resolved : token
        }
      )

      // Skip methods OpenAPI 3.1 doesn't recognize as PathItem keys —
      // emitting them would produce an invalid document.
      if (!OPENAPI_METHODS.has(method)) continue

      const pathItem = (paths[path] = (paths[path] ??
        {}) as OpenAPIV3_1.PathItemObject) as Record<
        string,
        OpenAPIV3_1.OperationObject
      >
      if (pathItem[method]) {
        droppedRequests.push({
          tagPath,
          request: sanitizeRequestForDroppedExtension(
            parseRESTRequest(request)
          ),
        })
        continue
      }

      if (server) servers.add(resolveServerPlaceholder(server, variableValues))

      const parameters: OpenAPIV3_1.ParameterObject[] = []
      // OpenAPI requires unique (name, in) per operation — dedupe as we go,
      // first-write wins (mirrors the existing "child-overrides-parent" rule
      // for inherited headers).
      const seenParamKeys = new Set<string>()
      const pushParam = (param: OpenAPIV3_1.ParameterObject) => {
        const key = `${param.in}::${param.name.toLowerCase()}`
        if (seenParamKeys.has(key)) return
        seenParamKeys.add(key)
        parameters.push(param)
      }

      // Explicit request-level query params first (so they take precedence
      // over duplicates encoded in the URL itself).
      for (const param of request.params) {
        if (!param.active || !param.key) continue
        pushParam({
          name: param.key,
          in: "query",
          schema: { type: "string" },
          example: resolveExampleValue(param.value, variableValues, secretKeys),
          description: param.description || undefined,
        })
      }

      // Query params embedded in the endpoint URL itself.
      for (const { key, value } of urlQueryParams) {
        if (!key) continue
        pushParam({
          name: key,
          in: "query",
          schema: { type: "string" },
          example: resolveExampleValue(value, variableValues, secretKeys),
        })
      }

      // Request-level headers
      for (const header of request.headers) {
        if (!header.active || !header.key) continue
        if (SKIP_HEADER_NAMES.has(header.key.trim().toLowerCase())) continue
        pushParam({
          name: header.key,
          in: "header",
          schema: { type: "string" },
          example: resolveExampleValue(
            header.value,
            variableValues,
            secretKeys
          ),
          description: header.description || undefined,
        })
      }

      // Inherited headers (nearest ancestor first; first-write-wins via dedup)
      for (const headers of inheritedHeaders) {
        for (const header of headers) {
          if (!header.active || !header.key) continue
          if (SKIP_HEADER_NAMES.has(header.key.trim().toLowerCase())) continue
          pushParam({
            name: header.key,
            in: "header",
            schema: { type: "string" },
            example: resolveExampleValue(
              header.value,
              variableValues,
              secretKeys
            ),
            description: header.description || undefined,
          })
        }
      }

      // Path variables from requestVariables
      const definedPathParams = new Set<string>()
      for (const variable of request.requestVariables) {
        if (!variable.active || !variable.key) continue
        definedPathParams.add(variable.key)
        pushParam({
          name: variable.key,
          in: "path",
          required: true,
          schema: { type: "string" },
          example: resolveExampleValue(
            variable.value,
            variableValues,
            secretKeys
          ),
        })
      }

      // Auto-generate path params for any {var} in the path not already defined
      const pathParamMatches = path.matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)
      for (const match of pathParamMatches) {
        const paramName = match[1]
        if (definedPathParams.has(paramName)) continue
        definedPathParams.add(paramName)
        pushParam({
          name: paramName,
          in: "path",
          required: true,
          schema: { type: "string" },
        })
      }

      const operation: OpenAPIV3_1.OperationObject = {
        summary: request.name,
        responses: convertResponses(request.responses),
      }

      if (request.description) {
        operation.description = request.description
      }

      let operationId =
        sanitizeOperationId(request.name) ||
        `${method}_${path.replace(/[^a-zA-Z0-9]/g, "_").replace(/^_+|_+$/g, "")}`
      if (usedOperationIds.has(operationId)) {
        let counter = 2
        while (usedOperationIds.has(`${operationId}_${counter}`)) {
          counter++
        }
        operationId = `${operationId}_${counter}`
      }
      usedOperationIds.add(operationId)
      operation.operationId = operationId

      if (tagPath) {
        operation.tags = [tagPath]
      }

      if (parameters.length > 0) {
        operation.parameters = parameters
      }

      const requestBody = convertBody(request.body)
      if (requestBody) {
        operation.requestBody = requestBody
      }

      pathItem[method] = operation
    }
  }

  function processFolders(
    folders: HoppCollection[],
    parentPath: string | null,
    inheritedHeaders: HoppCollection["headers"][],
    inheritedVariables: ReadonlyArray<HoppCollection["variables"]>
  ) {
    for (const folder of folders) {
      const tagPath = parentPath ? `${parentPath}/${folder.name}` : folder.name
      const folderHeaders = [folder.headers, ...inheritedHeaders]
      const folderVariables = [...inheritedVariables, folder.variables]

      if (!usedTagNames.has(tagPath)) {
        usedTagNames.add(tagPath)
        const tag: OpenAPIV3_1.TagObject = { name: tagPath }
        if (folder.description) tag.description = folder.description
        tags.push(tag)
      }

      processRequests(
        folder.requests as HoppRESTRequest[],
        tagPath,
        folderHeaders,
        folderVariables
      )
      processFolders(folder.folders, tagPath, folderHeaders, folderVariables)
    }
  }

  const rootHeaders = [collection.headers]
  const rootVariables: ReadonlyArray<HoppCollection["variables"]> = [
    collection.variables,
  ]
  processRequests(
    collection.requests as HoppRESTRequest[],
    null,
    rootHeaders,
    rootVariables
  )
  processFolders(collection.folders, null, rootHeaders, rootVariables)

  const doc: OpenAPIV3_1.Document = {
    openapi: "3.1.0",
    info: {
      title: collection.name,
      description: collection.description ?? undefined,
      version: "1.0.0",
    },
    paths,
  }

  if (servers.size > 0) {
    doc.servers = Array.from(servers).map((url) => ({ url }))
  }

  if (tags.length > 0) {
    doc.tags = tags
    // Mark the document so the importer knows tag names use slash-as-folder
    // separator. Round-trip stays exact even when there's only a single
    // nested folder (which the heuristic alone couldn't detect).
    ;(doc as Record<string, unknown>)["x-apirequest-folder-tags"] = "slash"
  }

  if (droppedRequests.length > 0) {
    // APIRequest-only x-* payload; OpenAPI consumers should ignore it.
    ;(doc as Record<string, unknown>)["x-apirequest-dropped-requests"] =
      droppedRequests
  }

  return { doc }
}

/**
 * Wrap multiple top-level collections into a single OpenAPI 3.1 document.
 * Each becomes a top-level folder of a synthetic root, so the tag tree mirrors
 * the workspace and remains round-trippable. (method, path) collisions across
 * collections are dropped — already warned upfront by the chooser modal.
 */
export function hoppCollectionsToOpenAPI(
  workspaceName: string,
  collections: HoppCollection[]
): { doc: OpenAPIV3_1.Document } {
  const root = makeCollection({
    name: workspaceName,
    folders: collections,
    requests: [],
    auth: { authType: "inherit", authActive: true },
    headers: [],
    variables: [],
    description: null,
    preRequestScript: "",
    testScript: "",
  })
  const { doc } = hoppCollectionToOpenAPI(root)
  // Mark the synthetic wrapper so import can restore root collections.
  ;(doc as Record<string, unknown>)["x-apirequest-workspace-root"] = true
  return { doc }
}
