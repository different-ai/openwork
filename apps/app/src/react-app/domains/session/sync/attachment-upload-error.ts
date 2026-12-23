export class AttachmentUploadError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}
