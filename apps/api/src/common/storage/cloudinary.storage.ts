// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { v2 as cloudinary } from 'cloudinary';

import type { AppConfig } from '../config';
import { type FileStorage, type StoredObject, assertSafeStorageKey } from './file-storage';

type CloudinaryConfig = AppConfig['objectStorage']['cloudinary'];

/** Authenticated Cloudinary raw assets, accessible only with a short lived signed URL. */
export class CloudinaryStorage implements FileStorage {
  private readonly cloudName: string;
  private readonly client: typeof cloudinary;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: CloudinaryConfig,
    client: typeof cloudinary = cloudinary,
    fetchImpl: typeof fetch = fetch,
  ) {
    if (config.cloudName === null || config.apiKey === null || config.apiSecret === null) {
      throw new Error('Cloudinary storage requires a cloud name and API credential pair.');
    }
    this.cloudName = config.cloudName;
    this.client = client;
    this.fetchImpl = fetchImpl;
    this.client.config({
      cloud_name: config.cloudName,
      api_key: config.apiKey,
      api_secret: config.apiSecret,
      secure: true,
    });
  }

  async put(key: string, data: Buffer | Readable): Promise<StoredObject> {
    assertSafeStorageKey(key);
    const hash = createHash('sha256');
    let sizeBytes = 0;
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        hash.update(chunk);
        sizeBytes += chunk.length;
        callback(null, chunk);
      },
    });
    const upload = new Promise<void>((resolve, reject) => {
      const target = this.client.uploader.upload_stream(
        {
          resource_type: 'raw',
          type: 'authenticated',
          public_id: this.publicId(key),
          overwrite: true,
          unique_filename: false,
          use_filename: false,
        },
        (error) => {
          if (error !== undefined) {
            reject(new Error(error instanceof Error ? error.message : 'Cloudinary upload failed.'));
            return;
          }
          resolve();
        },
      );
      void pipeline(Buffer.isBuffer(data) ? Readable.from([data]) : data, measure, target).catch(
        reject,
      );
    });
    await upload;
    return { sizeBytes, sha256: hash.digest('hex') };
  }

  async get(key: string): Promise<Readable> {
    assertSafeStorageKey(key);
    const url = this.client.utils.private_download_url(this.publicId(key), 'bin', {
      resource_type: 'raw',
      type: 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + 60,
      attachment: true,
    });
    const response = await this.fetchImpl(url, { redirect: 'error' });
    if (!response.ok || response.body === null) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Cloudinary download failed with status ${String(response.status)}.`);
    }
    const body = response.body;
    return Readable.from(
      (async function* () {
        const reader = body.getReader();
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) return;
            yield Buffer.from(chunk.value);
          }
        } finally {
          reader.releaseLock();
        }
      })(),
    );
  }

  async delete(key: string): Promise<void> {
    assertSafeStorageKey(key);
    await this.client.uploader.destroy(this.publicId(key), {
      resource_type: 'raw',
      type: 'authenticated',
      invalidate: true,
    });
  }

  async exists(key: string): Promise<boolean> {
    assertSafeStorageKey(key);
    const url = this.client.utils.private_download_url(this.publicId(key), 'bin', {
      resource_type: 'raw',
      type: 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + 60,
      attachment: true,
    });
    const response = await this.fetchImpl(url, { method: 'HEAD', redirect: 'error' });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 404) return false;
    if (!response.ok)
      throw new Error(`Cloudinary check failed with status ${String(response.status)}.`);
    return true;
  }

  private publicId(key: string): string {
    return `${key}.bin`;
  }
}
