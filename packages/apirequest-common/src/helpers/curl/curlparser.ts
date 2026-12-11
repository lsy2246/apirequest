/**
 * the direct import from yargs-parser uses fs which is a built in node module,
 * just adding the /browser import as a fix for now, which does not have type info on DefinitelyTyped.
 * remove/update this comment before merging the vue3 port.
 */
import { FormDataKeyValue, HoppRESTReqBody, makeRESTRequest } from "@apirequest/data";
import * as A from "fp-ts/Array";
import { flow, pipe } from "fp-ts/function";
import * as O from "fp-ts/Option";
import parser from "yargs-parser/browser";
import { getHeaders, recordToHoppHeaders } from "./sub_helpers/headers";
import { getCookies } from "./sub_helpers/cookies";
import { objHasArrayProperty, objHasProperty } from "~/helpers/functional/object";
import { getDefaultRESTRequest } from "../rest/default";
import { getBody, getFArgumentMultipartData } from "./sub_helpers/body";
import { getMethod } from "./sub_helpers/method";
import { preProcessCurlCommand, replaceJSONDataArgsWithPlaceholders, restoreJSONDataArgsFromPlaceholders } from "./sub_helpers/preproc";
import { getQueries } from "./sub_helpers/queries";
import { concatParams, getURLObject } from "./sub_helpers/url";
import { HOPP_ENVIRONMENT_REGEX } from "../environment-regex";

const defaultRESTReq = getDefaultRESTRequest()

/**
 *
 * @param str The string to test for environment variables.
 * @returns A boolean indicating whether the string contains environment variables.
 */
const containsEnvVariables = (str: string) => HOPP_ENVIRONMENT_REGEX.test(str)

const curlFlagNames = [
  ["f", "fail"],
  ["s", "silent"],
  ["S", "show-error"],
  ["L", "location"],
  ["i", "include"],
  ["fail-with-body"],
] as const

export const parseCurlCommand = (curlCommand: string) => {
  // const isDataBinary = curlCommand.includes(" --data-binary")
  // const compressed = !!parsedArguments.compressed

  curlCommand = preProcessCurlCommand(curlCommand)

  const { curlCommand: sanitizedCurlCommand, extractedJSONData } =
    replaceJSONDataArgsWithPlaceholders(curlCommand)

  const args: parser.Arguments = restoreJSONDataArgsFromPlaceholders(
    parser(sanitizedCurlCommand, {
      // 这些开关没有参数，避免解析器把后面的请求地址当作选项值。
      boolean: curlFlagNames.flat(),
      string: ["url", "output", "user"],
      alias: { output: "o", user: "u" },
    }),
    extractedJSONData
  )

  const curlFlags = curlFlagNames.flatMap((names) =>
    names.some((name) => args[name] === true) ? [names[0]] : []
  )
  const output = Array.isArray(args.output) ? args.output.at(-1) : args.output
  const outputFilename =
    typeof output === "string" && output ? output : undefined

  const parsedArguments = pipe(
    args,
    O.fromPredicate(
      (args) =>
        objHasProperty("dataUrlencode", "string")(args) ||
        objHasProperty("dataUrlencode", "object")(args)
    ),
    O.map((args) => {
      const urlEncodedData: string[] = Array.isArray(args.dataUrlencode)
        ? args.dataUrlencode
        : [args.dataUrlencode]

      const data = A.map(decodeURIComponent)(urlEncodedData)

      return { ...args, d: data }
    }),
    O.getOrElse(() => args)
  )

  const headerObject = getHeaders(parsedArguments)
  const { headers } = headerObject
  let { rawContentType } = headerObject
  const hoppHeaders = recordToHoppHeaders(headers)

  const method = getMethod(parsedArguments)
  const cookies = getCookies(parsedArguments)

  // Add cookies to headers if they exist
  if (Object.keys(cookies).length > 0) {
    const cookieString = Object.entries(cookies)
      .map(([key, value]) => `${key}=${value}`)
      .join("; ")

    hoppHeaders.push({
      key: "Cookie",
      value: cookieString,
      active: true,
      description: "",
    })
  }

  const urlObject = getURLObject(parsedArguments)
  const userOption = Array.isArray(parsedArguments.user)
    ? parsedArguments.user.at(-1)
    : parsedArguments.user
  const credentials = typeof userOption === "string"
    ? userOption
    : urlObject.username
      ? `${decodeURIComponent(urlObject.username)}:${decodeURIComponent(urlObject.password)}`
      : ""
  if (credentials && !hoppHeaders.some(({ key }) => key.toLowerCase() === "authorization")) {
    const pair = credentials.includes(":") ? credentials : `${credentials}:`
    const bytes = new TextEncoder().encode(pair)
    const encoded = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    hoppHeaders.push({ key: "Authorization", value: `Basic ${encoded}`, active: true, description: "" })
  }

  let rawData: string | string[] = pipe(
    parsedArguments,
    O.fromPredicate(objHasArrayProperty("d", "string")),
    O.map((args) => args.d),
    O.altW(() =>
      pipe(
        parsedArguments,
        O.fromPredicate(objHasProperty("d", "string")),
        O.map((args) => args.d)
      )
    ),
    O.getOrElseW(() => "")
  )

  let body: HoppRESTReqBody["body"] = ""
  let contentType: HoppRESTReqBody["contentType"] =
    defaultRESTReq.body.contentType
  let hasBodyBeenParsed = false

  let { queries, danglingParams } = getQueries(
    Array.from(urlObject.searchParams.entries())
  )

  const safeDecodeURIComponent = (value: string) => {
    if (!value.includes("%")) return value
    if (/%(?![0-9A-Fa-f]{2})/.test(value)) return value

    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  const stringToPair = (pair: string): [string, string] => {
    const decodedPair = safeDecodeURIComponent(pair)
    const eqIndex = decodedPair.indexOf("=")

    if (eqIndex === -1) return [decodedPair, ""]

    return [decodedPair.slice(0, eqIndex), decodedPair.slice(eqIndex + 1)]
  }

  const shouldParseDataAsQueries = objHasProperty(
    "G",
    "boolean"
  )(parsedArguments)
  const pairs = pipe(
    rawData,
    O.fromPredicate(Array.isArray),
    O.map(A.map(stringToPair)),
    O.alt(() =>
      pipe(
        rawData,
        O.fromPredicate((s) => shouldParseDataAsQueries && s.length > 0),
        O.map((s) => [stringToPair(s)])
      )
    ),
    O.getOrElseW(() => undefined)
  )

  if (shouldParseDataAsQueries && !!pairs) {
    const newQueries = getQueries(pairs)
    queries = [...queries, ...newQueries.queries]
    danglingParams = [...danglingParams, ...newQueries.danglingParams]
    hasBodyBeenParsed = true
  } else if (
    (rawContentType.includes("application/x-www-form-urlencoded") ||
      /**
       * When using the -d option with curl for a POST operation,
       * curl includes a default header: Content-Type: application/x-www-form-urlencoded.
       * https://everything.curl.dev/http/post/content-type.html
       */
      (!rawContentType &&
        method === "POST" &&
        rawData &&
        rawData.length > 0)) &&
    !!pairs &&
    Array.isArray(rawData)
  ) {
    body = pairs.map((p) => p.join(": ")).join("\n") || null
    contentType = "application/x-www-form-urlencoded"
    hasBodyBeenParsed = true
  }

  const concatedURL = concatParams(urlObject, danglingParams)

  const decodedURL = decodeURIComponent(concatedURL)

  // Decode the URL only if it’s safe to do so without corrupting environment variables.
  // This is to ensure that environment variables are not decoded and remain in the format `<<variable_name>>`.
  // This is useful for code generation where environment variables are used to store sensitive information
  // such as API keys, secrets, etc.
  // If the URL does not contain environment variables, decode it normally.
  const urlString = containsEnvVariables(decodedURL) ? decodedURL : concatedURL

  let multipartUploads: Record<string, string> = pipe(
    O.of(parsedArguments),
    O.chain(getFArgumentMultipartData),
    O.match(
      () => ({}),
      (args) => {
        hasBodyBeenParsed = true
        rawContentType = "multipart/form-data"
        return args
      }
    )
  )

  if (!hasBodyBeenParsed) {
    if (typeof rawData !== "string") {
      rawData = rawData.join("")
    }
    const bodyObject = getBody(rawData, rawContentType, contentType)

    if (O.isSome(bodyObject)) {
      const bodyObjectValue = bodyObject.value

      if (bodyObjectValue.type === "FORMDATA") {
        multipartUploads = bodyObjectValue.body
      } else {
        body = bodyObjectValue.body.body
        contentType = bodyObjectValue.body
          .contentType as HoppRESTReqBody["contentType"]
      }
    }
  }

  const finalBody: HoppRESTReqBody = pipe(
    body,
    O.fromNullable,
    O.filter((b) => b.length > 0),
    O.map((b) => <HoppRESTReqBody>{ body: b, contentType }),
    O.alt(() =>
      pipe(
        multipartUploads,
        O.of,
        O.map((m) => Object.entries(m)),
        O.filter((m) => m.length > 0),
        O.map(
          flow(
            A.map(
              ([key, value]) =>
                <FormDataKeyValue>{
                  active: true,
                  isFile: false,
                  key,
                  value,
                }
            ),
            (b) =>
              <HoppRESTReqBody>{ body: b, contentType: "multipart/form-data" }
          )
        )
      )
    ),
    O.getOrElse(() => defaultRESTReq.body)
  )

  return makeRESTRequest({
    name: defaultRESTReq.name,
    endpoint: urlString,
    method: (method || defaultRESTReq.method).toUpperCase(),
    params: queries ?? defaultRESTReq.params,
    headers: hoppHeaders,
    preRequestScript: defaultRESTReq.preRequestScript,
    testScript: defaultRESTReq.testScript,
    body: finalBody,
    requestVariables: defaultRESTReq.requestVariables,
    responses: {},
    description: defaultRESTReq.description,
    ...(curlFlags.length || outputFilename
      ? {
          curlOptions: {
            flags: curlFlags,
            ...(outputFilename ? { output: outputFilename } : {}),
          },
        }
      : {}),
  })
}
