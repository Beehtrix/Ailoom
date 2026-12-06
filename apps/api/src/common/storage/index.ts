// SPDX-License-Identifier: AGPL-3.0-only
export { type DetectedFileType, detectFileType } from './detect-file-type';
export {
  assertSafeStorageKey,
  FILE_STORAGE,
  type FileStorage,
  newStorageKey,
  type StoredObject,
  workspaceOfKey,
} from './file-storage';
export { LocalDiskStorage } from './local-disk.storage';
export { S3CompatibleStorage } from './s3-compatible.storage';
export { CloudinaryStorage } from './cloudinary.storage';
export { ClamAvScanner, MalwareDetectedError } from './clamav-scanner';
export { IMAGE_TEXT_EXTRACTOR, type ImageTextExtractor, TesseractOcr } from './image-ocr';
export { MemoryStorage } from './memory.storage';
export { StorageModule, type StorageModuleOptions } from './storage.module';
