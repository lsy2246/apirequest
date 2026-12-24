import {
  assertLocalWorkspaceRequest,
  getLocalWorkspaceConfig,
  LOCAL_WORKSPACE_UID,
} from './auth/local-workspace/policy';
import { CapacityModule } from './capacity/capacity.module';
import { WorkbenchMcpModule } from './workbench-mcp/mcp.module';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { UserModule } from './user/user.module';
import { PrismaService } from './prisma/prisma.service';
import { GQLComplexityPlugin } from './plugins/GQLComplexityPlugin';
import { AuthModule } from './auth/auth.module';
import { UserSettingsModule } from './user-settings/user-settings.module';
import { UserEnvironmentsModule } from './user-environment/user-environments.module';
import { UserRequestModule } from './user-request/user-request.module';
import { UserHistoryModule } from './user-history/user-history.module';
import { UserCollectionModule } from './user-collection/user-collection.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { InfraConfigModule } from './infra-config/infra-config.module';
import { loadInfraConfiguration } from './infra-config/helper';
import { ScheduleModule } from '@nestjs/schedule';
import { HealthModule } from './health/health.module';
import { AccessTokenModule } from './access-token/access-token.module';
import { UserLastActiveOnInterceptor } from './interceptors/user-last-active-on.interceptor';
import { PrismaModule } from './prisma/prisma.module';
import { PubSubModule } from './pubsub/pubsub.module';
import { SortModule } from './orchestration/sort/sort.module';
import { MockServerModule } from './mock-server/mock-server.module';
import { PublishedDocsModule } from './published-docs/published-docs.module';

import { scriptPool } from './workbench-mcp/script-execution';
import { mockScriptPool } from './mock-server/mock-actions';

@Module({
  imports: [
    WorkbenchMcpModule,
    ConfigModule.forRoot({
      isGlobal: true,
      load: [async () => loadInfraConfiguration()],
    }),
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      inject: [ConfigService, PrismaService],
      useFactory: async (configService: ConfigService, prisma: PrismaService) => {
        return {
          buildSchemaOptions: {
            numberScalarMode: 'integer',
          },
          playground: configService.get('PRODUCTION') !== 'true',
          autoSchemaFile: true,
          installSubscriptionHandlers: true,
          subscriptions: {
            'graphql-ws': {
              path: '/graphql',
              onConnect: async (context: any) => {
                const request = context.extra.request;
                const local = getLocalWorkspaceConfig(configService);
                assertLocalWorkspaceRequest(request, local);
                const headers = { ...request.headers };
                if (context.connectionParams?.authorization) {
                  headers.authorization =
                    context.connectionParams.authorization;
                }
                context.extra.authRequest = headers.authorization
                  ? { headers }
                  : {
                      headers,
                      localWorkspaceAuthenticated: true,
                      user: await prisma.user.findUniqueOrThrow({
                        where: { uid: LOCAL_WORKSPACE_UID },
                      }),
                    };
              },
            },
          },
          context: ({ req, res, extra }: any) => ({
            req: req ?? extra?.authRequest,
            res,
          }),
        };
      },
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) => [
        {
          ttl: +configService.get('INFRA.RATE_LIMIT_TTL'),
          limit: +configService.get('INFRA.RATE_LIMIT_MAX'),
        },
      ],
    }),
    PrismaModule,
    CapacityModule,
    PubSubModule,
    UserModule,
    AuthModule,
    UserSettingsModule,
    UserEnvironmentsModule,
    UserHistoryModule,
    UserRequestModule,
    UserCollectionModule,
    InfraConfigModule,
    ScheduleModule.forRoot(),
    HealthModule,
    AccessTokenModule,
    SortModule,
    MockServerModule,
    PublishedDocsModule,
  ],
  providers: [
    GQLComplexityPlugin,
    { provide: 'APP_INTERCEPTOR', useClass: UserLastActiveOnInterceptor },
  ],
  controllers: [AppController],
})
export class AppModule {
  onApplicationBootstrap() {
    scriptPool.warm();
    mockScriptPool.warm();
  }

  async onModuleDestroy() {
    await Promise.all([scriptPool.close(), mockScriptPool.close()]);
  }
}
