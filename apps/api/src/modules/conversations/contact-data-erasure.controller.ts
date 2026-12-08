// SPDX-License-Identifier: AGPL-3.0-only
import { Controller, Delete, HttpCode, HttpStatus, Param } from '@nestjs/common';

import { AppError } from '../../common/errors';
import { asWorkspaceId } from '../../db/ids';
import { CurrentPrincipal, RequireRole, SessionOnly, type Principal } from '../auth';
import { ContactDataErasureService } from './contact-data-erasure.service';

/** Workspace administrators can fulfill a visitor's erasure request. */
@RequireRole('admin')
@Controller('v1/workspaces/:workspaceId/contacts')
export class ContactDataErasureController {
  constructor(private readonly erasure: ContactDataErasureService) {}

  @SessionOnly()
  @Delete(':contactId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async erase(
    @CurrentPrincipal() principal: Principal,
    @Param('contactId') contactId: string,
  ): Promise<void> {
    const workspaceId = principal.workspace?.id;
    if (workspaceId === undefined) throw new AppError('not_found');
    await this.erasure.erase(asWorkspaceId(workspaceId), principal.userId, contactId);
  }
}
