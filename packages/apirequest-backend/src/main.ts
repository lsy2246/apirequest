import { isMcpEndpoint } from './workbench-mcp/mcp-endpoint';
import { CapacityService } from './capacity/capacity.service';
import { PrismaService } from './prisma/prisma.service';
import {
  assertLocalWorkspaceRequest,
  getLocalWorkspaceConfig,
  LOCAL_WORKSPACE_UID,
} from './auth/local-workspace/policy';
import { NestFactory } from '@nestjs/core';
import { json, raw, type Request, type RequestHandler } from 'express';
import { AppModule } from './app.module';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { emitGQLSchemaFile } from './gql-schema';
import morgan from 'morgan';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import compression from 'compression';
import { activateWebAssets, retainedWebAssets, webAssetStore } from './workbench-assets';
import { createCaptureProxy } from './capture-proxy';

// The bare /mock route (with an optional trailing slash) opens the management UI.
function isMockEndpoint(path: string): boolean {
  return path.startsWith('/mock/') && path !== '/mock/';
}

function warnIfExampleSecrets(configService: ConfigService): void {
  if (
    configService.get('DATA_ENCRYPTION_KEY') ===
    'data encryption key with 32 char'
  ) {
    console.warn(
      '[SECURITY] DATA_ENCRYPTION_KEY is set to the example value from .env.example. Please change it.',
    );
  }

  try {
    const dbUrl = new URL(configService.get('DATABASE_URL') ?? '');
    if (decodeURIComponent(dbUrl.password) === 'testpass') {
      console.warn(
        '[SECURITY] DATABASE_URL uses the example database password. Please change it.',
      );
    }
  } catch {
    // Invalid or missing DATABASE_URL, nothing to check
  }
}

export async function bootstrap() {
  const tlsCert = process.env.APIREQUEST_TLS_CERT;
  const tlsKey = process.env.APIREQUEST_TLS_KEY;
  if (!!tlsCert !== !!tlsKey)
    throw new Error(
      'Configure both APIREQUEST_TLS_CERT and APIREQUEST_TLS_KEY',
    );
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...(tlsCert && tlsKey
      ? {
          httpsOptions: {
            cert: readFileSync(tlsCert),
            key: readFileSync(tlsKey),
          },
        }
      : {}),
  });

  const configService = app.get(ConfigService);
  const isProduction = configService.get('PRODUCTION') === 'true';

  console.log(`Running in production: ${isProduction}`);
  console.log(`Port: ${configService.get('PORT')}`);

  warnIfExampleSecrets(configService);

  const localWorkspace = getLocalWorkspaceConfig(configService);
  // JSON 地址在单站部署的 SPA 回退前交给公开文档控制器，沿用原有访问限制。
  app.use((req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      // 旧导出地址不能回退到工作台首页，否则同步方会误收 HTML。
      if (/^\/view\/[\w-]+\.md(?:\/[\w-]+)?\/?$/.test(req.path)) return _res.sendStatus(404);
      const match = /^\/view\/([\w-]+)\.json(?:\/([\w-]+))?\/?$/.exec(req.path);
      if (match) req.url = '/v1/published-docs/' + match[1] + '/' + (match[2] || 'latest') + '/export/json';
    }
    next();
  });
  // 固定单人工作区，所有会话和写操作使用同一份来源边界。
  app.use((req, res, next) => {
    try {
      const publicEndpoint =
        isMockEndpoint(req.path) ||
        req.path.startsWith('/v1/published-docs/');
      const needsOrigin =
        (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isMcpEndpoint(req.path)) ||
        req.path.startsWith('/v1/auth/');
      assertLocalWorkspaceRequest(
        req,
        localWorkspace,
        needsOrigin,
        publicEndpoint,
      );
      next();
    } catch {
      res
        .status(403)
        .json({ message: 'Local workspace request is not allowed' });
    }
  });
  app.enableCors({
    origin: localWorkspace.origins,
    exposedHeaders: ['Retry-After', 'X-Workbench-Detail-Batch-Size'],
  });
  // Forward raw bodies and event streams before JSON parsing and the SPA fallback.
  app.use(createCaptureProxy(configService.get<string>('APIREQUEST_CAPTURE_CONTROL_URL')));
  const capacity = app.get(CapacityService);
  app.use(
    '/mock',
    (req, res, next) => json({
      limit: `${capacity.current.mockBodyMiB}mb`,
      strict: false,
      verify: (request, _response, body) => {
        (request as any).rawBody = Buffer.from(body);
      },
    })(req, res, next),
  );

  const parseJson: RequestHandler = (
    req: Request & { rawBody?: Buffer; workbenchImportBytes?: number },
    res,
    next,
  ) => {
    const workspaceImport =
      /^\/v1\/workbench-mcp\/data\/workspace\/import\/?$/i.test(req.path);
    const automationRun = /^\/v1\/workbench-mcp\/automation\/runs\/?$/i.test(req.path);
    const limit = capacity.jsonBodyLimit(req.path);
    json({
      limit,
      verify: (_request, _response, body) => {
        if (req.path.startsWith('/mock/'))
          req.rawBody = Buffer.from(body);
        if (workspaceImport) req.workbenchImportBytes = body.length;
      },
    })(req, res, (error?: { type?: string }) => {
      if (automationRun && error?.type === 'entity.too.large') {
        res.status(413).json({ code: 'AUTOMATION_RUN_TOO_LARGE', limit });
        return;
      }
      next(error);
    });
  };
  app.use(parseJson);

  app.use(
    '/mock',
    (req, res, next) => raw({
      type: () => true,
      limit: `${capacity.current.mockBodyMiB}mb`,
      verify: (request, _response, body) => {
        (request as any).rawBody = Buffer.from(body);
      },
    })(req, res, next),
  );
  app.use(compression({
    level: 4,
    filter: (req, res) =>
      !isMockEndpoint(req.path) &&
      !/text\/event-stream|application\/x-ndjson/.test(String(res.getHeader('Content-Type') ?? '')) &&
      compression.filter(req, res),
  }));

  app.enableVersioning({
    type: VersioningType.URI,
  });
  const owner = await app.get(PrismaService).user.upsert({
    where: { uid: LOCAL_WORKSPACE_UID },
    update: { refreshToken: null },
    create: {
      uid: LOCAL_WORKSPACE_UID,
      displayName: '本地工作区',
      isAdmin: true,
    },
  });
  app.use((req, res, next) => {
    // Clear credentials issued by earlier versions of the local web app.
    if (
      !isMockEndpoint(req.path) &&
      /(?:^|;\s*)(?:access_token|refresh_token)=/.test(req.headers.cookie ?? '')
    ) {
      res.clearCookie('access_token');
      res.clearCookie('refresh_token');
    }
    if (
      !isMockEndpoint(req.path) &&
      !req.path.startsWith('/v1/published-docs/') &&
      !isMcpEndpoint(req.path) &&
      !req.headers.authorization
    ) {
      const localRequest = req as Request & {
        localWorkspaceAuthenticated?: boolean;
        user?: typeof owner;
      };
      localRequest.localWorkspaceAuthenticated = true;
      localRequest.user = owner;
    }
    next();
  });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );

  // Optional single-origin web deployment, sharing the API's network boundary.
  const webRoot = configService.get<string>('APIREQUEST_WEB_ROOT');
  if (webRoot) {
    // 进程始终使用启动时的资源目录，避免切换 current 后混用两次发布的文件。
    const root = realpathSync(webRoot);
    const store = webAssetStore(root, configService.get<string>('APIREQUEST_WEB_ASSET_STORE'));
    if (store) {
      const timer = activateWebAssets(root, store);
      app.getHttpServer().once('close', () => clearInterval(timer));
    }
    app.use((req, res, next) => {
      if (!['GET', 'HEAD'].includes(req.method) || req.headers.range)
        return next();
      const asset = /^\/assets\/([a-zA-Z0-9_.-]+)\.(js|css|wasm)$/.exec(req.path);
      if (!asset) return next();
      const encoding = req.acceptsEncodings('br') || req.acceptsEncodings('gzip');
      res.vary('Accept-Encoding');
      if (!encoding) return next();
      const file = resolve(root, 'assets', asset[1] + '.' + asset[2] +
        (encoding === 'br' ? '.br' : '.gz'));
      if (!existsSync(file)) return next();
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.type(asset[2]);
      res.sendFile(file, (error) => {
        if (error) next(error);
      });
    });
    app.useStaticAssets(root, {
      setHeaders: (res, file) => {
        res.setHeader('Cache-Control', file.startsWith(resolve(root, 'assets') + '/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache');
      },
    });
    // 当前版本优先，旧哈希的请求回退到保留目录，绝不回退到 SPA 的 HTML。
    if (store) app.use(retainedWebAssets(store));
    app.use((req, res, next) => {
      const apiPath = isMcpEndpoint(req.path) || isMockEndpoint(req.path) || /^\/(v1|graphql|health|assets)(\/|$)/.test(req.path);
      if (req.method === 'GET' && !apiPath && req.accepts('html'))
        return res.set('Cache-Control', 'no-cache').sendFile(resolve(root, 'index.html'));
      next();
    });
  }

  app.use(morgan(':remote-addr :method :url :status - :response-time ms'));

  await app.listen(configService.get('PORT') || 3170, localWorkspace.bindHost);

  return app;
}

async function startServer() {
  const app = await bootstrap();
  // Graceful shutdown
  process.on('SIGTERM', async () => {
    console.info('SIGTERM signal received, initiating graceful shutdown...');
    await app.close();
    console.info('Application closed successfully');
    process.exit(0);
  });
}

// 桌面子进程需要等待启动完成，并由应用退出流程负责关闭服务。
if (require.main === module) {
  if (process.env.GENERATE_GQL_SCHEMA) emitGQLSchemaFile();
  else void startServer();
}
