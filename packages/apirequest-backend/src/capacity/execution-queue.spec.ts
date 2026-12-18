import { ExecutionQueue } from './execution-queue';

it('queues work in order and removes cancelled waiters before they start', async () => {
  const pool = new ExecutionQueue();
  const cancelled = new AbortController();
  const next = () => pool.acquire(1, new AbortController().signal);
  const release = await next();
  const order: number[] = [];
  const second = next().then(done => { order.push(2); done(); });
  const third = pool.acquire(1, cancelled.signal);
  const last = next().then(done => { order.push(4); done(); });
  cancelled.abort();
  await expect(third).rejects.toMatchObject({ name: 'AbortError' });
  expect(order).toEqual([]);
  release();
  await Promise.all([second, last]);
  expect(order).toEqual([2, 4]);
});
