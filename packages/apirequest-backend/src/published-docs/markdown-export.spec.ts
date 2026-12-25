import {
  designSnapshot,
  HoppGQLResponseHeaders,
  HoppRESTResponseHeaders,
} from '@apirequest/data';
import { exportDocumentTree } from './markdown-export';
import { projectSnapshot } from './public-snapshot';

test('从设计到发布仅导出原有响应头字段，区分缺失、显式空值和非空说明', () => {
  const plain = { key: 'Content-Type', value: 'text/event-stream' };
  const described = {
    key: 'X-Trace',
    value: 'sample',
    description: '跟踪编号',
  };
  const headers = [plain, described, { ...plain, description: '' }];
  for (const schema of [HoppRESTResponseHeaders, HoppGQLResponseHeaders]) {
    expect(schema.parse(headers)).toStrictEqual(headers);
  }
  const tree = designSnapshot({
    id: 'root',
    name: '发布',
    folders: [],
    requests: [
      {
        id: 'chat',
        name: '流式对话',
        method: 'POST',
        endpoint: '/chat',
        headers: [plain],
        params: [{ key: 'limit', description: '可选' }],
        responses: {
          stream: { headers: [plain] },
          trace: { headers: [plain, described] },
          blank: { headers: [{ ...plain, description: '' }] },
        },
      },
    ],
  });
  const { snapshot } = projectSnapshot('发布', tree, null, [], []);
  const [doc] = JSON.parse(exportDocumentTree(snapshot)).documents;
  const [request, stream, trace, blank] = doc.content.split('<details');
  expect(request).toContain('| 参数 | 值 |\n');
  expect(request).toContain('| 参数 | 说明 |\n');
  expect(stream).toContain(
    '| 参数 | 值 |\n| --- | --- |\n| Content-Type | text/event-stream |',
  );
  expect(trace).toContain(
    '| Content-Type | text/event-stream |  |\n| X-Trace | sample | 跟踪编号 |',
  );
  expect(blank).toContain('| 参数 | 值 | 说明 |\n');
});

test('表格按可见字段结构导出，保留显式空值及手写 Markdown', () => {
  const description =
    '| 参数 | 值 | 说明 |\r\n| --- | --- | --- |\r\n| a |  | 原文 |';
  const json = exportDocumentTree({
    id: 'root',
    name: '示例',
    title: '示例',
    folders: [],
    environmentName: null,
    environmentVariables: [],
    requests: [
      {
        id: 'video',
        name: '视频生成',
        description,
        headers: [{ key: 'Content-Type', value: 'application/json' }],
        params: [{ key: 'limit', value: '', description: '' }],
        documentation: {
          path: [{ key: 'id', description: '任务编号' }],
          body: [
            { key: 'model', description: '填写 `video`。' },
            { key: 'content[].type', description: '文本|图片\n必填' },
            { key: 'hidden', active: false, value: '不导出' },
          ],
        },
      },
      {
        id: 'query',
        name: '查询',
        params: [
          { key: 'first', description: '首行没有值字段' },
          { key: 'second', value: 0 },
          { key: 'third', value: false },
        ],
        body: {
          contentType: 'multipart/form-data',
          body: [{ key: 'upload', isFile: true }],
        },
        documentation: { body: [{ key: 'hidden', active: false }] },
      },
    ],
  });
  const [video, query] = JSON.parse(json).documents;
  expect(video.content).toContain(
    '## 字段说明\n\n| 参数 | 说明 |\n| --- | --- |\n' +
      '| model | 填写 `video`。 |\n| content[].type | 文本\\|图片<br>必填 |\n\n',
  );
  expect(video.content).toContain(
    '## 路径参数\n\n| 参数 | 说明 |\n| --- | --- |\n| id | 任务编号 |',
  );
  expect(video.content).toContain(
    '## 请求头\n\n| 参数 | 值 |\n| --- | --- |\n| Content-Type | application/json |',
  );
  expect(video.content).toContain(
    '## 查询参数\n\n| 参数 | 值 | 说明 |\n| --- | --- | --- |\n| limit |  |  |',
  );
  expect(video.content.endsWith('## 说明\n\n' + description)).toBe(true);
  expect(query.content).not.toContain('字段说明');
  expect(query.content).toContain(
    '| first |  | 首行没有值字段 |\n| second | 0 |  |\n| third | false |  |',
  );
  expect(query.content).toContain(
    '| 参数 | 值 |\n| --- | --- |\n| upload | 文件 |',
  );
});

test('按发布顺序导出同状态码示例，保留流式片段和手写标题', () => {
  const description = '## 响应示例 · 手写段落';
  const stream = 'data: hello\n\ndata: [DONE]';
  const { documents } = JSON.parse(
    exportDocumentTree({
      id: 'root',
      name: '示例',
      title: '示例',
      folders: [],
      environmentName: null,
      environmentVariables: [],
      requests: [
        {
          id: 'chat',
          name: '对话',
          description,
          responses: {
            stream: {
              code: 200,
              name: '流式',
              position: 1,
              body: stream,
              originalRequest: 'private',
            },
            message: {
              code: 200,
              name: '普通',
              position: 0,
              body: '{}',
              description: '示例说明',
              headers: [{ key: 'X-Trace', value: 'example' }],
            },
            none: { code: 204, status: 'No Content', position: 2, body: '' },
          },
        },
      ],
    }),
  );
  expect(Object.keys(documents[0]).sort()).toEqual(['content', 'id', 'name']);
  expect(documents[0].content).toEqual(
    [
      '## 响应示例',
      '<details open>\n<summary>200 · 普通</summary>',
      '示例说明',
      '| 参数 | 值 |\n| --- | --- |\n| X-Trace | example |',
      '```json\n{}\n```',
      '</details>',
      '<details>\n<summary>200 · 流式</summary>',
      '```\n' + stream + '\n```',
      '</details>',
      '<details>\n<summary>204 · No Content</summary>',
      '</details>',
      '## 说明',
      description,
    ].join('\n\n'),
  );
});

test('单个示例默认展开，标题不能注入标签，代码里的结束标签保持原文', () => {
  const { documents } = JSON.parse(
    exportDocumentTree({
      id: 'root',
      name: '示例',
      title: '示例',
      folders: [],
      environmentName: null,
      environmentVariables: [],
      requests: [
        {
          id: '1',
          name: '查询',
          responses: {
            one: { name: 'A & B\n</summary>', body: '</details>\n```' },
          },
        },
      ],
    }),
  );
  expect(documents[0].content).toContain(
    '<details open>\n<summary>A &amp; B &lt;/summary&gt;</summary>\n\n````\n</details>\n```\n````\n\n</details>',
  );
});
