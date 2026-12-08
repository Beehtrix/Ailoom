// SPDX-License-Identifier: AGPL-3.0-only
import { basename } from 'node:path';
import { Readable } from 'node:stream';

import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { CustomerUpload } from '@app/shared';

import { APP_CONFIG, type AppConfig } from '../../common/config';
import { AppError } from '../../common/errors';
import {
  ClamAvScanner,
  FILE_STORAGE,
  IMAGE_TEXT_EXTRACTOR,
  MalwareDetectedError,
  newStorageKey,
  type FileStorage,
  type ImageTextExtractor,
} from '../../common/storage';
import {
  detectCustomerUploadType,
  type CustomerUploadType,
} from '../../common/storage/detect-file-type';
import { asWorkspaceId } from '../../db/ids';
import { extractDocx, extractHtml, extractPdf, extractPlain } from '../knowledge';
import { notifyWorkspace } from '../realtime';
import {
  CustomerUploadsRepository,
  type CustomerUploadConversation,
  type CustomerUploadRow,
} from './customer-uploads.repository';

export interface CustomerUploadVisitor {
  claims: { workspaceId: string; botId: string; contactId: string };
  bot: { allowAttachments: boolean };
}

export interface UploadedCustomerFile {
  buffer: Buffer;
  filename: string;
}

export interface DownloadableCustomerUpload {
  row: CustomerUploadRow;
  stream: Readable;
}

const MIME_TYPES: Record<CustomerUploadType, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html',
  markdown: 'text/markdown',
  text: 'text/plain',
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};
const EXTRACTED_PREVIEW_MAX = 4_000;
const PDF_PAGE_MAX = 20;
const UPLOAD_RETENTION_DAYS = 30;
const IMAGE_TYPES = new Set<CustomerUploadType>(['png', 'jpeg', 'webp', 'gif']);

/** Malware scanned, separate-from-knowledge visitor attachments and their scoped access checks. */
@Injectable()
export class CustomerUploadsService {
  constructor(
    private readonly ds: DataSource,
    private readonly repository: CustomerUploadsRepository,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly scanner: ClamAvScanner,
    @Inject(IMAGE_TEXT_EXTRACTOR) private readonly imageText: ImageTextExtractor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async upload(
    visitor: CustomerUploadVisitor,
    conversationId: string,
    file: UploadedCustomerFile | undefined,
    consent: unknown,
  ): Promise<CustomerUpload & { previewText: string | null }> {
    if (!visitor.bot.allowAttachments) throw new AppError('forbidden');
    if (file === undefined) {
      throw new AppError('validation_failed', {
        details: [{ path: 'file', message: 'Attach one file.' }],
      });
    }
    if (consent !== true) throw new AppError('forbidden');
    const maxBytes = this.config.customerUploadMaxMb * 1024 * 1024;
    if (file.buffer.length === 0 || file.buffer.length > maxBytes) {
      throw new AppError('payload_too_large', {
        message: 'This attachment is empty or larger than the configured limit.',
      });
    }
    const kind = detectCustomerUploadType(file.buffer, file.filename);
    if (kind === null) throw new AppError('unsupported_file_type');
    if (
      !(await this.repository.conversationBelongsTo(
        visitor.claims.workspaceId,
        visitor.claims.botId,
        visitor.claims.contactId,
        conversationId,
      ))
    ) {
      throw new AppError('not_found');
    }

    await this.scan(file.buffer);
    const previewText = await this.preview(file.buffer, kind);
    const filename = safeFilename(file.filename);
    return this.storeFile(
      {
        workspaceId: visitor.claims.workspaceId,
        bot_id: visitor.claims.botId,
        contact_id: visitor.claims.contactId,
        conversationId,
        sensitiveConsent: true,
      },
      filename,
      MIME_TYPES[kind],
      file.buffer,
      previewText,
      'visitor',
      null,
    );
  }

  async uploadForAgent(
    workspaceId: string,
    conversationId: string,
    userId: string,
    file: UploadedCustomerFile | undefined,
  ): Promise<CustomerUpload> {
    if (file === undefined) {
      throw new AppError('validation_failed', {
        details: [{ path: 'file', message: 'Attach one file.' }],
      });
    }
    const maxBytes = this.config.customerUploadMaxMb * 1024 * 1024;
    if (file.buffer.length === 0 || file.buffer.length > maxBytes) {
      throw new AppError('payload_too_large', {
        message: 'This attachment is empty or larger than the configured limit.',
      });
    }
    const kind = detectCustomerUploadType(file.buffer, file.filename);
    if (kind === null) throw new AppError('unsupported_file_type');
    const owner = await this.repository.conversationOwner(workspaceId, conversationId);
    if (owner === null) throw new AppError('not_found');

    await this.scan(file.buffer);
    return this.storeFile(
      { workspaceId, ...owner, conversationId, sensitiveConsent: false },
      safeFilename(file.filename),
      MIME_TYPES[kind],
      file.buffer,
      null,
      'agent',
      userId,
    );
  }

  async listForStaff(workspaceId: string, conversationId: string): Promise<CustomerUpload[]> {
    const rows = await this.repository.listForConversation(workspaceId, conversationId);
    return rows.map((row) => this.toDto(row));
  }

  async listForVisitor(
    visitor: CustomerUploadVisitor,
    conversationId: string,
  ): Promise<CustomerUpload[]> {
    await this.requireOwnedConversation(visitor, conversationId);
    return this.listForStaff(visitor.claims.workspaceId, conversationId);
  }

  async downloadForVisitor(
    visitor: CustomerUploadVisitor,
    conversationId: string,
    uploadId: string,
  ): Promise<DownloadableCustomerUpload> {
    await this.requireOwnedConversation(visitor, conversationId);
    const row = await this.repository.findForVisitor(
      visitor.claims.workspaceId,
      visitor.claims.botId,
      visitor.claims.contactId,
      conversationId,
      uploadId,
    );
    if (row === null) throw new AppError('not_found');
    return { row, stream: await this.storage.get(row.storage_key) };
  }

  async downloadForStaff(
    workspaceId: string,
    conversationId: string,
    uploadId: string,
  ): Promise<DownloadableCustomerUpload> {
    const row = await this.repository.findForStaff(workspaceId, conversationId, uploadId);
    if (row === null) throw new AppError('not_found');
    return { row, stream: await this.storage.get(row.storage_key) };
  }

  async deleteForVisitor(
    visitor: CustomerUploadVisitor,
    conversationId: string,
    uploadId: string,
  ): Promise<void> {
    await this.requireOwnedConversation(visitor, conversationId);
    const row = await this.repository.findForVisitor(
      visitor.claims.workspaceId,
      visitor.claims.botId,
      visitor.claims.contactId,
      conversationId,
      uploadId,
    );
    if (row?.uploader_type !== 'visitor') throw new AppError('not_found');
    await this.storage.delete(row.storage_key);
    if (!(await this.repository.delete(visitor.claims.workspaceId, conversationId, uploadId))) {
      throw new AppError('not_found');
    }
  }

  async deleteExpired(): Promise<number> {
    let deleted = 0;
    for (;;) {
      const batch = await this.repository.expiredBatch();
      if (batch.length === 0) return deleted;
      for (const row of batch) await this.storage.delete(row.storage_key);
      await this.repository.deleteFiles(batch.map((row) => row.id));
      deleted += batch.length;
    }
  }

  private async requireOwnedConversation(
    visitor: CustomerUploadVisitor,
    conversationId: string,
  ): Promise<void> {
    if (
      !(await this.repository.conversationBelongsTo(
        visitor.claims.workspaceId,
        visitor.claims.botId,
        visitor.claims.contactId,
        conversationId,
      ))
    ) {
      throw new AppError('not_found');
    }
  }

  private async preview(bytes: Buffer, kind: CustomerUploadType): Promise<string | null> {
    try {
      let text: string;
      if (kind === 'pdf') {
        const extracted = await extractPdf(bytes, {
          maxPages: PDF_PAGE_MAX,
          rejectPageOverflow: true,
        });
        if (extracted.warnings.includes('truncated')) {
          throw new AppError('validation_failed', {
            message: `PDFs may contain at most ${String(PDF_PAGE_MAX)} pages.`,
          });
        }
        text = extracted.markdown;
      } else if (kind === 'docx') {
        text = (await extractDocx(bytes)).markdown;
      } else if (kind === 'html') {
        text = extractHtml(bytes.toString('utf8'), 'https://upload.invalid/').markdown;
      } else if (kind === 'text' || kind === 'markdown') {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        text = extractPlain(decoded, kind, null).markdown;
      } else if (IMAGE_TYPES.has(kind)) {
        text = (await this.imageText.extract(bytes)) ?? '';
      } else {
        return null;
      }
      return text.slice(0, EXTRACTED_PREVIEW_MAX) || null;
    } catch (error) {
      if (kind === 'pdf' && error instanceof Error && error.message.includes('no text layer')) {
        return null;
      }
      if (IMAGE_TYPES.has(kind)) return null;
      if (error instanceof AppError) throw error;
      if (kind === 'pdf' || kind === 'docx' || kind === 'html') {
        throw new AppError('validation_failed', {
          message: 'The document could not be read safely.',
        });
      }
      return null;
    }
  }

  private async scan(bytes: Buffer): Promise<void> {
    try {
      await this.scanner.scan(bytes);
    } catch (error) {
      if (error instanceof MalwareDetectedError) {
        throw new AppError('validation_failed', {
          message: 'The attachment failed a security scan.',
        });
      }
      throw new AppError('internal_error', {
        status: 503,
        message: 'File scanning is temporarily unavailable. Please try again later.',
        cause: error,
      });
    }
  }

  private async storeFile(
    owner: CustomerUploadConversation & {
      workspaceId: string;
      conversationId: string;
      sensitiveConsent: boolean;
    },
    filename: string,
    mimeType: string,
    bytes: Buffer,
    previewText: string | null,
    uploaderType: 'visitor' | 'agent',
    uploadedByUserId: string | null,
  ): Promise<CustomerUpload & { previewText: string | null }> {
    const key = newStorageKey(owner.workspaceId);
    const stored = await this.storage.put(key, bytes);
    try {
      const inserted = await this.ds.transaction(async (manager) => {
        const created = await this.repository.insert(manager, {
          workspaceId: owner.workspaceId,
          botId: owner.bot_id,
          contactId: owner.contact_id,
          conversationId: owner.conversationId,
          storageKey: key,
          filename,
          mimeType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          sensitiveConsent: owner.sensitiveConsent,
          expiresAt: new Date(Date.now() + UPLOAD_RETENTION_DAYS * 86_400_000),
          uploaderType,
          uploadedByUserId,
        });
        await notifyWorkspace(manager, asWorkspaceId(owner.workspaceId), {
          type: 'upload.created',
          conversationId: owner.conversationId,
          uploadId: created.id,
        });
        return created;
      });
      return {
        ...this.toDto({
          id: inserted.id,
          filename,
          mime_type: mimeType,
          size_bytes: String(stored.sizeBytes),
          created_at: inserted.createdAt,
          conversation_id: owner.conversationId,
          workspace_id: owner.workspaceId,
          uploader_type: uploaderType,
        }),
        previewText,
      };
    } catch (error) {
      await this.storage.delete(key);
      throw error;
    }
  }

  private toDto(
    row: Partial<CustomerUploadRow> &
      Pick<
        CustomerUploadRow,
        | 'id'
        | 'filename'
        | 'mime_type'
        | 'size_bytes'
        | 'created_at'
        | 'conversation_id'
        | 'workspace_id'
      > & { uploader_type?: 'visitor' | 'agent' },
  ): CustomerUpload {
    return {
      id: row.id,
      filename: row.filename,
      mimeType: row.mime_type,
      sizeBytes: Number.parseInt(row.size_bytes, 10),
      createdAt: new Date(row.created_at).toISOString(),
      downloadUrl: `/api/v1/workspaces/${encodeURIComponent(row.workspace_id)}/conversations/${encodeURIComponent(row.conversation_id)}/uploads/${encodeURIComponent(row.id)}`,
      uploadedBy: row.uploader_type ?? 'visitor',
    };
  }
}

function safeFilename(value: string): string {
  const filename = Array.from(basename(value.replace(/\\/g, '/')))
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .trim()
    .slice(0, 255);
  return filename === '' || filename === '.' ? 'attachment' : filename;
}
