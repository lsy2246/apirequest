import type { EnvironmentVariable } from "@apirequest/data"

/**
 * Pure helpers for deciding what a post-request/test-script environment
 * writeback may send to the backend.
 *
 * The rule: a test script may only ever change a variable's per-user
 * `currentValue` (client-local); the shared `initialValue` that syncs to the
 * backend is never authored by a script — it is preserved for a pre-existing
 * NON-secret variable and cleared for one the script created (so a script's
 * runtime value, or a resolved secret, can't become a team-wide default). The
 * `initialValue` field is the environment editor's to change.
 */

/**
 * Keys that existed as NON-secret variables before this run. Secret keys are
 * excluded on purpose: a secret's `initialValue` must never surface as a
 * plaintext default, and a variable a script demotes from secret to non-secret
 * (unset + recreate) must be treated as freshly created.
 */
export const nonSecretKeysOf = (
  vars: readonly { key: string; secret?: boolean }[]
): Set<string> => new Set(vars.filter((v) => !v.secret).map((v) => v.key))

/**
 * The `initialValue` a NON-secret variable should carry on the env-sync wire
 * after a script run. Membership-only (never a keyed value lookup), so
 * duplicate keys each keep their OWN `initialValue` rather than collapsing to a
 * single value.
 *
 * - key existed pre-run as non-secret → keep the variable's own `initialValue`
 *   (a script only touched `currentValue`; the shared default is unchanged).
 * - key is new this run (created), or was secret and got demoted → `""`.
 */
export const frozenInitialValueForWire = (
  variable: { key: string; initialValue?: string },
  existingNonSecretKeys: ReadonlySet<string>
): string =>
  existingNonSecretKeys.has(variable.key) ? (variable.initialValue ?? "") : ""

// Apply only this script's delta to the latest values. If another request or
// the editor changed the same key in the meantime, keep the newer live value.
// Group duplicate keys so their individual defaults and order stay intact.
export function mergeScriptVariables(
  before: EnvironmentVariable[],
  after: EnvironmentVariable[],
  live: EnvironmentVariable[]
): EnvironmentVariable[] {
  const group = (rows: EnvironmentVariable[]) => {
    const groups = new Map<string, EnvironmentVariable[]>()
    for (const row of rows) {
      const entries = groups.get(row.key)
      if (entries) entries.push(row)
      else groups.set(row.key, [row])
    }
    return groups
  }
  const original = group(before)
  const updated = group(after)
  const current = group(live)
  const same = (a: EnvironmentVariable[] = [], b: EnvironmentVariable[] = []) =>
    a.length === b.length && a.every((v, i) =>
      v.currentValue === b[i].currentValue && v.secret === b[i].secret &&
      v.initialValue === b[i].initialValue)
  const changes = new Map<string, EnvironmentVariable[]>()
  for (const key of new Set([...original.keys(), ...updated.keys()])) {
    const previous = original.get(key)
    if (!same(previous, updated.get(key)) && same(previous, current.get(key)))
      changes.set(key, [...(updated.get(key) ?? [])])
  }
  if (!changes.size) return live
  const merged = live.flatMap((v) => {
    const entries = changes.get(v.key)
    if (!entries) return [v]
    const next = entries.shift()
    return next ? [next] : []
  })
  return merged.concat(...changes.values())
}
