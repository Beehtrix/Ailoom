// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TesseractOcr } from './image-ocr';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const spawnMock = vi.mocked(spawn);

function makeProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  return child;
}

describe('TesseractOcr', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('streams image bytes through stdin and returns bounded recognized text', async () => {
    const child = makeProcess();
    child.stdin.on('finish', () => {
      child.stdout.end('Invoice number: 42\n');
      child.emit('close', 0);
    });
    spawnMock.mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    await expect(new TesseractOcr().extract(Buffer.from('image bytes'))).resolves.toBe(
      'Invoice number: 42',
    );
    expect(spawnMock).toHaveBeenCalledWith(
      'tesseract',
      ['stdin', 'stdout', '-l', 'eng', '--psm', '6'],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
  });

  it('kills the OCR process when output exceeds the configured bound', async () => {
    const child = makeProcess();
    child.stdin.on('finish', () => {
      child.stdout.write(Buffer.alloc(16_001, 65));
    });
    spawnMock.mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    await expect(new TesseractOcr().extract(Buffer.from('image bytes'))).rejects.toThrow(
      'Image OCR output exceeded its size limit.',
    );
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
