// SPDX-License-Identifier: AGPL-3.0-only
import { Module } from '@nestjs/common';

import { APP_CONFIG, type AppConfig } from '../../common/config';
import { SecretBox } from '../../common/crypto';
import { AuditModule } from '../audit';
import { AuthModule } from '../auth';
import {
  EnterpriseAuthAdminController,
  FederatedLoginController,
  ScimUsersController,
} from './enterprise-auth.controller';
import { EnterpriseAuthRepository } from './enterprise-auth.repository';
import { EnterpriseAuthService } from './enterprise-auth.service';

@Module({
  imports: [AuditModule, AuthModule],
  controllers: [EnterpriseAuthAdminController, FederatedLoginController, ScimUsersController],
  providers: [
    EnterpriseAuthRepository,
    EnterpriseAuthService,
    {
      provide: SecretBox,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => new SecretBox(config.encryptionKeys),
    },
  ],
  exports: [EnterpriseAuthService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest module
export class EnterpriseAuthModule {}
