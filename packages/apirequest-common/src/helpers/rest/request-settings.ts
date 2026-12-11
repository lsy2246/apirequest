export function queryEncodingEnabled(request: { queryEncoding?: boolean }) {
  return request.queryEncoding ?? true
}
