import { packMatch, unpackLog } from './mock-log-trace';

describe('Mock diagnostic storage', () => {
  it.each([0, 1, 529])(
    'round trips all %i trace entries through gzip',
    async (count) => {
      const trace = Array.from({ length: count }, (_, i) => ({
        ruleID: 'rule-' + i,
        name: '测试规则',
        matched: i === 0,
        reasons: i === 0 ? [] : [{ code: 'path' }],
      }));
      const match = { trace, metrics: { rules: count } };
      const packed = await packMatch(match);
      expect(packed).not.toHaveProperty('trace');
      expect(packed).toHaveProperty('traceGzip', expect.any(String));
      expect(
        await unpackLog({ mockMatch: JSON.parse(JSON.stringify(packed)) }),
      ).toEqual({
        mockMatch: match,
      });
    },
  );

  it('keeps request metadata when matching never started', async () => {
    const meta = { bodyTruncated: true };
    expect(await packMatch(meta)).toEqual(meta);
    expect(await unpackLog({ mockMatch: meta })).toEqual({ mockMatch: meta });
  });

  it('does not read inline diagnostics', async () => {
    const log = await unpackLog({
      mockMatch: { name: 'entry', trace: [{ matched: true }] },
    });
    expect(log.mockMatch.trace).toBeUndefined();
  });
});
