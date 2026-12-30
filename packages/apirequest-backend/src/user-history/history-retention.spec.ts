import {
  historyDefaults,
  retentionCriteria,
  retentionDefault,
} from '@apirequest/data';
import { historyRule } from './history-retention';

describe('请求历史统一清理', () => {
  const policy = {
    autoCleanup: true,
    retentionDays: 7,
    excludedRequestIds: ['legacy'],
  };
  const full = { ...retentionDefault('history'), enabled: true };
  it('只启用旧的按天响应清理时不能扩大到请求记录', () => {
    expect(historyRule({}, policy)).toMatchObject({
      conflict: false,
      rule: {
        enabled: true,
        days: 7,
        count: 0,
        content: historyDefaults(false),
        exclusions: { ids: ['legacy'] },
      },
    });
  });
  it('两个生效规则冲突则暂停，重新保存后不再合并旧规则', () => {
    const paused = historyRule({ history: full }, policy);
    expect(paused.conflict).toBe(true);
    expect(paused.rule.enabled).toBe(false);
    const saved = {
      ...paused.rule,
      enabled: true,
      content: { record: false, body: false, attachments: true },
    };
    expect(historyRule({ history: saved }, policy)).toEqual({
      conflict: false,
      rule: saved,
    });
  });
  it('拒绝空范围、无清理内容、删除记录但保留附件以及跨分类传入请求选择', () => {
    const criteria = { kind: 'history', rule: full };
    for (const invalid of [
      { ...criteria, requestIds: [] },
      {
        ...criteria,
        rule: {
          ...full,
          content: { record: false, body: false, attachments: false },
        },
      },
      {
        ...criteria,
        rule: {
          ...full,
          content: { record: true, body: true, attachments: false },
        },
      },
      { ...criteria, kind: 'mock', requestIds: ['one'] },
    ])
      expect(retentionCriteria.safeParse(invalid).success).toBe(false);
  });
});
