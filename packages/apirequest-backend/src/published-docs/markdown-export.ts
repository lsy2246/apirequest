import { publicationDisplayRoot, type Reference } from '@apirequest/data';
import type { PublicVersion } from './public-snapshot';

type Snapshot = PublicVersion['snapshot'];
type Field = {
  key: string;
  value?: unknown;
  description?: string;
  isFile?: boolean;
  active?: boolean;
};
type Example = {
  name?: string;
  description?: string;
  code?: number;
  status?: string;
  body?: unknown;
  headers?: Field[];
  position?: number;
};
type Request = {
  id: string;
  name: string;
  method?: string;
  endpoint?: string;
  url?: string;
  description?: string;
  headers?: Field[];
  params?: Field[];
  query?: string;
  variables?: unknown;
  documentation?: Reference;
  body?: { contentType?: string; body?: unknown };
  responses?: Record<string, Example>;
};

function text(value: unknown): string {
  if (value == null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function code(value: unknown, language = '') {
  const raw = text(value);
  if (!raw) return '';
  let width = 3;
  for (const run of raw.matchAll(/`+/g))
    width = Math.max(width, run[0].length + 1);
  const fence = '`'.repeat(width);
  return fence + language + '\n' + raw + '\n' + fence;
}

function cell(value: unknown) {
  return text(value)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br>');
}

const tableColumns = [
  ['key', '参数'],
  ['value', '值'],
  ['description', '说明'],
] as const;

function table(rows: Field[] = []) {
  const visible = rows.filter((row) => row.key && row.active !== false);
  if (!visible.length) return '';
  // 按可见行实际包含的公开字段选列。空字符串仍是显式值，文件只显示标识。
  const columns = tableColumns.filter(([key]) =>
    visible.some(
      (row) => Object.hasOwn(row, key) || (key === 'value' && row.isFile),
    ),
  );
  const line = (cells: string[]) => '| ' + cells.join(' | ') + ' |';
  const lines = [
    line(columns.map(([, label]) => label)),
    line(columns.map(() => '---')),
  ];
  for (const row of visible) {
    const cells = columns.map(([key]) =>
      key === 'value' && row.isFile ? '文件' : cell(row[key]),
    );
    lines.push(line(cells));
  }
  return lines.join('\n');
}

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
function renderRequest(r: Request, inherited: Field[], depth: number) {
  const lines: string[] = [];
  const section = (name: string, value: string, extra = 0) => {
    if (value)
      lines.push(
        '#'.repeat(Math.min(6, depth + 1 + extra)) + ' ' + name,
        value,
      );
  };
  const address = r.endpoint ?? r.url ?? '';
  const method = r.method || (r.query ? 'POST' : '');
  const headers = [...inherited, ...(r.headers ?? [])].filter(
    (h) => h.active !== false,
  );
  const raw = r.body?.body;
  const form =
    Array.isArray(raw) && r.body?.contentType?.startsWith('multipart/form-data')
      ? (raw as Field[])
      : undefined;
  const body = r.query
    ? JSON.stringify({ query: r.query, variables: r.variables || {} }, null, 2)
    : text(raw);
  const language =
    r.body?.contentType?.includes('json') || r.query ? 'json' : '';
  section(
    '请求地址',
    address ? code([method, address].filter(Boolean).join(' '), 'http') : '',
  );
  section('请求头', table(headers));
  section('路径参数', table(r.documentation?.path));
  section('查询参数', table(r.params));
  section('请求体', form ? table(form) : code(body, language));
  section('字段说明', table(r.documentation?.body));
  if (address && method) {
    const parts = ['curl -X ' + quote(method) + ' ' + quote(address)];
    for (const h of headers)
      parts.push('-H ' + quote(h.key + ': ' + text(h.value)));
    if (form) {
      for (const f of form)
        parts.push(
          (f.isFile ? '-F ' : '--form-string ') +
            quote(f.key + '=' + (f.isFile ? '@/path/to/file' : text(f.value))),
        );
    } else if (body) parts.push('--data-raw ' + quote(body));
    section('请求示例', code(parts.join(' \\\n  '), 'bash'));
  }
  section('响应示例', responseExamples(r.responses));
  // 手写说明已经是 Markdown，保留原始表格、代码和换行。
  section('说明', r.description || '');
  return lines.join('\n\n');
}

// 使用原生折叠块，空行让 Markdown 阅读器继续识别内部表格与代码围栏。
// 标题是纯文本，避免示例名称里的标签改变折叠结构。
function responseExamples(responses: Request['responses']) {
  return Object.entries(responses ?? {})
    .sort((a, b) => (a[1].position ?? 0) - (b[1].position ?? 0))
    .map(([id, example], index) => {
      const label = [
        example.code,
        example.name?.trim() || example.status?.trim() || id,
      ]
        .filter(Boolean)
        .join(' · ')
        .replace(/[\r\n]+/g, ' ')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
      const value = text(example.body);
      return [
        (index === 0 ? '<details open>' : '<details>') +
          '\n<summary>' +
          label +
          '</summary>',
        example.description,
        table(example.headers),
        code(value, /^\s*[\[{]/.test(value) ? 'json' : ''),
        '</details>',
      ]
        .filter(Boolean)
        .join('\n\n');
    })
    .join('\n\n');
}

type DocumentFolder = {
  id: string;
  name: string;
  folders: DocumentFolder[];
  documents: {
    id: string;
    name: string;
    content: string;
  }[];
};

// 只投影指定修订中的公开内容。目录和标题由 JSON 表达，正文的标题、注释和
// 代码围栏均为文档内容，任何一段文本都不能改变目录边界。
export function exportDocumentTree(snapshot: Snapshot): string {
  const root = publicationDisplayRoot<Snapshot['folders'][number]>(snapshot);
  function visit(
    folder: Snapshot['folders'][number],
    depth: number,
    headers: Field[],
  ): DocumentFolder {
    const inherited = [...headers, ...(folder.headers ?? [])];
    return {
      id: folder.id,
      name: folder.name,
      folders: folder.folders.map((child) =>
        visit(child, depth + 1, inherited),
      ),
      documents: folder.requests.map((raw) => {
        const request = raw as unknown as Request;
        return {
          id: request.id,
          name: request.name,
          content: renderRequest(request, inherited, depth),
        };
      }),
    };
  }
  return JSON.stringify(visit(root, 1, []));
}
