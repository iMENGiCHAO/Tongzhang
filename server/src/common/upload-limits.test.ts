import test from 'node:test'
import assert from 'node:assert/strict'
import { HttpException, HttpStatus } from '@nestjs/common'
import {
  ATTACHMENT_MAX_BYTES,
  IMPORT_MAX_BYTES,
  ATTACHMENT_ALLOWED_MIME,
  isAllowedAttachmentMime,
  attachmentFileFilter,
  importFileFilter,
  multerLimitMessage,
} from './upload-limits'

/**
 * A10:文件上传未在 Multer 层限制大小,500MB 文件会先打满内存(10MB 检查在缓冲之后才做)。
 * 修法:在 Multer 层(limits + fileFilter)拦截,请求体根本不进内存。
 */

test('A10:附件大小上限为 10MB,导入为 5MB', () => {
  assert.equal(ATTACHMENT_MAX_BYTES, 10 * 1024 * 1024)
  assert.equal(IMPORT_MAX_BYTES, 5 * 1024 * 1024)
})

test('A10:附件仅允许 jpg/png/pdf', () => {
  assert.deepEqual([...ATTACHMENT_ALLOWED_MIME].sort(), ['application/pdf', 'image/jpeg', 'image/png'])
  assert.equal(isAllowedAttachmentMime('image/png'), true)
  assert.equal(isAllowedAttachmentMime('application/pdf'), true)
  assert.equal(isAllowedAttachmentMime('application/x-msdownload'), false)
  assert.equal(isAllowedAttachmentMime('text/html'), false)
})

test('A10:fileFilter 接受合法类型并放行回调', () => {
  let called: any = null
  attachmentFileFilter({} as any, { mimetype: 'image/png', originalname: 'a.png' } as any, (e: any, ok: boolean) => { called = { e, ok } })
  assert.equal(called.ok, true)
  assert.equal(called.e, null)
})

test('A10:fileFilter 拒绝非法类型(不把文件读进内存)', () => {
  let called: any = null
  attachmentFileFilter({} as any, { mimetype: 'application/x-msdownload', originalname: 'x.exe' } as any, (e: any, ok: boolean) => { called = { e, ok } })
  assert.equal(called.ok, false)
  assert.ok(called.e, '非法类型必须回调错误')
  assert.ok(/仅支持/.test(String(called.e.message)))
  assert.ok(called.e instanceof HttpException, '非法类型必须保留 HTTP 400 语义')
  assert.equal((called.e as HttpException).getStatus(), HttpStatus.BAD_REQUEST)
})

test('A10:导入 fileFilter 只接受 Excel 类类型', () => {
  let ok1: any = null
  importFileFilter({} as any, { mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as any, (e: any, ok: boolean) => { ok1 = { e, ok } })
  assert.equal(ok1.ok, true)
  let ok2: any = null
  importFileFilter({} as any, { mimetype: 'image/png' } as any, (e: any, ok: boolean) => { ok2 = { e, ok } })
  assert.equal(ok2.ok, false)
  assert.ok(ok2.e instanceof HttpException, '导入非法类型必须保留 HTTP 400 语义')
  assert.equal((ok2.e as HttpException).getStatus(), HttpStatus.BAD_REQUEST)
})

test('A10:Multer 超限错误有友好文案', () => {
  assert.ok(/10MB/.test(multerLimitMessage('LIMIT_FILE_SIZE', ATTACHMENT_MAX_BYTES)))
  assert.ok(/5MB/.test(multerLimitMessage('LIMIT_FILE_SIZE', IMPORT_MAX_BYTES)))
  assert.ok(multerLimitMessage('OTHER', ATTACHMENT_MAX_BYTES).length > 0)
})
