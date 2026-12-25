import { createHash } from 'node:crypto';
import {
  publicationID,
  publicationEnvironmentVariables,
  namedExamples,
  type HoppRESTRequestResponse,
  type HoppGQLRequestResponse,
  type PublicationVariableSetting,
} from '@apirequest/data';
import type { CollectionFolder } from 'src/types/CollectionFolder';

// 仅投影作者选定的设计字段。已选内容保持原文，脚本、工作区变量及自动调试记录留在工作台。
type Field = {
  key: string;
  value?: string;
  description?: string;
  active: boolean;
};

function fields(items: unknown): Field[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((x) => typeof x?.key === 'string' && x.key && x.active !== false)
    .map(({ key, value, description }) => ({
      key,
      // 导出按字段是否存在选列。保留显式空字符串，不为缺失的值或说明补列。
      ...(value !== undefined ? { value: String(value ?? '') } : {}),
      ...(description !== undefined ? { description: String(description ?? '') } : {}),
      active: true,
    }));
}

// 文件内容属于本地调试资源。文档保留上传字段和文件标识。
function requestFields(r: CollectionFolder['requests'][number]) {
  if ('url' in r && 'query' in r) return {
    name: r.name, url: r.url, query: r.query, variables: r.variables, headers: fields(r.headers),
    auth: { authType: 'none', authActive: true },
  };
  const raw = r.body?.body ?? null;
  return {
    name: r.name,
    method: r.method,
    endpoint: String(r.endpoint ?? ''),
    headers: fields(r.headers),
    params: fields(r.params),
    requestVariables: [],
    body: {
      contentType: r.body?.contentType ?? null,
      body: Array.isArray(raw)
        ? raw.filter(x => x?.active !== false && typeof x?.key === 'string').map(x => ({
          key: x.key, active: true, isFile: !!x.isFile, value: x.isFile ? [] : String(x.value ?? ''),
          ...(x.description !== undefined ? { description: x.description } : {}),
        }))
        : raw,
    },
  };
}

type Folder = {
  id: string;
  name: string;
  folders: Folder[];
  requests: CollectionFolder['requests'];
  description?: string;
  headers?: Field[];
};

export function projectSnapshot(
  title: string,
  root: CollectionFolder,
  environmentName: string | null,
  values: unknown,
  settings: PublicationVariableSetting[],
) {
  const keys = new Set(settings.map((x) => x.key));
  const environmentVariables = publicationEnvironmentVariables(values).map(
    (x) =>
      keys.has(x.key)
        ? { ...x, currentValue: '', initialValue: '' }
        : x,
  );
  function project(folder: CollectionFolder): Folder {
    let data: { description?: string; headers?: Field[] } = {};
    try {
      data = JSON.parse(folder.data || '{}') ?? {};
    } catch {
      /* 忽略无效的目录元数据 */
    }
    const headers = fields(data.headers);
    return {
      id: publicationID(folder),
      name: folder.name,
      ...(data.description ? { description: String(data.description) } : {}),
      ...(headers.length ? { headers } : {}),
      folders: folder.folders.map(project),
      requests: folder.requests.map((r) => {
        const id = publicationID(r);
        const common = {
          id,
          name: r.name,
          description: String(r.description ?? ''),
          headers: fields(r.headers),
        };
        const responses = Object.fromEntries(
          namedExamples<HoppRESTRequestResponse | HoppGQLRequestResponse>(r.responses).map(([key, item], position) => [
            key,
            {
              name: item.name ?? key,
              description: item.description,
              code: item.code ?? null,
              status: item.status ?? '',
              body: item.body ?? '',
              headers: fields(item.headers),
              position,
              ...('operationName' in item ? { operationName: item.operationName, operationType: item.operationType } : {}),
            },
          ]),
        );
        return {
          ...common,
          ...(r.documentation ? { documentation: r.documentation } : {}),
          ...requestFields(r),
          type: 'url' in r && 'query' in r ? 'graphql' : r.transport ?? 'http',
          responses,
        };
      }),
    };
  }
  const snapshot = {
    ...project(root),
    title,
    environmentName,
    environmentVariables,
  };
  return { snapshot, hash: snapshotHash(snapshot) };
}

function snapshotHash(snapshot: object) {
  // JSONB 可能重排对象字段。仅按键排序，数组顺序和请求正文属于版本内容。
  const canonical = JSON.stringify(snapshot, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  return createHash('sha256')
    .update(canonical)
    .digest('hex')
    .slice(0, 24);
}

export type PublicVersion = ReturnType<typeof projectSnapshot>;

// 仅取文档公开字段，避免意外暴露存储元数据。
export function readSnapshot(raw: unknown): PublicVersion['snapshot'] | undefined {
  if (!raw || typeof raw !== 'object') return;
  const value = raw as PublicVersion['snapshot'];
  function validFolder(folder: Folder): boolean {
    return !!folder && typeof folder.name === 'string'
      && Array.isArray(folder.folders) && Array.isArray(folder.requests)
      && folder.requests.every(r => !!r && typeof r.name === 'string')
      && folder.folders.every(validFolder);
  }
  if (typeof value.title !== 'string' || !validFolder(value)
      || !Array.isArray(value.environmentVariables)) return;
  const { id, name, folders, requests, description, headers, title,
    environmentName, environmentVariables } = value;
  return { id, name, folders, requests, description, headers, title,
    environmentName, environmentVariables };
}

// 历史阅读页只使用该版本公开过的数据，不回查工作区或当前环境。
export function snapshotTree(folder: Folder): CollectionFolder {
  return {
    id: folder.id,
    name: folder.name,
    data: JSON.stringify({
      description: folder.description ?? '',
      headers: folder.headers,
    }),
    folders: folder.folders.map(snapshotTree),
    requests: folder.requests.map((r) => ({
      preRequestScript: '',
      testScript: '',
      requestVariables: [],
      ...r,
      transport: r.type,
      ...(r.type === 'graphql' ? { auth: { authType: 'none', authActive: true } } : {}),
    })),
  };
}
