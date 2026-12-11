import { pipe } from "fp-ts/function"
import * as O from "fp-ts/Option"
import { RelayRequest } from "@apirequest/kernel"
import { z } from "zod"

const certificateFile = z.object({
  include: z.boolean().optional(),
  name: z.string(),
  size: z.number(),
  lastModified: z.string(),
  content: z.array(z.number().int().min(0).max(255)),
})

type CertificateFile = z.infer<typeof certificateFile>

const certificates = z.object({
  ca: z.array(certificateFile).optional(),
  client: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("pem"), cert: certificateFile.optional(), key: certificateFile.optional() }),
    z.object({ kind: z.literal("pfx"), data: certificateFile.optional(), password: z.string().optional() }),
  ]).optional(),
})

export const requestSettingsSchema = z.object({
  security: z.object({
    certificates: certificates.optional(),
    verifyHost: z.boolean().optional(),
    verifyPeer: z.boolean().optional(),
  }).optional(),
  proxy: z.object({
    url: z.string(),
    certificates: certificates.optional(),
  }).optional(),
  options: z.object({
    followRedirects: z.boolean().optional(),
    maxRedirects: z.number().optional(),
    timeout: z.number().optional(),
    decompress: z.boolean().optional(),
    cookies: z.boolean().optional(),
    keepAlive: z.boolean().optional(),
  }).optional(),
}).strict()

export type InputRequestSettings = z.infer<typeof requestSettingsSchema>

const convertCertificateFile = (file: CertificateFile): O.Option<Uint8Array> =>
  file.include === false ? O.none : O.some(new Uint8Array(file.content))

const convertClientCert = (
  cert?:
    | {
        kind: "pem"
        cert?: CertificateFile
        key?: CertificateFile
      }
    | {
        kind: "pfx"
        data?: CertificateFile
        password?: string
      }
): O.Option<
  NonNullable<
    NonNullable<
      Pick<RelayRequest, "proxy" | "security">["security"]
    >["certificates"]
  >["client"]
> => {
  if (!cert) return O.none

  switch (cert.kind) {
    case "pem": {
      const certContent = pipe(
        O.fromNullable(cert.cert),
        O.chain(convertCertificateFile)
      )
      const keyContent = pipe(
        O.fromNullable(cert.key),
        O.chain(convertCertificateFile)
      )

      return pipe(
        O.Do,
        O.bind("cert", () => certContent),
        O.bind("key", () => keyContent),
        O.map(({ cert, key }) => ({
          kind: "pem" as const,
          cert,
          key,
        }))
      )
    }
    case "pfx": {
      const dataContent = pipe(
        O.fromNullable(cert.data),
        O.chain(convertCertificateFile)
      )

      return pipe(
        O.Do,
        O.bind("data", () => dataContent),
        O.bind("password", () => O.fromNullable(cert.password)),
        O.map(({ data, password }) => ({
          kind: "pfx" as const,
          data,
          password,
        }))
      )
    }
  }
}

const convertCaCerts = (certs?: CertificateFile[]): O.Option<Uint8Array[]> =>
  pipe(
    O.fromNullable(certs),
    O.chain((certs: CertificateFile[]) => {
      const converted = certs
        .map(convertCertificateFile)
        .filter(O.isSome)
        .map((opt) => opt.value)
      return converted.length > 0 ? O.some(converted) : O.none
    })
  )

const convertSecurity = (
  security?: InputRequestSettings["security"]
): O.Option<Pick<RelayRequest, "proxy" | "security">["security"]> =>
  pipe(
    O.fromNullable(security),
    O.chain((security) => {
      const certificatesOption = pipe(
        O.fromNullable(security.certificates),
        O.chain((certificates) => {
          const clientCert = convertClientCert(certificates.client)
          const caCerts = convertCaCerts(certificates.ca)

          // Include if at least one certificate exists
          return O.isSome(clientCert) || O.isSome(caCerts)
            ? O.some({
                ...(O.isSome(clientCert) ? { client: clientCert.value } : {}),
                ...(O.isSome(caCerts) ? { ca: caCerts.value } : {}),
              })
            : O.none
        })
      )
      return O.some({
        ...(O.isSome(certificatesOption)
          ? { certificates: certificatesOption.value }
          : {}),
        // Default to `false` if not explicitly set,
        // if no certificates but security object exists, still return verify settings
        verifyHost: security.verifyHost ?? false,
        verifyPeer: security.verifyPeer ?? false,
      })
    }),
    // If no security object at all, return default settings
    O.alt(() =>
      O.some({
        verifyHost: false,
        verifyPeer: false,
      })
    )
  )

const convertProxy = (
  proxy?: InputRequestSettings["proxy"]
): O.Option<Pick<RelayRequest, "proxy" | "security">["proxy"]> =>
  pipe(
    O.fromNullable(proxy),
    O.chain((proxy) => {
      if (!proxy.url) return O.none

      return pipe(
        O.fromNullable(proxy.certificates),
        O.chain((certificates) =>
          pipe(
            O.Do,
            O.bind("client", () => convertClientCert(certificates.client)),
            O.bind("ca", () => convertCaCerts(certificates.ca)),
            O.map((certs) => ({
              client: certs.client,
              ca: certs.ca,
            }))
          )
        ),
        O.fold(
          () =>
            O.some({
              url: proxy.url,
            }),
          (certificates) =>
            O.some({
              url: proxy.url,
              certificates,
            })
        )
      )
    })
  )

const convertOptions = (
  options?: InputRequestSettings["options"]
): O.Option<NonNullable<RelayRequest["meta"]>["options"]> =>
  pipe(
    O.fromNullable(options),
    O.map((opts) => ({
      ...(opts.followRedirects !== undefined && {
        followRedirects: opts.followRedirects,
      }),
      ...(opts.maxRedirects !== undefined && {
        maxRedirects: Math.min(opts.maxRedirects, 10),
      }),
      ...(opts.timeout !== undefined && { timeout: opts.timeout }),
      ...(opts.decompress !== undefined && { decompress: opts.decompress }),
      ...(opts.cookies !== undefined && { cookies: opts.cookies }),
      ...(opts.keepAlive !== undefined && { keepAlive: opts.keepAlive }),
    })),
    O.filter((opts) => Object.keys(opts).length > 0)
  )

export const convertRequestSettings = (
  input: InputRequestSettings
): Pick<RelayRequest, "proxy" | "security" | "meta"> => {
  const security = convertSecurity(input.security)
  const proxy = convertProxy(input.proxy)
  const options = convertOptions(input.options)

  const result: Pick<RelayRequest, "proxy" | "security" | "meta"> = {
    proxy: O.isSome(proxy) ? proxy.value : undefined,
    security: O.isSome(security) ? security.value : undefined,
    meta: O.isSome(options) ? { options: options.value } : undefined,
  }

  return result
}
