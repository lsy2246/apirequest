import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WorkbenchSessions } from './workbench-sessions';

it('selects only one owner session, preserves raw payloads and never redelivers a disconnected command', async () => {
  const sessions = new WorkbenchSessions();
  const connect = (uid: string) => {
    const id = randomUUID();
    const stream = Object.assign(new EventEmitter(), { setHeader: jest.fn(), write: jest.fn() });
    sessions.connect(uid, id, stream as any);
    return { id, stream };
  };
  const first = connect('owner'),
    second = connect('owner'),
    foreign = connect('other');
  const call = { action: 'workspace.get', params: {} };
  try {
    await expect(sessions.execute('owner', call)).resolves.toEqual({
      selectSession: true,
      sessions: [first.id, second.id],
    });
    await expect(sessions.execute('owner', { ...call, sessionId: foreign.id })).rejects.toThrow(
      'not connected',
    );
    await expect(sessions.execute('owner', { ...call, action: 'tab.open' })).rejects.toThrow('sessionId');
    const command = sessions.execute('owner', { ...call, sessionId: second.id });
    const { requestId } = JSON.parse(second.stream.write.mock.calls[1][0]);
    expect(() => sessions.reply('owner', first.id, { requestId })).toThrow();
    const result = { headers: { Authorization: 'original' } };
    sessions.reply('owner', second.id, { requestId, result });
    await expect(command).resolves.toEqual(result);
    expect(() => sessions.reply('owner', second.id, { requestId })).toThrow();
    const transfer = sessions.execute('owner', { ...call, sessionId: first.id });
    const key = JSON.parse(first.stream.write.mock.calls[1][0]).requestId;
    sessions.reply('owner', first.id, { requestId: key, part: '["test', offset: 0 });
    expect(() => sessions.reply('owner', first.id, { requestId: key, part: 'oops', offset: 0 })).toThrow(
      'offset',
    );
    sessions.reply('owner', first.id, { requestId: key, part: '-secret"]', offset: 6, last: true });
    await expect(transfer).resolves.toEqual(['test-secret']);
    const pending = sessions.execute('owner', { ...call, sessionId: first.id });
    first.stream.emit('close');
    await expect(pending).rejects.toThrow('disconnected');
    expect(second.stream.write).toHaveBeenCalledTimes(2);
  } finally {
    for (const connection of [first, second, foreign]) connection.stream.emit('close');
  }
});
