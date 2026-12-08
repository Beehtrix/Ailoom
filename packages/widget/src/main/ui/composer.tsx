// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

import type { CustomerUpload } from '@app/shared';

import { t } from '../i18n';

const MAX_COMPOSER_HEIGHT = 120;

export interface ComposerProps {
  disabled: boolean;
  allowAttachments: boolean;
  conversationId: string | null;
  onSend: (content: string) => void;
  onUpload: (
    file: File,
    consent: boolean,
  ) => Promise<CustomerUpload & { previewText: string | null }>;
  onListUploads: (conversationId: string) => Promise<CustomerUpload[]>;
  uploadsVersion: number;
  onDeleteUpload: (conversationId: string, uploadId: string) => Promise<void>;
  onDownloadUpload: (conversationId: string, uploadId: string) => Promise<Blob>;
}

export function Composer({
  disabled,
  allowAttachments,
  conversationId,
  onSend,
  onUpload,
  onListUploads,
  uploadsVersion,
  onDeleteUpload,
  onDownloadUpload,
}: ComposerProps) {
  const [value, setValue] = useState('');
  const [consent, setConsent] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [uploads, setUploads] = useState<CustomerUpload[]>([]);
  const [previewText, setPreviewText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let active = true;
    setUploads([]);
    if (conversationId !== null) {
      void onListUploads(conversationId)
        .then((result) => {
          if (active) setUploads(result);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [conversationId, onListUploads, uploadsVersion]);

  useLayoutEffect(() => {
    const element = input.current;
    if (element === null) return;
    element.style.height = 'auto';
    element.style.height = `${String(Math.min(element.scrollHeight, MAX_COMPOSER_HEIGHT))}px`;
    element.style.overflowY = element.scrollHeight > MAX_COMPOSER_HEIGHT ? 'auto' : 'hidden';
  }, [value]);

  const send = (): void => {
    const content = value.trim();
    if (content === '' || disabled) return;
    setValue('');
    onSend(content);
  };

  const upload = async (): Promise<void> => {
    if (file === null || !consent || uploading || disabled) return;
    setUploadError(false);
    setUploading(true);
    try {
      const result = await onUpload(file, consent);
      setUploads((current) => [...current, result]);
      setPreviewText(result.previewText ?? '');
      setFile(null);
      if (fileInput.current !== null) fileInput.current.value = '';
    } catch {
      setUploadError(true);
    } finally {
      setUploading(false);
    }
  };

  const sendReviewedText = (): void => {
    const text = previewText.trim();
    if (text === '' || disabled) return;
    setPreviewText('');
    onSend(`I reviewed this text from my attachment and confirm it is accurate:\n\n${text}`);
  };

  return (
    <div class="ailoom-composer">
      <div class="ailoom-composer-row">
        <textarea
          ref={input}
          class="ailoom-input"
          aria-label={t('inputPlaceholder')}
          placeholder={t('inputPlaceholder')}
          rows={1}
          value={value}
          disabled={disabled}
          onInput={(event) => {
            setValue((event.target as HTMLTextAreaElement).value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
        />
        <button type="button" class="ailoom-send" disabled={disabled} onClick={send}>
          {t('send')}
        </button>
      </div>
      <div class="ailoom-upload">
        {allowAttachments ? (
          <>
            <p class="ailoom-upload-help">{t('uploadInstruction')}</p>
            <label class="ailoom-upload-consent">
              <input
                type="checkbox"
                checked={consent}
                disabled={disabled || uploading}
                onChange={(event) => {
                  setConsent((event.target as HTMLInputElement).checked);
                }}
              />
              {t('uploadConsent')}
            </label>
            <input
              ref={fileInput}
              type="file"
              aria-label={t('attachFile')}
              accept=".pdf,.docx,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.gif,.webp,image/png,image/jpeg,image/gif,image/webp,application/pdf"
              disabled={disabled || uploading}
              onChange={(event) => {
                setFile((event.target as HTMLInputElement).files?.[0] ?? null);
              }}
            />
            <button
              type="button"
              class="ailoom-send"
              disabled={disabled || uploading || file === null || !consent}
              onClick={() => void upload()}
            >
              {uploading ? t('uploading') : t('attachFile')}
            </button>
            {uploadError ? <p role="alert">{t('uploadFailed')}</p> : null}
          </>
        ) : null}
        {uploads.map((uploadItem) => (
          <div class="ailoom-upload-item" key={uploadItem.id}>
            <span>{uploadItem.filename}</span>
            {conversationId === null ? null : (
              <button
                type="button"
                class="ailoom-send"
                disabled={disabled}
                onClick={() => {
                  setDownloadError(false);
                  void onDownloadUpload(conversationId, uploadItem.id)
                    .then((blob) => {
                      const url = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = url;
                      link.download = uploadItem.filename;
                      link.click();
                      URL.revokeObjectURL(url);
                    })
                    .catch(() => {
                      setDownloadError(true);
                    });
                }}
              >
                {t('downloadAttachment')}
              </button>
            )}
            {conversationId === null || uploadItem.uploadedBy === 'agent' ? null : (
              <button
                type="button"
                aria-label={`${t('uploadDelete')}: ${uploadItem.filename}`}
                disabled={disabled}
                onClick={() => {
                  void onDeleteUpload(conversationId, uploadItem.id)
                    .then(() => {
                      setUploads((current) => current.filter((item) => item.id !== uploadItem.id));
                    })
                    .catch(() => {
                      setUploadError(true);
                    });
                }}
              >
                {t('uploadDelete')}
              </button>
            )}
          </div>
        ))}
        {downloadError ? <p role="alert">{t('downloadFailed')}</p> : null}
        {uploads.some((item) => item.mimeType.startsWith('image/')) ? (
          <p class="ailoom-upload-help">{t('uploadImageNote')}</p>
        ) : null}
        {previewText !== '' ? (
          <div class="ailoom-upload-preview">
            <label>
              {t('uploadReview')}
              <textarea
                value={previewText}
                maxLength={4_000}
                rows={4}
                onInput={(event) => {
                  setPreviewText((event.target as HTMLTextAreaElement).value);
                }}
              />
            </label>
            <button
              type="button"
              class="ailoom-send"
              disabled={disabled}
              onClick={sendReviewedText}
            >
              {t('uploadSendText')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
