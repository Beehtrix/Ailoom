// SPDX-License-Identifier: AGPL-3.0-only
import { Inject } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import { FILE_STORAGE, type FileStorage } from '../../common/storage';
import { type JobHandler, JobProcessor } from '../../jobs';
import { CONVERSATION_RETENTION_JOB } from './conversation-retention.job';
import { ConversationsRepository } from './conversations.repository';

interface Payload {
  olderThanDays: number;
}

/** Hard-deletes conversations older than the cutoff, idempotently. */
@JobProcessor(CONVERSATION_RETENTION_JOB)
export class ConversationRetentionProcessor implements JobHandler<Payload> {
  constructor(
    private readonly conversations: ConversationsRepository,
    private readonly logger: PinoLogger,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {
    this.logger.setContext(ConversationRetentionProcessor.name);
  }

  async handle(payload: Payload): Promise<void> {
    const cutoff = new Date(Date.now() - payload.olderThanDays * 86_400_000);
    let uploadBatch: { fileId: string; storageKey: string }[];
    do {
      uploadBatch = await this.conversations.expiredConversationUploadBatch(cutoff);
      for (const upload of uploadBatch) await this.storage.delete(upload.storageKey);
      await this.conversations.deleteFileRows(uploadBatch.map((upload) => upload.fileId));
    } while (uploadBatch.length > 0);
    const deleted = await this.conversations.deleteOlderThan(cutoff);
    this.logger.info({ olderThanDays: payload.olderThanDays, deleted }, 'conversations retained');
  }
}
