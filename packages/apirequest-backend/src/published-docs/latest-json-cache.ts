// 单进程内只保存最新公开 JSON。字符串按每个 UTF-16 码元两字节估算上限。
export class LatestJSONCache {
  private readonly bodies = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string>>();
  private bytes = 0;

  constructor(private readonly limit = 64 * 1024 * 1024) {}

  remove(slug: string) {
    this.pending.delete(slug);
    const body = this.bodies.get(slug);
    if (body !== undefined) {
      this.bytes -= body.length * 2;
      this.bodies.delete(slug);
    }
  }

  put(slug: string, body: string) {
    this.remove(slug);
    const size = body.length * 2;
    if (size > this.limit) return;
    while (this.bytes + size > this.limit)
      this.remove(this.bodies.keys().next().value);
    this.bodies.set(slug, body);
    this.bytes += size;
  }

  rename(from: string, to: string) {
    const body = this.bodies.get(from);
    this.remove(from);
    if (body !== undefined) this.put(to, body);
    else this.remove(to);
  }

  async read(slug: string, load: () => Promise<string>): Promise<string> {
    const body = this.bodies.get(slug);
    if (body !== undefined) {
      this.bodies.delete(slug);
      this.bodies.set(slug, body);
      return body;
    }
    const pending = this.pending.get(slug);
    if (pending) return pending;
    const request = load();
    this.pending.set(slug, request);
    try {
      const loaded = await request;
      // 读取期间可能已重新发布、改名或撤销，旧请求不能覆盖提交后的状态。
      if (this.pending.get(slug) === request) this.put(slug, loaded);
      return loaded;
    } finally {
      if (this.pending.get(slug) === request) this.pending.delete(slug);
    }
  }
}
