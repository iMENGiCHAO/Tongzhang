/**
 * A10:上传限制(Multer 层)。
 *
 * 原来只在 Controller 里检查 file.size,而文件此时已完整读进内存 ——
 * 500MB 的上传会先把内存打满,再被 10MB 检查拒绝。
 * 修法:在 Multer 层用 limits.fileSize + fileFilter 拦截,超大/非法请求根本不进内存。
 */

import { BadRequestException } from '@nestjs/common'

export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024

export const ATTACHMENT_ALLOWED_MIME = ['image/jpeg', 'image/png', 'application/pdf'] as const

export const IMPORT_ALLOWED_MIME = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/octet-stream',
  'text/csv',
  'text/plain',
] as const

export function isAllowedAttachmentMime(mime: string): boolean {
  return (ATTACHMENT_ALLOWED_MIME as readonly string[]).includes(mime)
}

export function isAllowedImportMime(mime: string): boolean {
  return (IMPORT_ALLOWED_MIME as readonly string[]).includes(mime)
}

/** Multer fileFilter:附件类型白名单 */
export function attachmentFileFilter(_req: unknown, file: { mimetype: string; originalname: string }, cb: (e: Error | null, ok: boolean) => void): void {
  if (!isAllowedAttachmentMime(file.mimetype)) {
    cb(new BadRequestException('仅支持 jpg/png/pdf 附件'), false)
    return
  }
  cb(null, true)
}

/** Multer fileFilter:Excel/CSV 导入文件 */
export function importFileFilter(_req: unknown, file: { mimetype: string; originalname: string }, cb: (e: Error | null, ok: boolean) => void): void {
  if (!isAllowedImportMime(file.mimetype)) {
    cb(new BadRequestException('仅支持 Excel/CSV 导入文件'), false)
    return
  }
  cb(null, true)
}

export function multerLimitMessage(code: string, maxBytes: number): string {
  if (code === 'LIMIT_FILE_SIZE') return `文件超过大小限制(${Math.round(maxBytes / 1024 / 1024)}MB)`
  if (code === 'LIMIT_FILE_COUNT') return '文件数量超出限制'
  if (code === 'LIMIT_UNEXPECTED_FILE') return '非预期的上传字段'
  return '文件上传被拒绝'
}
