import { getDefaultRESTRequest } from "@apirequest/data"
import * as E from "fp-ts/Either"
import { expect, test } from "vitest"

import { combineScriptsWithIIFE } from "~/utils/scripting"
import { runPreRequestScript } from "~/web"

test("waits for sequential pre-request fetches before capturing the environment", async () => {
  let calls = 0
  const script = combineScriptsWithIIFE([
    `for (let i = 0; i < 10; i++) {
      const response = await hopp.fetch("https://example.com")
      hopp.env.set("last", String(i) + (await response.text()))
    }`,
  ])

  const result = await runPreRequestScript(script, {
    envs: { global: [], selected: [] },
    request: getDefaultRESTRequest(),
    cookies: null,
    hoppFetchHook: async () => {
      calls++
      return new Response("ok")
    },
  })

  expect(calls).toBe(10)
  expect(E.isRight(result)).toBe(true)
  if (E.isRight(result)) {
    expect(
      result.right.updatedEnvs.selected.find(({ key }) => key === "last")
        ?.currentValue
    ).toBe("9ok")
  }
})
