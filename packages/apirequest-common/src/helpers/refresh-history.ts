// Keep web GraphQL modules out of the standalone desktop bundle.
export const refreshWebHistory = import.meta.env.VITE_WORKBENCH_NATIVE
  ? undefined
  : async (loadEntries = true) => {
      const { refreshHistory } = await import("~/lib/sync/history")
      await refreshHistory(loadEntries)
    }

export const ensureWebHistoryEntries = import.meta.env.VITE_WORKBENCH_NATIVE
  ? undefined
  : async () => {
      const { ensureHistoryEntries } = await import("~/lib/sync/history")
      await ensureHistoryEntries()
    }
