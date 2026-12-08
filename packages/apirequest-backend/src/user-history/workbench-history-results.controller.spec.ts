import { ForbiddenException } from '@nestjs/common';
import express from 'express';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { WorkbenchHistoryResultsController } from './workbench-history-results.controller';
import { WorkbenchHistoryResultsService } from './workbench-history-results.service';
import { InfraConfigService } from '../infra-config/infra-config.service';
import { PubSubService } from '../pubsub/pubsub.service';
import { LOCAL_WORKSPACE_UID } from '../auth/local-workspace/policy';

describe('local history recording recovery', () => {
  const infra = { enableHistory: jest.fn() };
  const pubsub = { publish: jest.fn() };
  const controller = new WorkbenchHistoryResultsController(
    {} as WorkbenchHistoryResultsService,
    infra as unknown as InfraConfigService,
    pubsub as unknown as PubSubService,
  );
  const request = (uid: string) =>
    ({ user: { uid } }) as Parameters<typeof controller.enableRecording>[0];

  beforeEach(() => jest.resetAllMocks());

  it('lets the local owner enable history and informs other clients', async () => {
    await expect(controller.enableRecording(request(LOCAL_WORKSPACE_UID))).resolves.toEqual({ enabled: true });
    expect(infra.enableHistory).toHaveBeenCalledTimes(1);
    expect(pubsub.publish).toHaveBeenCalledWith(
      'infra_config/USER_HISTORY_STORE_ENABLED/updated',
      'ENABLE',
    );
  });

  it('rejects a different owner before touching the recording policy', async () => {
    await expect(controller.enableRecording(request('other'))).rejects.toThrow(
      ForbiddenException,
    );
    expect(infra.enableHistory).not.toHaveBeenCalled();
    expect(pubsub.publish).not.toHaveBeenCalled();
  });

  it('does not announce success when saving the policy fails', async () => {
    infra.enableHistory.mockRejectedValueOnce(
      new Error('Database unavailable'),
    );
    await expect(
      controller.enableRecording(request(LOCAL_WORKSPACE_UID)),
    ).rejects.toThrow('Database unavailable');
    expect(pubsub.publish).not.toHaveBeenCalled();
  });
});

it('serves archived body files from a hidden storage directory', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'apirequest-history-'));
  try {
    const root = join(temp, '.local', 'history-results');
    const body = '{"saved":true}';
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'body'), body);
    const results = {
      body: async (_uid: string, historyId: string) => ({
        path: join(root, historyId === 'saved' ? 'body' : 'missing'),
        contentType: 'application/json',
        name: 'response.json',
      }),
    };
    const controller = new WorkbenchHistoryResultsController(
      results as unknown as WorkbenchHistoryResultsService,
      {} as InfraConfigService,
      {} as PubSubService,
    );
    const app = express();
    app.get('/:id/body', (req, res) =>
      controller.body(
        { ...req, user: { uid: LOCAL_WORKSPACE_UID } } as Parameters<
          typeof controller.body
        >[0],
        req.params.id,
        req.query.download === '1' ? '1' : undefined,
        res,
      ),
    );

    await request(app).get('/saved/body').expect(200, body);
    await request(app)
      .get('/saved/body?download=1')
      .expect(200)
      .expect('Content-Disposition', 'attachment; filename="response.json"');
    await request(app).get('/missing/body').expect(404);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
