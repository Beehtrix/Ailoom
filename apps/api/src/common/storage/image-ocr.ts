// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from 'node:child_process';

import { Injectable } from '@nestjs/common';

export const IMAGE_TEXT_EXTRACTOR = Symbol('IMAGE_TEXT_EXTRACTOR');

export interface ImageTextExtractor {
  extract(bytes: Buffer): Promise<string | null>;
}

const OCR_TIMEOUT_MS = 10_000;
const OCR_OUTPUT_LIMIT = 16_000;

/** Runs local Tesseract in bounded stdin/stdout mode; file bytes never touch a temp directory. */
@Injectable()
export class TesseractOcr implements ImageTextExtractor {
  async extract(bytes: Buffer): Promise<string | null> {
    return new Promise<string | null>((resolve, reject) => {
      let settled = false;
      const output: Buffer[] = [];
      let outputBytes = 0;
      let child: ReturnType<typeof spawn>;
      const finish = (error: Error | null, value: string | null = null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error !== null) reject(error);
        else resolve(value);
      };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(new Error('Image OCR timed out.'));
      }, OCR_TIMEOUT_MS);
      timer.unref();
      try {
        child = spawn('tesseract', ['stdin', 'stdout', '-l', 'eng', '--psm', '6'], {
          stdio: ['pipe', 'pipe', 'ignore'],
        });
      } catch (error) {
        finish(error instanceof Error ? error : new Error('Image OCR could not start.'));
        return;
      }
      if (child.stdout === null || child.stdin === null) {
        finish(new Error('Image OCR process did not expose its streams.'));
        return;
      }
      const stdout = child.stdout;
      const stdin = child.stdin;
      stdout.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length;
        if (outputBytes > OCR_OUTPUT_LIMIT) {
          child.kill('SIGKILL');
          finish(new Error('Image OCR output exceeded its size limit.'));
          return;
        }
        output.push(chunk);
      });
      child.on('error', (error: Error) => {
        finish(error);
      });
      child.on('close', (code: number | null) => {
        if (code !== 0) {
          finish(new Error('Image OCR failed.'));
          return;
        }
        const text = Buffer.concat(output).toString('utf8').trim();
        finish(null, text === '' ? null : text.slice(0, OCR_OUTPUT_LIMIT));
      });
      stdin.end(bytes);
    });
  }
}
