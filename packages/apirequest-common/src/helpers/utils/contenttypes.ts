import { ValidContentTypes } from "@apirequest/data";

export type Content = "json" | "xml" | "multipart" | "html" | "plain" | "binary"

export const knownContentTypes: Record<ValidContentTypes, Content> = {
  "application/json": "json",
  "application/ld+json": "json",
  "application/hal+json": "json",
  "application/vnd.api+json": "json",
  "application/xml": "xml",
  "application/x-www-form-urlencoded": "multipart",
  "multipart/form-data": "multipart",
  "application/octet-stream": "binary",
  "text/html": "html",
  "text/plain": "plain",
  "text/xml": "xml",
}

export function isJSONContentType(contentType: string) {
  return /\bjson\b/i.test(contentType)
}
