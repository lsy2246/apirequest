import { InfraConfigModule } from 'src/infra-config/infra-config.module';
import { UserHistoryModule } from 'src/user-history/user-history.module';
import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { UserModule } from 'src/user/user.module';
import { UserCollectionModule } from 'src/user-collection/user-collection.module';
import { LocalWorkspaceController } from './local-workspace/local-workspace.controller';
import { LocalWorkspaceService } from './local-workspace/local-workspace.service';
import { JwtStrategy } from './strategies/jwt.strategy';

@Module({
  imports: [
    UserModule,
    UserHistoryModule,
    InfraConfigModule,
    UserCollectionModule,
    PassportModule,
  ],
  controllers: [LocalWorkspaceController],
  providers: [LocalWorkspaceService, JwtStrategy],
})
export class AuthModule {}
