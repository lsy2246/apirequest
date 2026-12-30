# API Request

A local API workbench for HTTP, GraphQL, WebSocket, API documentation, Mock services, automated tests and traffic capture.

- [Desktop setup and builds](desktop/README.md)
- [Mock workbench](docs/mock-workbench.md)
- [AI access through MCP](docs/workbench-mcp.md)
- [Change notes](docs/changes/README.md)
- [Third-party source and dependency notices](THIRD_PARTY_NOTICES.md)

## Local web development

Use Node.js 24 and the pnpm version pinned in `package.json`. Copy `.env.example` to `.env` and configure the local database before starting the backend. The workspace always uses a single user with automatic sign-in and defaults to loopback access. LAN test deployments can explicitly set `APIREQUEST_ALLOW_LAN_ACCESS=true` with matching private IPv4 hosts in the frontend and backend URLs. `APIREQUEST_WEB_ROOT` serves the built web client from the backend; `APIREQUEST_TLS_CERT` and `APIREQUEST_TLS_KEY` enable HTTPS on the same port.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm ci:prepare
pnpm --filter apirequest-backend run start:dev
pnpm --filter @apirequest/selfhost-web run dev
```

The web client uses the backend URL configured in the environment. The command-line runner requires an explicit server URL for remote resources. No public cloud server is selected automatically.

### LAN backend releases

See [工作台前端更新与旧资源保留](docs/workbench-updates.md) for the pre-switch asset staging command, upgrade checks and rollback.

Build the workspace first. For a release that ships `backend/dist/src` with a shared third-party dependency installation, stage the workspace packages into a fresh backend directory before archiving it.

```sh
node scripts/stage-workbench-runtime.mjs "$RELEASE/backend"
```

On the test host, install the backend dependencies and the runner's third-party dependencies. Keep `data`, `runner` and `js-sandbox` together under this release's `backend/dist/node_modules/@apirequest`. A runner symlink into a previous release makes Node resolve imports there. Exclude `@apirequest` when reusing the runner's third-party dependency links.

Before switching `current`, run the check with the service's Node executable and require a successful exit. It exercises the built automation worker against a loopback SSE fixture without writing any plans or reports.

```sh
node "$RELEASE/backend/scripts/check-workbench-runtime.mjs" "$RELEASE/backend"
```

The application uses API Request package names, data scopes and export metadata directly. This source does not add migration or fallback aliases for the previous project identifiers.

## Publication history and notifications

Apply the Prisma migrations before starting the updated Web backend. In **文档管理**, publish a selection or refresh a snapshot to record a revision. **历史记录** shows published content, compares any two revisions and lets the owner retry a failed notification. Repeating an unchanged refresh creates no event.

Open **设置 → 分享与通知** to manage sharing and notifications for each document. History is private by default. Enabling it exposes all retained published revisions to anyone with the link, including removed endpoints. Disabling it blocks further historical reads. Unpublishing removes those revisions.

Create Feishu or JSON channels under **设置 → 通知设置** and select recipients for each document. Events are `documentation.published` and `documentation.updated`. Use `X-APIRequest-Event-ID` to deduplicate retries. With a signing secret, verify `X-APIRequest-Signature` against `sha256=` plus the hex HMAC-SHA256 of `X-APIRequest-Timestamp`, a period and the raw JSON bytes. Notifications include the document link. A loopback link opens on the publishing device only.

The JSON `changes` tree shows moves at their destination, with `from` giving the original location. Moving a folder increments `summary.moved` once. Only independently changed children appear below it. Feishu cards show up to 15 APIs. When shared history is enabled, update notifications link to the comparison with the previous version.
