// SPDX-License-Identifier: AGPL-3.0-only
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import type { NodeResponse } from '@nestjs/platform-node';
import { FileInterceptor } from '@nestjs/platform-node/multer/index.js';

import { RateLimit } from '../../common/security/rate-limit';
import { Public } from '../auth';
import { CustomerUploadsService, type UploadedCustomerFile } from '../conversations';
import { CurrentVisitor } from './current-visitor.decorator';
import type { CurrentVisitorData } from './widget-rate-limits';
import { WidgetService } from './widget.service';

interface MultipartUpload {
  buffer: Buffer;
  originalname: string;
}

function disposition(filename: string): string {
  const fallback = filename.replace(/[\r\n"\\]/g, '_').slice(0, 120) || 'attachment';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

@Public()
@Controller('widget/v1/conversations/:conversationId/uploads')
export class WidgetUploadsController {
  constructor(
    private readonly widget: WidgetService,
    private readonly uploads: CustomerUploadsService,
  ) {}

  @Get()
  list(
    @CurrentVisitor() visitor: CurrentVisitorData,
    @Param('conversationId') conversationId: string,
  ) {
    return this.uploads.listForVisitor(visitor, conversationId);
  }

  @Post()
  @RateLimit('visitorMessage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } }))
  async upload(
    @CurrentVisitor() visitor: CurrentVisitorData,
    @Param('conversationId') conversationId: string,
    @UploadedFile() file: MultipartUpload | undefined,
    @Body() body: { consent?: unknown } | undefined,
  ) {
    await this.widget.ownConversation(visitor, conversationId);
    const uploaded: UploadedCustomerFile | undefined =
      file === undefined ? undefined : { buffer: file.buffer, filename: file.originalname };
    return this.uploads.upload(
      visitor,
      conversationId,
      uploaded,
      body?.consent === true || body?.consent === 'true',
    );
  }

  @Get(':uploadId')
  async download(
    @CurrentVisitor() visitor: CurrentVisitorData,
    @Param('conversationId') conversationId: string,
    @Param('uploadId') uploadId: string,
    @Res() response: NodeResponse,
  ): Promise<void> {
    const file = await this.uploads.downloadForVisitor(visitor, conversationId, uploadId);
    response.statusCode = 200;
    response.setHeader('Content-Type', file.row.mime_type);
    response.setHeader('Content-Disposition', disposition(file.row.filename));
    response.setHeader('Content-Length', file.row.size_bytes);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    file.stream.on('error', () => response.destroy());
    file.stream.pipe(response);
  }

  @Delete(':uploadId')
  async remove(
    @CurrentVisitor() visitor: CurrentVisitorData,
    @Param('conversationId') conversationId: string,
    @Param('uploadId') uploadId: string,
  ): Promise<void> {
    await this.uploads.deleteForVisitor(visitor, conversationId, uploadId);
  }
}
