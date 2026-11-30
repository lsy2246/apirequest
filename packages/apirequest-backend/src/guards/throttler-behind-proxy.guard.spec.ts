import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ThrottlerStorageService,
  type ThrottlerRequest,
} from '@nestjs/throttler';
import type {
  CapacityService,
  CapacityRateGroup,
} from 'src/capacity/capacity.service';
import { ThrottlerBehindProxyGuard } from './throttler-behind-proxy.guard';

describe('Web relay request rate', () => {
  const storage = new ThrottlerStorageService();
  let group: CapacityRateGroup = 'relayRequests';
  const reflector = {
    getAllAndOverride: () => group,
  } as unknown as Reflector;
  const guard = new ThrottlerBehindProxyGuard(
    [{ name: 'default', limit: 1, ttl: 10_000 }],
    storage,
    reflector,
    { rate: () => ({ limit: 1, ttl: 10_000 }) } as unknown as CapacityService,
  );

  beforeAll(() => guard.onModuleInit());
  afterAll(() => storage.onApplicationShutdown());

  function send(url: string, method = 'GET') {
    const req = { body: { url, method }, headers: {}, ip: '192.168.1.10' };
    const res = { header: jest.fn() };
    const context = {
      getHandler: () => send,
      getClass: () => ThrottlerBehindProxyGuard,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;
    const input: ThrottlerRequest = {
      context,
      limit: 1,
      ttl: 10_000,
      blockDuration: 10_000,
      throttler: { name: 'default', limit: 1, ttl: 10_000 },
      getTracker: () => req.ip,
      generateKey: (_, tracker, name) => `${name}:${tracker}`,
    };
    return guard['handleRequest'](input);
  }

  it('blocks repeats of one target without cooling a different target', async () => {
    await expect(send('https://example.test/first')).resolves.toBe(true);
    await expect(send('https://example.test/first')).rejects.toMatchObject({
      status: 429,
    });
    await expect(send('https://example.test/second')).resolves.toBe(true);
    await expect(send('https://example.test/first?version=2')).resolves.toBe(
      true,
    );
  });

  it('keeps non-relay rate groups on their existing shared route key', async () => {
    group = 'sessionRequests';
    await expect(send('https://example.test/third')).resolves.toBe(true);
    await expect(send('https://example.test/fourth')).rejects.toMatchObject({
      status: 429,
    });
  });
});
