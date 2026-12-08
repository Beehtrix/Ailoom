// SPDX-License-Identifier: AGPL-3.0-only
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';

function returnedRows<T>(result: unknown): T[] {
  if (!Array.isArray(result)) return [];
  const first: unknown = result[0];
  return Array.isArray(first) ? (first as T[]) : (result as T[]);
}

export interface CustomerUploadRow {
  id: string;
  workspace_id: string;
  bot_id: string;
  contact_id: string;
  conversation_id: string;
  storage_key: string;
  filename: string;
  mime_type: string;
  size_bytes: string;
  created_at: Date | string;
  uploader_type: 'visitor' | 'agent';
}

export interface CustomerUploadConversation {
  bot_id: string;
  contact_id: string;
}

@Injectable()
export class CustomerUploadsRepository {
  constructor(private readonly ds: DataSource) {}

  async conversationBelongsTo(
    workspaceId: string,
    botId: string,
    contactId: string,
    conversationId: string,
  ): Promise<boolean> {
    const rows = await this.ds.query<{ id: string }[]>(
      `SELECT id FROM conversations
        WHERE workspace_id = $1 AND bot_id = $2 AND contact_id = $3 AND id = $4`,
      [workspaceId, botId, contactId, conversationId],
    );
    return rows.length > 0;
  }

  async conversationOwner(
    workspaceId: string,
    conversationId: string,
  ): Promise<CustomerUploadConversation | null> {
    const rows = await this.ds.query<CustomerUploadConversation[]>(
      `SELECT bot_id, contact_id FROM conversations WHERE workspace_id = $1 AND id = $2`,
      [workspaceId, conversationId],
    );
    return rows[0] ?? null;
  }

  async insert(
    manager: EntityManager,
    input: {
      workspaceId: string;
      botId: string;
      contactId: string;
      conversationId: string;
      storageKey: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
      sensitiveConsent: boolean;
      expiresAt: Date;
      uploaderType?: 'visitor' | 'agent';
      uploadedByUserId?: string | null;
    },
  ): Promise<{ id: string; createdAt: string }> {
    const fileRows = await manager.query<{ id: string; created_at: Date | string }[]>(
      `INSERT INTO files (workspace_id, storage_key, filename, mime_type, size_bytes, sha256)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
      [
        input.workspaceId,
        input.storageKey,
        input.filename,
        input.mimeType,
        input.sizeBytes,
        input.sha256,
      ],
    );
    const file = fileRows[0];
    if (file === undefined) throw new Error('Customer upload file row was not created.');
    await manager.query(
      `INSERT INTO customer_uploads
         (file_id, workspace_id, bot_id, contact_id, conversation_id,
          sensitive_consent, scanned_at, expires_at, uploader_type, uploaded_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, now(), $7, $8, $9)`,
      [
        file.id,
        input.workspaceId,
        input.botId,
        input.contactId,
        input.conversationId,
        input.sensitiveConsent,
        input.expiresAt,
        input.uploaderType ?? 'visitor',
        input.uploadedByUserId ?? null,
      ],
    );
    return { id: file.id, createdAt: new Date(file.created_at).toISOString() };
  }

  async listForConversation(
    workspaceId: string,
    conversationId: string,
  ): Promise<CustomerUploadRow[]> {
    return this.ds.query<CustomerUploadRow[]>(
      `SELECT f.id, cu.workspace_id, cu.bot_id, cu.contact_id, cu.conversation_id,
              f.storage_key, f.filename, f.mime_type, f.size_bytes, f.created_at,
              cu.uploader_type
         FROM customer_uploads cu
         JOIN files f ON f.id = cu.file_id AND f.workspace_id = cu.workspace_id
        WHERE cu.workspace_id = $1 AND cu.conversation_id = $2
        ORDER BY cu.created_at ASC`,
      [workspaceId, conversationId],
    );
  }

  async findForVisitor(
    workspaceId: string,
    botId: string,
    contactId: string,
    conversationId: string,
    uploadId: string,
  ): Promise<CustomerUploadRow | null> {
    const rows = await this.ds.query<CustomerUploadRow[]>(
      `SELECT f.id, cu.workspace_id, cu.bot_id, cu.contact_id, cu.conversation_id,
              f.storage_key, f.filename, f.mime_type, f.size_bytes, f.created_at,
              cu.uploader_type
         FROM customer_uploads cu
         JOIN files f ON f.id = cu.file_id AND f.workspace_id = cu.workspace_id
        WHERE cu.workspace_id = $1 AND cu.bot_id = $2 AND cu.contact_id = $3
          AND cu.conversation_id = $4 AND cu.file_id = $5`,
      [workspaceId, botId, contactId, conversationId, uploadId],
    );
    return rows[0] ?? null;
  }

  async findForStaff(
    workspaceId: string,
    conversationId: string,
    uploadId: string,
  ): Promise<CustomerUploadRow | null> {
    const rows = await this.ds.query<CustomerUploadRow[]>(
      `SELECT f.id, cu.workspace_id, cu.bot_id, cu.contact_id, cu.conversation_id,
              f.storage_key, f.filename, f.mime_type, f.size_bytes, f.created_at,
              cu.uploader_type
         FROM customer_uploads cu
         JOIN files f ON f.id = cu.file_id AND f.workspace_id = cu.workspace_id
        WHERE cu.workspace_id = $1 AND cu.conversation_id = $2 AND cu.file_id = $3`,
      [workspaceId, conversationId, uploadId],
    );
    return rows[0] ?? null;
  }

  async delete(workspaceId: string, conversationId: string, uploadId: string): Promise<boolean> {
    const result: unknown = await this.ds.query<unknown>(
      `DELETE FROM files f USING customer_uploads cu
        WHERE f.workspace_id = $1 AND f.id = $3
          AND cu.file_id = f.id AND cu.workspace_id = $1 AND cu.conversation_id = $2
        RETURNING f.id`,
      [workspaceId, conversationId, uploadId],
    );
    return returnedRows<{ id: string }>(result).length > 0;
  }

  async expiredBatch(limit = 200): Promise<CustomerUploadRow[]> {
    return this.ds.query<CustomerUploadRow[]>(
      `SELECT f.id, cu.workspace_id, cu.bot_id, cu.contact_id, cu.conversation_id,
              f.storage_key, f.filename, f.mime_type, f.size_bytes, f.created_at,
              cu.uploader_type
         FROM customer_uploads cu
         JOIN files f ON f.id = cu.file_id AND f.workspace_id = cu.workspace_id
        WHERE cu.expires_at <= now() ORDER BY cu.expires_at, cu.file_id LIMIT $1`,
      [limit],
    );
  }

  async deleteFiles(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) return;
    await this.ds.query('DELETE FROM files WHERE id = ANY($1::uuid[])', [fileIds]);
  }
}
