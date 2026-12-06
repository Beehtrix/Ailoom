// SPDX-License-Identifier: AGPL-3.0-only
import { connect } from 'node:net';

import type { AppConfig } from '../config';

export class MalwareDetectedError extends Error {
  override readonly name = 'MalwareDetectedError';
}

/** ClamAV INSTREAM client. Missing or unhealthy scanner configuration always fails closed. */
export class ClamAvScanner {
  constructor(private readonly config: AppConfig['uploadScanner']) {}

  async scan(bytes: Buffer): Promise<void> {
    if (this.config.host === null) throw new Error('ClamAV scanner is not configured.');
    await new Promise<void>((resolve, reject) => {
      const socket = connect(this.config.port, this.config.host ?? '');
      let response = '';
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error === undefined) resolve();
        else reject(error);
      };
      const timer = setTimeout(() => {
        finish(new Error('ClamAV scan timed out.'));
      }, this.config.timeoutMs);
      timer.unref();
      socket.on('error', (error: Error) => {
        finish(error);
      });
      socket.on('data', (chunk: Buffer) => {
        response += chunk.toString('utf8');
        if (response.length > 4_096) {
          finish(new Error('ClamAV returned an oversized reply.'));
          return;
        }
        if (!response.includes('\0') && !response.includes('\n')) return;
        if (/\bOK\s*[\0\n]?$/.test(response)) {
          finish();
          return;
        }
        if (/\bFOUND\s*[\0\n]?$/.test(response)) {
          finish(new MalwareDetectedError('ClamAV found malware in the upload.'));
          return;
        }
        finish(new Error('ClamAV did not return a clean scan result.'));
      });
      socket.on('connect', () => {
        socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
          const length = Buffer.allocUnsafe(4);
          length.writeUInt32BE(chunk.length);
          socket.write(length);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
