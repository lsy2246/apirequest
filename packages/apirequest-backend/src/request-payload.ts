import {
  HoppGQLRequest,
  HoppRESTRequest,
  HoppRESTRequestResponse,
  HoppRESTResponseOriginalRequest,
} from '@apirequest/data';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fields(value: Record<string, unknown>, schema: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => Object.hasOwn(schema, key)),
  );
}

// Project stored request fields for the wire. Documentation can also supply
// summaries, whose absent fields should stay absent.
export function requestPayload<T>(value: T): T {
  if (!isRecord(value)) return value;
  if ('url' in value && 'query' in value)
    return fields(value, HoppGQLRequest.shape) as T;
  if (!('endpoint' in value)) return value;

  const request = fields(value, HoppRESTRequest.shape);
  if (isRecord(request.responses)) {
    request.responses = Object.fromEntries(
      Object.entries(request.responses).map(([name, value]) => {
        if (!isRecord(value)) return [name, value];
        const example = fields(value, HoppRESTRequestResponse.shape);
        if (isRecord(example.originalRequest))
          example.originalRequest = fields(example.originalRequest, HoppRESTResponseOriginalRequest.shape);
        return [name, example];
      }),
    );
  }
  return request as T;
}
