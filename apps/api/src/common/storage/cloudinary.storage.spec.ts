// SPDX-License-Identifier: AGPL-3.0-only
import { Writable } from 'node:stream';

import { type v2 as cloudinary } from 'cloudinary';
import { describe, expect, it, vi } from 'vitest';

import type { AppConfig } from '../config';
import { CloudinaryStorage } from './cloudinary.storage';

function config(): AppConfig['objectStorage']['cloudinary'] {
  return { cloudName: 'ailoom', apiKey: 'api-key', apiSecret: 'api-secret' };
}

describe('CloudinaryStorage', () => {
  it('uploads authenticated raw assets under the opaque workspace key', async () => {
    const uploadStream = vi.fn(
      (_options: unknown, callback: (error?: Error) => void) =>
        new Writable({
          write(_chunk, _encoding, done) {
            done();
          },
          final(done) {
            callback();
            done();
          },
        }),
    );
    const client = {
      config: vi.fn(),
      uploader: {
        upload_stream: uploadStream,
        destroy: vi.fn(() => Promise.resolve({ result: 'ok' })),
      },
      utils: { private_download_url: vi.fn(() => 'https://res.cloudinary.com/ailoom/private') },
    } as unknown as typeof cloudinary;
    const store = new CloudinaryStorage(config(), client);

    await expect(store.put('workspace-id/file-id', Buffer.from('receipt'))).resolves.toMatchObject({
      sizeBytes: 7,
      sha256: '6f32860910ca0fb2a20c7fda143666b09dbf8db5238195c90a586fb542ff0cad',
    });
    expect(uploadStream).toHaveBeenCalledWith(
      expect.objectContaining({
        resource_type: 'raw',
        type: 'authenticated',
        public_id: 'workspace-id/file-id.bin',
      }),
      expect.any(Function),
    );
  });

  it('downloads through a short-lived authenticated URL and deletes only the scoped asset', async () => {
    const client = {
      config: vi.fn(),
      uploader: { upload_stream: vi.fn(), destroy: vi.fn(() => Promise.resolve({ result: 'ok' })) },
      utils: { private_download_url: vi.fn(() => 'https://res.cloudinary.com/ailoom/private') },
    } as unknown as typeof cloudinary;
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('document'))) as typeof fetch;
    const store = new CloudinaryStorage(config(), client, fetchImpl);

    const stream = await store.get('workspace-id/file-id');
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    expect(Buffer.concat(chunks).toString()).toBe('document');
    expect(client.utils.private_download_url).toHaveBeenCalledWith(
      'workspace-id/file-id.bin',
      'bin',
      expect.objectContaining({
        resource_type: 'raw',
        type: 'authenticated',
        expires_at: expect.any(Number) as unknown as number,
      }),
    );
    await store.delete('workspace-id/file-id');
    expect(client.uploader.destroy).toHaveBeenCalledWith('workspace-id/file-id.bin', {
      resource_type: 'raw',
      type: 'authenticated',
      invalidate: true,
    });
  });
});
