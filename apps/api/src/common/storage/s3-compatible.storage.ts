// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import type { AppConfig } from '../config';
import { type FileStorage, type StoredObject, assertSafeStorageKey } from './file-storage';

type S3Config = AppConfig['objectStorage']['s3'];

/** S3 API storage. A custom endpoint supports R2, MinIO, and other S3-compatible services. */
export class S3CompatibleStorage implements FileStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3Config, client?: S3Client) {
    if (config.bucket === null || config.accessKeyId === null || config.secretAccessKey === null) {
      throw new Error('S3 storage requires a bucket and access key pair.');
    }
    this.bucket = config.bucket;
    this.client =
      client ??
      new S3Client({
        region: config.region,
        ...(config.endpoint === null ? {} : { endpoint: config.endpoint.href }),
        forcePathStyle: config.forcePathStyle,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
          ...(config.sessionToken === null ? {} : { sessionToken: config.sessionToken }),
        },
        requestChecksumCalculation: 'WHEN_REQUIRED',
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
    const source = Buffer.isBuffer(data) ? Readable.from([data]) : data;
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: source.pipe(measure),
        ...(Buffer.isBuffer(data) ? { ContentLength: data.length } : {}),
      }),
    );
    return { sizeBytes, sha256: hash.digest('hex') };
  }

  async get(key: string): Promise<Readable> {
    assertSafeStorageKey(key);
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const body = result.Body;
    if (body === undefined) throw new Error(`S3 object body is empty for ${key}`);
    if (body instanceof Readable) return body;
    const stream = body.transformToWebStream();
    return Readable.from(
      (async function* () {
        const reader = stream.getReader();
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
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async exists(key: string): Promise<boolean> {
    assertSafeStorageKey(key);
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (error) {
      const name = (error as { name?: unknown }).name;
      if (name === 'NotFound' || name === 'NoSuchKey') return false;
      throw error;
    }
  }
}
