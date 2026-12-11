import { mockRuleAPI, type MockRuleLog } from "./rules"

const PAGE_SIZE = 25
const FIRST_PAGE_FRESH_MS = 5_000

export type MockLogPage = {
  entries: MockRuleLog[]
  hasNext: boolean
}

export async function fetchMockLogPage(
  serverID: string,
  page: number
): Promise<MockLogPage> {
  const rows = await mockRuleAPI<MockRuleLog[]>(
    `${serverID}/logs?skip=${page * PAGE_SIZE}`
  )
  return { entries: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE }
}

type FirstPage = {
  request: Promise<MockLogPage>
  data?: MockLogPage
  freshUntil: number
}

const firstPages = new Map<string, FirstPage>()

export function prepareMockLogFirstPage(
  serverID: string,
  refresh = false
): FirstPage {
  const now = Date.now()
  const previous = firstPages.get(serverID)
  if (!refresh && previous && previous.freshUntil > now) return previous
  for (const [id, entry] of firstPages) {
    if (id !== serverID && entry.freshUntil <= now) firstPages.delete(id)
  }

  const prepared: FirstPage = {
    request: fetchMockLogPage(serverID, 0),
    data: previous?.data,
    freshUntil: Infinity,
  }
  firstPages.set(serverID, prepared)
  void prepared.request.then(
    (data) => {
      prepared.data = data
      prepared.freshUntil = Date.now() + FIRST_PAGE_FRESH_MS
    },
    () => {
      prepared.freshUntil = 0
    }
  )
  return prepared
}

export function forgetMockLogFirstPage(serverID: string) {
  firstPages.delete(serverID)
}
