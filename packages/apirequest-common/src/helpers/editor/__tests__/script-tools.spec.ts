import { expect, it } from "vitest"
import completeBefore from "../completion/preRequest"
import completeAfter from "../completion/testScript"
import lintBefore from "../linting/preRequest"
import lintAfter from "../linting/testScript"

it("loads linting and completion for both script stages on demand", async () => {
  for (const [lint, complete] of [
    [lintBefore, completeBefore],
    [lintAfter, completeAfter],
  ] as const) {
    expect(await lint("var a = ;")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining("[syntax]"),
        }),
      ])
    )
    const result = await complete("Math.", { line: 0, ch: 5 })
    expect(result?.completions.some((item) => item.text === "abs")).toBe(true)
  }
})
