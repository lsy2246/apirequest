import { LatestJSONCache } from './latest-json-cache';

it('撤销或重新发布后，未完成的读取不能重新写入旧内容', async () => {
  const cache = new LatestJSONCache();
  const old = cache.read('a', async () => 'old');
  const removed = cache.read('b', async () => 'removed');
  cache.put('a', 'new');
  cache.remove('b');
  await Promise.all([old, removed]);
  const load = jest.fn().mockResolvedValue('reload');
  expect(await cache.read('a', load)).toBe('new');
  expect(await cache.read('b', load)).toBe('reload');
  expect(load).toHaveBeenCalledTimes(1);
});

it('读取失败可以重试，按最近访问顺序释放空间，超大内容不会保留旧值', async () => {
  const cache = new LatestJSONCache(8);
  const load = jest.fn().mockRejectedValueOnce(new Error('missing')).mockResolvedValue('ok');
  await expect(cache.read('a', load)).rejects.toThrow('missing');
  expect(await cache.read('a', load)).toBe('ok');
  cache.put('b', 'bb');
  expect(await cache.read('a', load)).toBe('ok');
  cache.put('c', 'cc');
  expect(await cache.read('a', load)).toBe('ok');
  expect(await cache.read('b', load)).toBe('ok');
  cache.put('b', 'oversize');
  expect(await cache.read('b', async () => 'v2')).toBe('v2');
});
