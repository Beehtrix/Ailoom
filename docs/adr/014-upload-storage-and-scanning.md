# ADR-014: Quarantined upload processing behind storage and scanner interfaces

Date: 2026-12-08

Status: Accepted

## Context

Visitors can submit files that may contain malware, misleading filenames, or active content;
staff can review those files from the authorized conversation view. Deployments need local disk
or object storage, while uploads must remain private, workspace-scoped, and readable only through
authorized application routes.

## Decision

Keep file bytes behind the `FileStorage` interface with local disk as the self-hosted default and
S3-compatible and Cloudinary adapters as configured alternatives. Store generated opaque keys and
metadata in Postgres; never serve the storage directory as a public path. Validate size and
content by file signature, scan bytes with ClamAV before committing an upload, and fail closed if
the scanner is missing, unavailable, times out, or returns an invalid response. Use safe parsers
and bounded text/OCR extraction where needed. Downloads are streamed only after workspace,
conversation, and visitor/staff authorization checks, with attachment and `nosniff` headers.

## Consequences

- Storage providers can change without changing upload authorization or metadata contracts.
- ClamAV is an operational dependency for uploads; scan outages temporarily reject uploads.
- Malware scanning and parsing reduce risk but do not make arbitrary files safe to execute, and
  uploaded content remains subject to retention and privacy deletion.

## Implementation update — agent attachments

Agent attachments use the same private storage and fail-closed scanning path, with an uploader
type and optional user attribution recorded on each upload. Visitor attachments are opt-in per
bot and remain disabled by default. Enabling them requires vision-capable primary, fallback, and
economy chat models so the configured model set can accept image input; unknown and custom model
IDs are treated as incompatible. Visitors still choose which extracted text to send to the AI,
and image bytes are currently shared with the support team without being sent to the model.
