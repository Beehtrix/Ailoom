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
import { extractDocx, extractHtml, extractPdf, extractPlain } from '../knowledge';
import { CustomerUploadsRepository, type CustomerUploadRow } from './customer-uploads.repository';

export interface CustomerUploadVisitor {
  claims: { workspaceId: string; botId: string; contactId: string };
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

    try {
      await this.scanner.scan(file.buffer);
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

    const previewText = await this.preview(file.buffer, kind);
    const filename = safeFilename(file.filename);
    const key = newStorageKey(visitor.claims.workspaceId);
    const stored = await this.storage.put(key, file.buffer);
    try {
      const inserted = await this.ds.transaction((manager) =>
        this.repository.insert(manager, {
          workspaceId: visitor.claims.workspaceId,
          botId: visitor.claims.botId,
          contactId: visitor.claims.contactId,
          conversationId,
          storageKey: key,
          filename,
          mimeType: MIME_TYPES[kind],
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          sensitiveConsent: true,
          expiresAt: new Date(Date.now() + UPLOAD_RETENTION_DAYS * 86_400_000),
        }),
      );
      return {
        ...this.toDto({
          id: inserted.id,
          filename,
          mime_type: MIME_TYPES[kind],
          size_bytes: String(stored.sizeBytes),
          created_at: inserted.createdAt,
          conversation_id: conversationId,
          workspace_id: visitor.claims.workspaceId,
        }),
        previewText,
      };
    } catch (error) {
      await this.storage.delete(key);
      throw error;
    }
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
    if (row === null) throw new AppError('not_found');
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
      >,
  ): CustomerUpload {
    return {
      id: row.id,
      filename: row.filename,
      mimeType: row.mime_type,
      sizeBytes: Number.parseInt(row.size_bytes, 10),
      createdAt: new Date(row.created_at).toISOString(),
      downloadUrl: `/api/v1/workspaces/${encodeURIComponent(row.workspace_id)}/conversations/${encodeURIComponent(row.conversation_id)}/uploads/${encodeURIComponent(row.id)}`,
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
