function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function restRequestPayload<T>(value: T): T {
  if (!isRecord(value) || !('endpoint' in value)) return value;
  const source: Record<string, unknown> = value;
  const { auth: _auth, ...request } = source;

  if (isRecord(request.responses)) {
    request.responses = Object.fromEntries(
      Object.entries(request.responses).map(([key, response]) => {
        if (!isRecord(response) || !isRecord(response.originalRequest))
          return [key, response];
        const { auth: _exampleAuth, ...originalRequest } = response.originalRequest;
        return [key, { ...response, originalRequest }];
      }),
    );
  }
  return request as T;
}
