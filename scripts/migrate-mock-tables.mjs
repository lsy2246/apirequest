// 默认只读预检。停写后可指定备份路径，只有显式选择 --no-backup 才跳过备份。
import { randomUUID, createHash } from "node:crypto"
import { Script } from "node:vm"
import { createRequire } from "node:module"
import { writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { tableCommand } from "../packages/apirequest-data/src/tables/engine.js"

const marker =
  /^\/\/[ \t]*@mock-state(?:[ \t]+([a-zA-Z0-9_-]{1,48}))?[ \t]*(?:\r?\n|$)/
const nameFor = (server, key) =>
  "lab_" +
  key
    .replace(/^@shared:/, "")
    .replace(/[^a-zA-Z0-9]/g, "_")
    .slice(0, 40) +
  "_" +
  createHash("sha256")
    .update(server + "|" + key)
    .digest("hex")
    .slice(0, 10)
export function convertScript(code, table, resource, notices) {
  const body = code.replace(marker, "")
  const head =
    "const records=db.table(" + JSON.stringify(table) + "), scope=db.scope();\n"
  if (resource) {
    // 只识别本次核对过的素材和任务脚本。未知写法停止迁移，不猜测业务行为。
    const converted = body
      .replace("const s=request.state,now=", "const now=")
      .replace("if(Object.keys(s).length>=512)delete s[Object.keys(s)[0]];", "")
      .replace(
        /s\[id\]=\{at:now,group,polls:0,fail:([^;]+)\};/,
        "await records.insert({scope,externalId:id,at:now,group,polls:0,fail:$1});"
      )
      .replace(
        "const record=s[id],",
        "const record=await records.findOne({scope,externalId:id}),"
      )
      .replace(
        "delete s[id];",
        "await records.delete(record.id,{ifVersion:record.version});"
      )
      .replace(
        "if(record.polls++===0||record.fail){",
        'await records.increment(record.id,"polls");\n if(record.polls++===0||record.fail){'
      )
      .replaceAll("state:s,", "")
    if (
      /request\.state|\bs\[|\bstate:s|Object.keys\(s\)/.test(converted) ||
      !converted.includes("await records.")
    )
      throw Error("不能安全转换资源规则")
    return head + converted
  }
  const script = body.replaceAll("request.state", "saved")
  if (script === body) throw Error("未识别的旧脚本")
  return (
    head +
    [
      'const row=await records.findOne({scope,kind:"current"});',
      "const saved=row?.value??{};",
      "const result=(()=>{",
      script,
      "})();",
      'if(result && Object.hasOwn(result,"state")){',
      " const value=result.state;",
      " if(row)await records.update(row.id,{value},{ifVersion:row.version});",
      ' else await records.insert({scope,kind:"current",value});',
      " delete result.state;",
      "}",
      ...(notices
        ? [
            "// 仅存消息正文，不复制请求头或 URL。",
            'await records.insert({scope,kind:"message",body:request.body});',
          ]
        : []),
      "return result;",
    ].join("\n")
  )
}
export function plan(server, runtime = []) {
  const config = structuredClone(server.ruleSet)
  const tables = new Map()
  let scripts = 0
  for (const rule of config.rules)
    for (const step of rule.steps) {
      const src = step.script?.code
      const match = step.action === "script" && marker.exec(src)
      if (!match) {
        if (step.action === "script" && /^\s*\/\/[ \t]*@mock-state\b/.test(src))
          throw Error(
            "无法转换 Mock 状态标记，请检查服务 " +
              server.id +
              " 规则 " +
              rule.id
          )
        continue
      }
      const key = match[1] ? "@shared:" + match[1] : rule.id
      const resource = /^(video|material)-/.test(match[1])
      const notices = match[1] === "feishu-notices"
      if (!tables.has(key)) {
        const fields = resource
          ? {
              scope: "text",
              externalId: "text",
              at: "integer",
              group: "text",
              polls: "integer",
              fail: "boolean",
            }
          : {
              scope: "text",
              kind: "text",
              value: "json",
              ...(notices ? { body: "json" } : {}),
            }
        const meta = {
          code: nameFor(server.id, key),
          name: notices ? "飞书收件箱" : match[1] || rule.name || rule.id,
          folder: server.name,
          ttlHours: resource ? 24 : 0,
          fields: Object.entries(fields).map(([name, type]) => ({
            name,
            type,
          })),
        }
        tables.set(key, { id: randomUUID(), meta, rows: [], resource })
      }
      const t = tables.get(key)
      step.script.code = convertScript(src, t.meta.code, resource, notices)
      // 只编译语法，不在迁移进程中执行来自工作台的代码。
      new Script("(async function(request,db){\n" + step.script.code + "\n})")
      scripts++
    }
  for (const row of runtime) {
    const split = row.key.indexOf("|")
    const t = tables.get(split < 0 ? row.key : row.key.slice(0, split))
    if (!t) throw Error("存在未归属的旧状态，需先核对")
    const scope = split < 0 ? "" : row.key.slice(split + 1)
    const value = JSON.parse(row.state)
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error("旧状态格式异常")
    if (t.resource) {
      for (const [externalId, record] of Object.entries(value)) {
        if (!Number.isSafeInteger(record?.at))
          throw Error("资源创建时间缺失，不能确定过期时间")
        t.rows.push({ ...record, scope, externalId })
      }
    } else t.rows.push({ scope, kind: "current", value })
  }
  for (const t of tables.values()) {
    const state = {
      meta: {},
      rows: [],
      changes: [],
      files: [],
      dirty: new Set(),
    }
    tableCommand(state, { op: "create", meta: t.meta }, Date.now(), randomUUID)
    for (const data of t.rows) {
      const now = t.resource ? data.at : Date.now()
      tableCommand(state, { op: "insert", data }, now, randomUUID, "migration")
    }
    t.rows = state.rows
  }
  if (scripts) config.revision++
  return { config, scripts, tables: [...tables.values()] }
}
async function main() {
  const require = createRequire(
    new URL("../packages/apirequest-backend/package.json", import.meta.url)
  )
  const { Client } = require("pg")
  const apply = process.argv[2] === "--apply"
  const skipBackup = apply && process.argv[3] === "--no-backup"
  if (
    !process.env.DATABASE_URL ||
    !process.env.WORKSPACE_UID ||
    (apply && !process.argv[3])
  )
    throw Error("必须指定工作台、数据库，写入时需指定备份路径或 --no-backup")
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query(
      apply ? "BEGIN" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
    )
    const hasTables = (
      await client.query(
        `SELECT to_regclass('"DataTable"') IS NOT NULL AS present`
      )
    ).rows[0].present
    const servers = (
      await client.query(
        'SELECT id,name,"ruleSet","configVersion" FROM "MockServer" WHERE "workspaceID"=$1 AND "deletedAt" IS NULL AND "ruleSet" IS NOT NULL ORDER BY id' +
          (apply ? " FOR UPDATE" : ""),
        [process.env.WORKSPACE_UID]
      )
    ).rows
    const backup = [],
      updates = []
    for (const server of servers) {
      const old = (
        await client.query(
          'SELECT * FROM "MockRuntime" WHERE "mockServerID"=$1 AND kind=\'hit\' AND state IS NOT NULL' +
            (apply ? " FOR UPDATE" : ""),
          [server.id]
        )
      ).rows
      const migration = plan(server, old)
      if (!migration.scripts) continue
      if (!skipBackup)
        backup.push({
          server,
          old,
          tableIds: migration.tables.map((t) => t.id),
        })
      updates.push({ server, ...migration })
      console.log({
        server: server.id,
        scripts: migration.scripts,
        old: old.length,
        tables: migration.tables.length,
        rows: migration.tables.reduce((n, t) => n + t.rows.length, 0),
      })
    }
    if (!apply || !updates.length) {
      await client.query("ROLLBACK")
      return
    }
    if (!skipBackup)
      await writeFile(process.argv[3], JSON.stringify(backup), {
        mode: 0o600,
        flag: "wx",
        flush: true,
      })
    for (const { server, config, tables } of updates) {
      // 已发布版本可能尚未创建 DataTable。暂存转换结果，在新版数据库迁移中原子安装。
      if (!hasTables) {
        const result = await client.query(
          `INSERT INTO "WorkbenchConfig" (id,"ownerUid",kind,value,"updatedOn")
          VALUES ($1,$2,'mock-table-upgrade',$3,now()) ON CONFLICT (id) DO UPDATE SET
          value=excluded.value,"updatedOn"=now() WHERE "WorkbenchConfig".kind='mock-table-upgrade'
          AND "WorkbenchConfig"."ownerUid"=excluded."ownerUid"`,
          [
            "mock-table-upgrade:" + server.id,
            process.env.WORKSPACE_UID,
            JSON.stringify({
              id: server.id,
              version: server.configVersion,
              config,
              tables,
            }),
          ]
        )
        if (!result.rowCount) throw Error("升级暂存记录冲突")
        console.log("已暂存，保持停写并执行 prisma migrate deploy", server.id)
        continue
      }
      for (const t of tables) {
        await client.query(
          'INSERT INTO "DataTable"(id,owner,code,meta) VALUES($1,$2,$3,$4)',
          [t.id, process.env.WORKSPACE_UID, t.meta.code, t.meta]
        )
        for (const row of t.rows)
          await client.query(
            'INSERT INTO "DataRow"("tableId",id,value,expires) VALUES($1,$2,$3,$4)',
            [t.id, row.id, row, row.expiresAt]
          )
      }
      await client.query(
        'UPDATE "MockServer" SET "ruleSet"=$1,"configVersion"=gen_random_uuid() WHERE id=$2',
        [config, server.id]
      )
      await client.query(
        'UPDATE "MockRuntime" SET state=NULL WHERE "mockServerID"=$1 AND kind=\'hit\' AND state IS NOT NULL',
        [server.id]
      )
    }
    await client.query("COMMIT")
  } catch (e) {
    await client.query("ROLLBACK")
    throw e
  } finally {
    await client.end()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main()
