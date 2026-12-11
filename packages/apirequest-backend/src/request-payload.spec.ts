import { requestPayload } from './request-payload';

describe('request payload', () => {
  it('removes authorization from REST requests and saved REST examples', () => {
    const auth = { authType: 'bearer', token: 'fixture' };
    const headers = [{ key: 'Authorization', value: 'Bearer explicit' }];
    const originalRequest = { endpoint: '/example', auth, headers };
    const payload = { v: '17', ...originalRequest, responses: { example: { originalRequest } } };

    expect(requestPayload(payload)).toEqual({
      endpoint: '/example',
      headers,
      responses: { example: { originalRequest: { endpoint: '/example', headers } } },
    });
    expect(originalRequest).toHaveProperty('auth', auth);
  });

  it('retains authorization on GraphQL', () => {
    const request = { url: '/graphql', query: '{ ping }', auth: { authType: 'bearer' } };
    expect(requestPayload(request)).toEqual(request);
  });
});
