import { v4 as uuidV4 } from "uuid"
import { invoke } from "@tauri-apps/api/core"
import { notifyWorkbenchChange } from "~/services/workbench-realtime.service"
import { listen } from "@tauri-apps/api/event"
import { isEqual } from "lodash-es"
import { z } from "zod"
import {
  isMcpResource,
  mcpDesktopResources,
  mcpHasPermission,
  mcpRecord,
  mcpResourceGuide,
  mcpResourcePublic,
  mcpScopedGuide,
  parseMcpToken,
  publicationInput,
  publicationVariableInput,
  type McpTokenSummary,
  type McpResourceChange,
} from "@apirequest/data"

import {
  applyConfig,
  configurations,
  domains,
  localPublicationCatalog,
  localPublicationDetails,
  localPublicationVariables,
  nativeGuide,
  newConfigID,
  prepareChange,
  publishedDocumentation,
  readLocal,
  redact,
  refreshLocalPublicationSnapshot,
  saveLocalPublication,
  writeLocal,
} from "./native-workbench-config"

const loadResources = () => import("./native-mcp-resources")

const proposalKey = "workbench-native-proposals"
const approvalPolicyKey = "workbench-native-approval-required"
const approvalRequired = async () =>
  (await readLocal<boolean>(approvalPolicyKey)) !== false
const ttl = 24 * 60 * 60 * 1000
const maxProposals = 200
const guide = {
  ...nativeGuide,
  entities: [...domains.options, ...mcpDesktopResources],
  resources: mcpResourceGuide(mcpDesktopResources),
  resourceApproval: "All authorized writes follow the owner approval policy. Reads omit captured and recorded payloads.",
}
const changeSchema = z
  .object({
    entity: z.union([domains, z.custom<McpResourceChange["entity"]>(isMcpResource)]),
    operation: z.enum(["create", "update", "delete"]),
    id: z.string().min(1).max(256).optional(),
    data: z.record(z.unknown()).optional(),
    reason: z.string().trim().min(1).max(2000),
    idempotencyKey: z.string().regex(/^[\w.-]{8,128}$/),
  })
  .strict()

type Input = z.infer<typeof changeSchema>
type Config = { id: string } & Record<string, unknown>
type Proposal = {
  id: string
  status:
    | "pending"
    | "applying"
    | "applied"
    | "rejected"
    | "revoked"
    | "expired"
    | "conflict"
    | "failed"
  automatic?: boolean
  tokenId?: string
  tokenName?: string
  createdAt: number
  expiresAt: number
  change: Input & { id: string }
  before?: Config
  after?: Config
  result?: unknown
  error?: string
}

let operations = Promise.resolve()
function serialize<T>(operation: () => Promise<T>) {
  const current = operations.then(operation)
  operations = current.then(
    () => undefined,
    () => undefined
  )
  return current
}

const readAccess = () => invoke<{ enabled: boolean; tokens: McpTokenSummary[] }>("workbench_mcp_access")

async function proposals(tokens?: McpTokenSummary[]) {
  const active = new Set((tokens ?? (await readAccess()).tokens).map(({ id }) => id))
  const entries = (await readLocal<Proposal[]>(proposalKey)) ?? []
  return entries.map((entry) => {
    if (entry.status !== "pending") return entry
    if (!entry.tokenId || !active.has(entry.tokenId)) return { ...entry, status: "revoked" as const }
    return entry.expiresAt <= Date.now() ? { ...entry, status: "expired" as const } : entry
  })
}

function proposalView(proposal: Proposal, external: boolean) {
  const { idempotencyKey: _key, data, ...change } = proposal.change
  const fields = data ? Object.keys(data) : []
  const affectedCases =
    change.entity === "request_cases" && Array.isArray(data?.changes)
      ? new Set(data.changes.map((item) => mcpRecord(item).id))
      : undefined
  // 审批界面只展示本次提交的值。未改动的认证、正文等配置不进入预览。
  const select = (value?: Config) => {
    if (!value) return
    if (change.operation === "delete")
      return { id: value.id, name: value.name, title: value.title }
    if (affectedCases && Array.isArray(value.cases))
      return {
        cases: value.cases.filter((item) => affectedCases.has(mcpRecord(item).id)),
      }
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => fields.includes(key))
    )
  }
  const mask = (value: unknown) => redact(isMcpResource(change.entity) ? mcpResourcePublic(change.entity, value) : value)
  const { tokenId: _tokenId, ...summary } = proposal
  const view = {
    ...summary,
    change,
    changedFields: fields,
    before: mask(select(proposal.before)),
    after: external ? mask(select(proposal.after)) : select(proposal.after),
    result: redact(proposal.result),
  }
  return view
}

async function propose(args: unknown, token: McpTokenSummary) {
  const input = changeSchema.parse(args)
  if ((input.operation === "create") === Boolean(input.id))
    throw new Error("Supply id only for update or delete")
  if ((input.operation === "delete") === Boolean(input.data))
    throw new Error("Supply data only for create or update")
  const entries = await proposals()
  const existing = entries.find(
    (entry) => entry.tokenId === token.id && entry.change.idempotencyKey === input.idempotencyKey
  )
  if (existing) {
    const prior = {
      ...existing.change,
      id: input.operation === "create" ? undefined : existing.change.id,
    }
    if (
      !isEqual(
        JSON.parse(JSON.stringify(prior)),
        JSON.parse(JSON.stringify(input))
      )
    )
      throw new Error("Idempotency key already used for a different change")
    return proposalView(existing, true)
  }
  if (
    entries.filter((entry) => entry.status === "pending").length >= maxProposals
  ) {
    throw new Error("Review the pending proposals first")
  }
  const extended = isMcpResource(input.entity)
  if (extended && JSON.stringify(input.data)?.includes("[REDACTED]"))
    throw new Error("Submit only the values to change")
  const change = { ...input, id: input.id ?? (extended ? crypto.randomUUID() : newConfigID(domains.parse(input.entity))) }
  const value = input.id ? await readConfiguration(change) : undefined
  const before = value
    ? (JSON.parse(JSON.stringify(value)) as Config)
    : undefined
  const after = await prepareConfiguration(change, before)
  const automatic = !(await approvalRequired())
  const proposal: Proposal = {
    id: uuidV4(),
    status: "pending",
    tokenId: token.id,
    tokenName: token.name,
    automatic,
    createdAt: Date.now(),
    expiresAt: Date.now() + ttl,
    change,
    before,
    after,
  }
  const pending = entries.filter((entry) => entry.status === "pending")
  const settled = entries.filter((entry) => entry.status !== "pending")
  await writeLocal(
    proposalKey,
    [proposal, ...pending, ...settled].slice(0, maxProposals)
  )
  if (automatic) return decide(proposal.id, true, true)
  return proposalView(proposal, true)
}

function resourceChange(change: Input & { id: string }): McpResourceChange & { id: string } {
  const { entity, operation, id, data } = change
  if (!isMcpResource(entity)) throw new Error("Invalid resource")
  return { entity, operation, id, data }
}

async function readConfiguration(change: Input & { id: string }) {
  if (isMcpResource(change.entity)) {
    return change.operation === "create" ? undefined : (await loadResources()).getNativeMcpResource(change.entity, change.id)
  }
  return (await configurations(change.entity)).find((item) => item.id === change.id)?.data
}

async function prepareConfiguration(change: Input & { id: string }, before?: Config) {
  return isMcpResource(change.entity)
    ? (await loadResources()).prepareNativeMcpResource(resourceChange(change), before)
    : prepareChange({ ...change, entity: change.entity }, before)
}

async function decide(id: string, approve: boolean, external = false) {
  const entries = await proposals()
  const proposal = entries.find((entry) => entry.id === id)
  if (!proposal) throw new Error("Proposal does not exist")
  if (proposal.status !== "pending") return proposalView(proposal, external)
  if (!approve) proposal.status = "rejected"
  else {
    const { change } = proposal
    const current = await readConfiguration(change)
    if (
      !isEqual(
        current ? JSON.parse(JSON.stringify(current)) : undefined,
        proposal.before
      )
    ) {
      proposal.status = "conflict"
      proposal.error = "Configuration changed after preview"
    } else {
      // 先记录执行中的状态。进程中断后，同一个幂等键不会自动再次写入。
      proposal.status = "applying"
      await writeLocal(proposalKey, entries)
      try {
        const after = await prepareConfiguration(change, current)
        if (isMcpResource(change.entity)) proposal.result = await (await loadResources()).applyNativeMcpResource(resourceChange(change), current, after)
        else {
          await applyConfig({ ...change, entity: change.entity }, current, after)
          proposal.result = { id: change.id }
        }
        proposal.status = "applied"
      } catch (error) {
        proposal.status = "failed"
        proposal.error = error instanceof Error ? error.message : String(error)
      }
    }
  }
  await writeLocal(proposalKey, entries)
  return proposalView(proposal, external)
}

async function tool(name: string, args: Record<string, unknown>, tokenId?: string) {
  if (name === "read_local_document")
    return publishedDocumentation(String(args.id))
  const { tokens } = await readAccess()
  const token = tokens.find(({ id }) => id === tokenId)
  if (!token) throw new Error("MCP access is disabled or token is invalid")
  if (name === "workbench_help")
    return { ...mcpScopedGuide(guide, token.permissions), approvalRequired: await approvalRequired() }
  if (name === "workbench_change_status") {
    const proposal = (await proposals(tokens)).find(
      ({ id, tokenId }) => id === args.proposalID && tokenId === token.id
    )
    if (!proposal) throw new Error("Proposal does not exist")
    return proposalView(proposal, true)
  }
  if (name === "workbench_propose_change") {
    if (!mcpHasPermission(token.permissions, args.entity, "write"))
      throw new Error("Token does not have write access to this resource")
    return propose(args, token)
  }
  if (!mcpHasPermission(token.permissions, args.entity, "read"))
    throw new Error("Token does not have read access to this resource")
  const scope = z.string().min(1).max(256).optional().parse(args.scope)
  if (isMcpResource(args.entity)) {
    const kind = args.entity
    if (name === "workbench_get") {
      const id = z.string().min(1).max(256).parse(args.id)
      const value = await (await loadResources()).getNativeMcpResource(kind, id, scope)
      return { id, data: redact(mcpResourcePublic(kind, value)) }
    }
    const offset = z.number().int().min(0).max(100000).default(0).parse(args.offset)
    const limit = z.number().int().min(1).max(100).default(50).parse(args.limit)
    const page = await (await loadResources()).listNativeMcpResources(kind, limit, offset, scope)
    return { ...page, items: page.items.map((value) => ({ id: value.id, data: redact(mcpResourcePublic(kind, value)) })) }
  }
  const entity = domains.parse(args.entity)
  const entries = await configurations(entity)
  if (name === "workbench_get") {
    const item = entries.find(({ id }) => id === args.id)
    if (!item) throw new Error("Configuration does not exist")
    return { id: item.id, data: redact(item.data) }
  }
  const offset = z.number().int().nonnegative().default(0).parse(args.offset)
  const limit = z.number().int().min(1).max(100).default(50).parse(args.limit)
  return {
    items: entries
      .slice(offset, offset + limit)
      .map((item) => ({ id: item.id, data: redact(item.data) })),
    nextOffset: offset + limit < entries.length ? offset + limit : null,
  }
}

export async function startNativeMcp() {
  // HTTP 侧只能发起这五个工具，审批仅由下面的桌面页面调用。
  await listen<{ id: string; name: string; args: Record<string, unknown>; tokenId?: string }>(
    "workbench-mcp-call",
    ({ payload }) => {
      void serialize(async () => {
        try {
          const value = await tool(payload.name, payload.args, payload.tokenId)
          if (payload.name === "workbench_propose_change") {
            notifyWorkbenchChange("ai")
            notifyWorkbenchChange("plans")
          }
          await invoke("workbench_mcp_reply", { id: payload.id, value })
        } catch (error) {
          await invoke("workbench_mcp_reply", {
            id: payload.id,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }).catch(console.error)
    }
  )
}

async function nativeMcpOperation<T>(path: string, body: unknown): Promise<T> {
  return serialize(async () => {
    if (path === "state") {
      const [access, required] = await Promise.all([readAccess(), approvalRequired()])
      const pending = (await proposals(access.tokens)).filter((entry) => entry.status === "pending")
      return {
        ...access,
        approvalRequired: required,
        pendingCount: pending.length,
        nextPendingExpiry: pending.length
          ? Math.min(...pending.map((entry) => entry.expiresAt))
          : null,
        guide,
      } as T
    }
    if (path.startsWith("proposals?")) {
      const query = new URLSearchParams(path.slice("proposals?".length))
      const pending = query.get("view") === "pending"
      const proposalsInOrder = await proposals()
      const cursor = query.get("cursor")
      const after = cursor
        ? proposalsInOrder.findIndex((entry) => entry.id === cursor)
        : -1
      if (cursor && after === -1) return { items: [], nextCursor: null } as T
      const entries = proposalsInOrder
        .slice(after + 1)
        .filter((entry) => (entry.status === "pending") === pending)
      const page = entries.slice(0, 20)
      return {
        items: page.map(
          ({ id, status, createdAt, expiresAt, automatic, change, tokenName }) => ({
            id,
            status,
            createdAt,
            expiresAt,
            automatic,
            tokenName,
            change: {
              entity: change.entity,
              operation: change.operation,
              reason: change.reason,
            },
          })
        ),
        nextCursor: entries.length > 20 ? page.at(-1)!.id : null,
      } as T
    }
    if (path === "tokens")
      return invoke<T>("workbench_mcp_access", { create: parseMcpToken(body, guide.entities) })
    const tokenAction = /^tokens\/([^/]+)\/(copy|delete)$/.exec(path)
    if (tokenAction)
      return invoke<T>("workbench_mcp_access", { [tokenAction[2]]: decodeURIComponent(tokenAction[1]) })
    if (path === "approval-policy") {
      const { required } = z.object({ required: z.boolean() }).parse(body)
      await writeLocal(approvalPolicyKey, required)
      return { approvalRequired: required } as T
    }
    const [section, id, action] = path.split("/")
    if (section === "proposals" && action === "decision") {
      return (await decide(
        decodeURIComponent(id),
        z.object({ approve: z.boolean() }).parse(body).approve
      )) as T
    }
    if (section === "proposals" && id && !action) {
      const entry = (await proposals()).find(
        (proposal) => proposal.id === decodeURIComponent(id)
      )
      if (!entry) throw new Error("Proposal does not exist")
      return proposalView(entry, false) as T
    }
    if (section === "publications") {
      if (id === "scope" && !action && body === undefined) return localPublicationCatalog() as T
      if (id === "variables" && !action) {
        const { requestIDs, environmentID } = publicationVariableInput.parse(body)
        return localPublicationVariables(requestIDs, environmentID) as T
      }
      const entries = await configurations("documentation")
      const existing = entries.find((entry) => entry.id === id)
      const url = (documentID: string) => invoke<string>("workbench_documentation_url", { id: documentID })
      if (body === undefined) {
        if (!id) return await Promise.all(entries.reverse().map(async ({ id, data }) => {
          const { requests: _requests, variableSettings: _variables, ...publication } = localPublicationDetails(data, await url(id))
          return publication
        })) as T
        if (!existing) throw new Error("Publication not found")
        return localPublicationDetails(existing.data, await url(id), true) as T
      }
      if (id && action === "unpublish") {
        if (!existing) throw new Error("Publication not found")
        await applyConfig({ entity: "documentation", operation: "delete", id }, existing.data, undefined)
        return true as T
      }
      if (id && action === "refresh") {
        if (!existing) throw new Error("Publication not found")
        return (await refreshLocalPublicationSnapshot(existing.data)) as T
      }
      const publicationID = id || newConfigID("documentation")
      const link = await url(publicationID)
      const saved = await saveLocalPublication(publicationID, publicationInput.parse(body), !!id)
      return localPublicationDetails(saved, link) as T
    }
    if (section === "documentation") {
      const collectionID = decodeURIComponent(id)
      const existing = (await configurations("documentation")).find(
        ({ data }) => data.collectionID === collectionID && !data.publication
      )
      if (action === "link") {
        if (!existing) return null as T
        return invoke<T>("workbench_documentation_url", { id: existing.id })
      }
      if (action === "unpublish" && existing) {
        await applyConfig(
          { entity: "documentation", operation: "delete", id: existing.id },
          existing.data,
          undefined
        )
        return null as T
      }
      if (action === "publish") {
        const data = z
          .object({ title: z.string().trim().min(1).max(300) })
          .parse(body)
        const change = {
          entity: "documentation" as const,
          operation: existing ? ("update" as const) : ("create" as const),
          id: existing?.id ?? newConfigID("documentation"),
          data: { ...data, collectionID },
        }
        const after = await prepareChange(change, existing?.data)
        await applyConfig(change, existing?.data, after)
        return invoke<T>("workbench_documentation_url", { id: change.id })
      }
    }
    if (section === "configs") {
      const entries = await configurations(domains.parse(id))
      if (!action && body !== undefined) {
        if (id !== "automation") throw new Error("Unsupported local operation")
        const data = z
          .object({
            collectionID: z.string().min(1),
            requestID: z.string().min(1).nullable().optional(),
            environmentID: z.string().min(1).optional(),
            config: z.record(z.unknown()),
          })
          .strict()
          .parse(body)
        const targets = await configurations(
          data.requestID ? "request" : "collection"
        )
        const target = targets.find(
          ({ id }) => id === (data.requestID ?? data.collectionID)
        )
        if (!target) throw new Error("Run target does not exist")
        const change = {
          entity: "automation" as const,
          operation: "create" as const,
          id: newConfigID("automation"),
          data: {
            ...data,
            requestID: data.requestID ?? undefined,
            name: target.data.name,
          },
        }
        const after = await prepareChange(change)
        await applyConfig(change, undefined, after)
        return after as T
      }
      if (!action) return { items: entries.map(({ data }) => data) } as T
      const item = entries.find(
        ({ id: itemId }) => itemId === decodeURIComponent(action)
      )
      if (!item) throw new Error("Configuration does not exist")
      if (body !== undefined) {
        if (id !== "automation") throw new Error("Unsupported local operation")
        const data = z
          .object({
            environmentID: z.string().min(1).optional(),
            collectionID: z.string().min(1).optional(),
            requestID: z.string().min(1).nullable().optional(),
            config: z.record(z.unknown()),
          })
          .strict()
          .parse(body)
        const change = {
          entity: "automation" as const,
          operation: "update" as const,
          id: item.id,
          data: Object.hasOwn(data, "requestID")
            ? { ...data, requestID: data.requestID ?? undefined }
            : data,
        }
        const after = await prepareChange(change, item.data)
        await applyConfig(change, item.data, after)
        return after as T
      }
      if (id === "request")
        return { request: item.data, collectionID: item.data.collectionID } as T
      return item.data as T
    }
    throw new Error("Unsupported local operation")
  })
}

export async function nativeMcpAPI<T>(path: string, body: unknown): Promise<T> {
  const result = await nativeMcpOperation<T>(path, body)
  if (body !== undefined) {
    notifyWorkbenchChange("ai")
    notifyWorkbenchChange("plans")
  }
  return result
}
