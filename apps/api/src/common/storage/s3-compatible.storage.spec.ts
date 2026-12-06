// SPDX-License-Identifier: AGPL-3.0-only
import { Readable } from 'node:stream';

import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../config';
import { S3CompatibleStorage } from './s3-compatible.storage';

function config(): AppConfig['objectStorage']['s3'] {
  return {
    endpoint: new URL('https://account.r2.cloudflarestorage.com'),
    region: 'auto',
    bucket: 'support-files',
    accessKeyId: 'access-key-id-123',
    secretAccessKey: 'secret-access-key-123',
    sessionToken: null,
    forcePathStyle: false,
  };
}

describe('S3CompatibleStorage', () => {
  it('streams tenant-scoped objects and reports their digest', async () => {
    let uploaded = '';
    const send = vi.fn((command: unknown) => {
      if (command instanceof PutObjectCommand) {
        const body = command.input.Body as Readable;
        return (async () => {
          const chunks: Uint8Array[] = [];
          for await (const chunk of body) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          }
          uploaded = Buffer.concat(chunks).toString();
          return {};
        })();
      }
      return Promise.resolve({});
    });
    const store = new S3CompatibleStorage(config(), { send } as unknown as S3Client);

    await expect(
      store.put('workspace-id/file-id', Readable.from(['private ', 'attachment'])),
    ).resolves.toEqual({
      sizeBytes: 18,
      sha256: 'c079a3589412389aa566ec4193a874453106a1896f569a380ce8801e06685e68',
    });
    expect(uploaded).toBe('private attachment');
    const command = send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect((command as PutObjectCommand).input).toMatchObject({
      Bucket: 'support-files',
      Key: 'workspace-id/file-id',
    });
  });

  it('returns false for a missing object and rejects unsafe keys before network access', async () => {
    let missingCommand: unknown;
    const send = vi.fn((command: unknown) => {
      missingCommand = command;
      const error = new Error('missing');
      error.name = 'NotFound';
      return Promise.reject(error);
    });
    const store = new S3CompatibleStorage(config(), { send } as unknown as S3Client);

    await expect(store.exists('workspace-id/missing')).resolves.toBe(false);
    expect(missingCommand).toBeInstanceOf(HeadObjectCommand);
    await expect(store.exists('../other-tenant/file')).rejects.toThrow(/unsafe storage key/i);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('preserves binary chunks when an S3 compatible client returns a web stream', async () => {
    const send = vi.fn((command: unknown) => {
      if (command instanceof GetObjectCommand) {
        return Promise.resolve({
          Body: { transformToWebStream: () => new Response('document').body },
        });
      }
      return Promise.resolve({});
    });
    const store = new S3CompatibleStorage(config(), { send } as unknown as S3Client);

    const stream = await store.get('workspace-id/file-id');
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }

    expect(Buffer.concat(chunks).toString()).toBe('document');
  });
});
