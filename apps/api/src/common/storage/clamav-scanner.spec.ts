// SPDX-License-Identifier: AGPL-3.0-only
import { createServer, type Server } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

import type { AppConfig } from '../config';
import { ClamAvScanner, MalwareDetectedError } from './clamav-scanner';

let server: Server | undefined;

afterEach(async () => {
  if (server?.listening)
    await new Promise<void>((resolve) =>
      server?.close(() => {
        resolve();
      }),
    );
  server = undefined;
});

async function scannerReply(reply: string): Promise<ClamAvScanner> {
  server = createServer((socket) => {
    socket.on('data', (chunk) => {
      if (chunk.length >= 4 && chunk.subarray(-4).every((byte) => byte === 0)) {
        socket.end(`stream: ${reply}\0`);
      }
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Expected TCP listener.');
  return new ClamAvScanner({
    host: '127.0.0.1',
    port: address.port,
    timeoutMs: 2_000,
  } satisfies AppConfig['uploadScanner']);
}

describe('ClamAvScanner', () => {
  it('sends ClamAV INSTREAM chunks and accepts only a clean verdict', async () => {
    const scanner = await scannerReply('OK');
    await expect(scanner.scan(Buffer.from('receipt image'))).resolves.toBeUndefined();
  });

  it('rejects malware instead of accepting the upload', async () => {
    const scanner = await scannerReply('Eicar-Test-Signature FOUND');
    await expect(scanner.scan(Buffer.from('test attachment'))).rejects.toBeInstanceOf(
      MalwareDetectedError,
    );
  });

  it('fails closed when scanning is not configured', async () => {
    const scanner = new ClamAvScanner({ host: null, port: 3310, timeoutMs: 2_000 });
    await expect(scanner.scan(Buffer.from('anything'))).rejects.toThrow(/not configured/i);
  });
});
