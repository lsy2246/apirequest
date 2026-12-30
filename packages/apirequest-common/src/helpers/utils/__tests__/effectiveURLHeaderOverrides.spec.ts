import { describe, expect, test } from "vitest"
import { getDefaultRESTRequest } from "~/helpers/rest/default"
import { parseRESTRequest } from "@apirequest/data"
import { parseCurlToHoppRESTReq } from "~/helpers/curl"
import {
  getComputedBodyHeaders,
  getEffectiveRESTRequest,
} from "../EffectiveURL"

const env = { id: "test", name: "本地请求头测试", variables: [] }

describe("请求头编辑与发送保持一致", () => {
  test.each(["Authorization", "authorization", "AUTHORIZATION"])(
    "显式 %s 在 REST 请求中只发送一次",
    async (key) => {
      const request = parseRESTRequest({
        ...getDefaultRESTRequest(),
        auth: {
          authType: "bearer",
          authActive: true,
          token: "generated-test-token",
        },
      })
      request.headers = [
        {
          key,
          value: "Bearer edited-test-token",
          active: true,
          description: "",
        },
      ]
      const effective = await getEffectiveRESTRequest(request, env)
      expect(
        effective.effectiveFinalHeaders.filter(
          (h) => h.key.toLowerCase() === "authorization"
        )
      ).toEqual(request.headers)
    }
  )

  test("停用手写请求头后不发送旧授权配置", async () => {
    const request = parseRESTRequest({
      ...getDefaultRESTRequest(),
      auth: {
        authType: "bearer",
        authActive: true,
        token: "generated-test-token",
      },
    })
    request.headers = [
      {
        key: "Authorization",
        value: "ignored",
        active: false,
        description: "",
      },
    ]
    const effective = await getEffectiveRESTRequest(request, env)
    expect(effective.effectiveFinalHeaders).toEqual([])
  })

  test("REST 请求不会从旧授权添加查询参数", async () => {
    const request = parseRESTRequest({
      ...getDefaultRESTRequest(),
      auth: {
        authType: "api-key",
        authActive: true,
        key: "legacy",
        value: "ignored",
        addTo: "QUERY_PARAMS",
      },
    })
    const effective = await getEffectiveRESTRequest(request, env)
    expect(effective).not.toHaveProperty("auth")
    expect(effective.effectiveFinalParams).toEqual([])
  })

  test("cURL 的显式认证与 Content-Type 可编辑，修改后的值用于发送", async () => {
    const request = parseCurlToHoppRESTReq(
      `curl http://127.0.0.1:3188/api/echo -H 'Authorization: Bearer original' -H 'CoNtEnT-TyPe: application/json; charset=utf-8' -d '{"check":true}'`
    )
    expect(request.headers).toMatchObject([
      { key: "Authorization" },
      { key: "CoNtEnT-TyPe", value: "application/json; charset=utf-8" },
    ])
    request.headers[0].value = "Bearer edited-test-token"
    request.headers[1].value = "application/problem+json"
    expect(getComputedBodyHeaders(request)).toEqual([])
    const effective = await getEffectiveRESTRequest(request, env)
    expect(effective.effectiveFinalHeaders).toEqual(request.headers)
  })

  test("multipart 不能沿用 cURL 的旧 boundary", () => {
    const request = parseCurlToHoppRESTReq(
      `curl http://127.0.0.1:3188/api/echo -H 'Content-Type: multipart/form-data; boundary=old' -F 'name=test'`
    )
    expect(request.body.contentType).toBe("multipart/form-data")
    expect(
      request.headers.some((h) => h.key.toLowerCase() === "content-type")
    ).toBe(false)
  })
})
