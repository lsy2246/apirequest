import { z } from "zod"

export const HoppRESTAuthNone = z.object({
  authType: z.literal("none"),
})

export type HoppRESTAuthNone = z.infer<typeof HoppRESTAuthNone>

export const HoppRESTAuthBasic = z.object({
  authType: z.literal("basic"),
  username: z.string().default(""),
  password: z.string().default(""),
})

export type HoppRESTAuthBasic = z.infer<typeof HoppRESTAuthBasic>

export const HoppRESTAuthBearer = z.object({
  authType: z.literal("bearer"),
  token: z.string().default(""),
})

export type HoppRESTAuthBearer = z.infer<typeof HoppRESTAuthBearer>

export const HoppRESTAuthInherit = z.object({
  authType: z.literal("inherit"),
})

export type HoppRESTAuthInherit = z.infer<typeof HoppRESTAuthInherit>

export const HoppRESTAuthAPIKey = z.object({
  authType: z.literal("api-key"),
  key: z.string(),
  value: z.string(),
  addTo: z.enum(["HEADERS", "QUERY_PARAMS"]),
})

export type HoppRESTAuthAPIKey = z.infer<typeof HoppRESTAuthAPIKey>

export const HoppRESTAuthAWSSignature = z.object({
  authType: z.literal("aws-signature"),
  accessKey: z.string().default(""),
  secretKey: z.string().default(""),
  region: z.string().default(""),
  serviceName: z.string().default(""),
  serviceToken: z.string().optional(),
  signature: z.object({}).optional(),
  addTo: z.enum(["HEADERS", "QUERY_PARAMS"]).default("HEADERS"),
})

export type HoppRESTAuthAWSSignature = z.infer<typeof HoppRESTAuthAWSSignature>

export const HoppRESTAuthDigest = z.object({
  authType: z.literal("digest"),
  username: z.string().default(""),
  password: z.string().default(""),
  realm: z.string().default(""),
  nonce: z.string().default(""),
  algorithm: z.enum(["MD5", "MD5-sess"]).default("MD5"),
  qop: z.enum(["auth", "auth-int"]).default("auth"),
  nc: z.string().default(""),
  cnonce: z.string().default(""),
  opaque: z.string().default(""),
  disableRetry: z.boolean().default(false),
})

export type HoppRESTAuthDigest = z.infer<typeof HoppRESTAuthDigest>

export const HoppRESTAuthHAWK = z.object({
  authType: z.literal("hawk"),
  authId: z.string().default(""),
  authKey: z.string().default(""),
  algorithm: z.enum(["sha256", "sha1"]).default("sha256"),
  includePayloadHash: z.boolean().default(false),

  // Optional fields
  user: z.string().optional(),
  nonce: z.string().optional(),
  ext: z.string().optional(),
  app: z.string().optional(),
  dlg: z.string().optional(),
  timestamp: z.string().optional(),
})

export type HoppRESTAuthHAWK = z.infer<typeof HoppRESTAuthHAWK>

export const HoppRESTAuthAkamaiEdgeGrid = z.object({
  authType: z.literal("akamai-eg"),
  accessToken: z.string().default(""),
  clientToken: z.string().default(""),
  clientSecret: z.string().default(""),

  // Optional fields
  nonce: z.string().optional(),
  timestamp: z.string().optional(),
  host: z.string().optional(),
  headersToSign: z.string().optional(),
  maxBodySize: z.string().optional(),
})

export type HoppRESTAuthAkamaiEdgeGrid = z.infer<typeof HoppRESTAuthAkamaiEdgeGrid>

export const HoppRESTAuthJWT = z.object({
  authType: z.literal("jwt"),
  secret: z.string().default(""),
  privateKey: z.string().default(""), // For RSA/ECDSA algorithms
  algorithm: z
    .enum([
      "HS256",
      "HS384",
      "HS512",
      "RS256",
      "RS384",
      "RS512",
      "PS256",
      "PS384",
      "PS512",
      "ES256",
      "ES384",
      "ES512",
    ])
    .default("HS256"),
  payload: z.string().default("{}"),
  addTo: z.enum(["HEADERS", "QUERY_PARAMS"]).default("HEADERS"),
  isSecretBase64Encoded: z.boolean().default(false),
  headerPrefix: z.string().default("Bearer "),
  paramName: z.string().default("token"),
  jwtHeaders: z.string().default("{}"),
})

export type HoppRESTAuthJWT = z.infer<typeof HoppRESTAuthJWT>

export const OAuth2AdvancedParam = z.object({
  id: z.number(),
  key: z.string(),
  value: z.string(),
  active: z.boolean(),
  sendIn: z.enum(["headers", "url", "body"]).default("headers"),
})

// omit sendIn from OAuth2AuthRequestParam
export const OAuth2AuthRequestParam = OAuth2AdvancedParam.omit({ sendIn: true })

export const AuthCodeGrantTypeParams = z.object({
  grantType: z.literal("AUTHORIZATION_CODE"),
  authEndpoint: z.string().trim(),
  tokenEndpoint: z.string().trim(),
  clientID: z.string().trim(),
  clientSecret: z.string().optional(),
  scopes: z.string().trim().optional(),
  token: z.string().default(""),
  isPKCE: z.boolean(),
  codeVerifierMethod: z
    .union([z.literal("plain"), z.literal("S256")])
    .optional(),
  refreshToken: z.string().optional(),
  authRequestParams: z.array(OAuth2AuthRequestParam).default([]),
  tokenRequestParams: z.array(OAuth2AdvancedParam).default([]),
  refreshRequestParams: z.array(OAuth2AdvancedParam).default([]),
  tokenType: z.enum(["access_token", "id_token"]).optional(),
})

export const ClientCredentialsGrantTypeParams = z.object({
  grantType: z.literal("CLIENT_CREDENTIALS"),
  authEndpoint: z.string().trim(),
  clientID: z.string().trim(),
  clientSecret: z.string().optional(),
  scopes: z.string().trim().optional(),
  token: z.string().default(""),
  clientAuthentication: z.enum(["AS_BASIC_AUTH_HEADERS", "IN_BODY"]),
  tokenRequestParams: z.array(OAuth2AdvancedParam).default([]),
  refreshRequestParams: z.array(OAuth2AdvancedParam).default([]),
  tokenType: z.enum(["access_token", "id_token"]).optional(),
})

export const PasswordGrantTypeParams = z.object({
  grantType: z.literal("PASSWORD"),
  authEndpoint: z.string().trim(),
  clientID: z.string().trim(),
  clientSecret: z.string().optional(),
  scopes: z.string().trim().optional(),
  username: z.string().trim(),
  password: z.string().trim(),
  token: z.string().default(""),
  tokenRequestParams: z.array(OAuth2AdvancedParam).default([]),
  refreshRequestParams: z.array(OAuth2AdvancedParam).default([]),
  tokenType: z.enum(["access_token", "id_token"]).optional(),
})

export const ImplicitOauthFlowParams = z.object({
  grantType: z.literal("IMPLICIT"),
  authEndpoint: z.string().trim(),
  clientID: z.string().trim(),
  scopes: z.string().trim().optional(),
  token: z.string().default(""),
  authRequestParams: z.array(OAuth2AuthRequestParam).default([]),
  refreshRequestParams: z.array(OAuth2AdvancedParam).default([]),
  tokenType: z.enum(["access_token", "id_token"]).optional(),
})

export const HoppRESTAuthOAuth2 = z.object({
  authType: z.literal("oauth-2"),
  grantTypeInfo: z.discriminatedUnion("grantType", [
    AuthCodeGrantTypeParams,
    ClientCredentialsGrantTypeParams,
    PasswordGrantTypeParams,
    ImplicitOauthFlowParams,
  ]),
  addTo: z.enum(["HEADERS", "QUERY_PARAMS"]).default("HEADERS"),
})

export type HoppRESTAuthOAuth2 = z.infer<typeof HoppRESTAuthOAuth2>

export const HoppRESTAuth = z
  .discriminatedUnion("authType", [
    HoppRESTAuthNone,
    HoppRESTAuthInherit,
    HoppRESTAuthBasic,
    HoppRESTAuthBearer,
    HoppRESTAuthOAuth2,
    HoppRESTAuthAPIKey,
    HoppRESTAuthAWSSignature,
    HoppRESTAuthDigest,
    HoppRESTAuthHAWK,
    HoppRESTAuthAkamaiEdgeGrid,
    HoppRESTAuthJWT,
  ])
  .and(
    z.object({
      authActive: z.boolean(),
    })
  )

export type HoppRESTAuth = z.infer<typeof HoppRESTAuth>
