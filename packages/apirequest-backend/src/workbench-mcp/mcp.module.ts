import { DataTables } from '../data-tables/service';
import { RetentionService } from './retention.service';
import { WorkbenchExecutor } from './workbench-executor';
import { PublicationNotifications } from './publication-notifications';
import { SiteSettingsModule } from 'src/site-settings/site-settings.module';
import { Module } from '@nestjs/common';
import { UserCollectionModule } from 'src/user-collection/user-collection.module';
import { UserRequestModule } from 'src/user-request/user-request.module';
import { UserEnvironmentsModule } from 'src/user-environment/user-environments.module';
import { MockServerModule } from 'src/mock-server/mock-server.module';
import { PublishedDocsModule } from 'src/published-docs/published-docs.module';
import { McpDomainService } from './domain.service';
import { WorkbenchMcpService } from './mcp.service';
import { WorkbenchAutomationService } from './automation.service';
import { WorkbenchCloudSync } from './workbench-cloud-sync';
import { WorkbenchLoadTests } from './workbench-load-tests';
import { WorkbenchSockets } from './workbench-sockets';
import { McpHttpController } from './mcp-http.controller';
import { WorkbenchMcpController } from './mcp.controller';
import { WorkbenchDataSyncService } from './data-sync.service';
import { WorkspaceIndexService } from './workspace-index.service';
import { AutomationWebhookService } from './automation-webhook.service';
import { WorkbenchRequestCasesService } from './request-cases.service';
import { UserHistoryModule } from 'src/user-history/user-history.module';
import { McpResourcesService } from './mcp-resources.service';
@Module({
  imports: [
    SiteSettingsModule,
    UserCollectionModule,
    UserRequestModule,
    UserEnvironmentsModule,
    MockServerModule,
    PublishedDocsModule,
    UserHistoryModule,
  ],
  providers: [
    DataTables,
    RetentionService,
    { provide:'WORKBENCH_EXECUTOR', useClass: WorkbenchExecutor },
    WorkbenchSockets,
    WorkbenchLoadTests,
    WorkbenchCloudSync,
    WorkspaceIndexService,
    WorkbenchDataSyncService,
    McpDomainService,
    WorkbenchMcpService,
    WorkbenchAutomationService,
    AutomationWebhookService,
    PublicationNotifications,
    WorkbenchRequestCasesService,
    McpResourcesService,
  ],
  controllers: [WorkbenchMcpController, McpHttpController],
})
export class WorkbenchMcpModule {}
