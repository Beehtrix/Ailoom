// SPDX-License-Identifier: AGPL-3.0-only
import { type DynamicModule, Module } from '@nestjs/common';

import type { AppConfig } from '../config';
import { ClamAvScanner } from './clamav-scanner';
import { CloudinaryStorage } from './cloudinary.storage';
import { FILE_STORAGE, type FileStorage } from './file-storage';
import { IMAGE_TEXT_EXTRACTOR, TesseractOcr } from './image-ocr';
import { LocalDiskStorage } from './local-disk.storage';
import { S3CompatibleStorage } from './s3-compatible.storage';

export interface StorageModuleOptions {
  /** Test seam: a memory-backed store instead of `STORAGE_DIR`. */
  storage?: FileStorage;
}

/**
 * Global: the knowledge module writes uploads through `FILE_STORAGE`, and the worker deletes
 * them during a purge; neither should have to import a storage module of its own.
 */
@Module({})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- Nest dynamic module
export class StorageModule {
  static forRoot(config: AppConfig, options: StorageModuleOptions = {}): DynamicModule {
    const storage =
      options.storage ??
      (config.objectStorage.provider === 's3'
        ? new S3CompatibleStorage(config.objectStorage.s3)
        : config.objectStorage.provider === 'cloudinary'
          ? new CloudinaryStorage(config.objectStorage.cloudinary)
          : new LocalDiskStorage(config.storageDir));
    return {
      module: StorageModule,
      global: true,
      providers: [
        { provide: FILE_STORAGE, useValue: storage },
        { provide: ClamAvScanner, useValue: new ClamAvScanner(config.uploadScanner) },
        TesseractOcr,
        { provide: IMAGE_TEXT_EXTRACTOR, useExisting: TesseractOcr },
      ],
      exports: [FILE_STORAGE, ClamAvScanner, IMAGE_TEXT_EXTRACTOR],
    };
  }
}
