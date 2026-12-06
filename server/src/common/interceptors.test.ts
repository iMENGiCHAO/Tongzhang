import test from 'node:test'
import assert from 'node:assert/strict'
import { HttpException, HttpStatus, PayloadTooLargeException } from '@nestjs/common'
import { AllExceptionsFilter } from './interceptors'

function catchException(exception: unknown, url = '/vouchers/42/attachments') {
  let status = 0
  let payload: any = null
  const res = {
    headersSent: false,
    status(code: number) {
      status = code
      return this
    },
    json(body: unknown) {
      payload = body
      return this
    },
  }
  const host = {
    switchToHttp() {
      return {
        getResponse: () => res,
        getRequest: () => ({ originalUrl: url, path: url }),
      }
    },
  } as any
  new AllExceptionsFilter().catch(exception, host)
  return { status, payload }
}

test('M12:非法 MIME 的 BadRequestException 返回 400 中文文案', () => {
  const result = catchException(new HttpException('仅支持 jpg/png/pdf 附件', HttpStatus.BAD_REQUEST))
  assert.equal(result.status, 400)
  assert.equal(result.payload.message, '仅支持 jpg/png/pdf 附件')
})

test('M12:附件超限的 HttpException 返回 413 和 10MB 中文文案', () => {
  const result = catchException(new PayloadTooLargeException('File too large'))
  assert.equal(result.status, 413)
  assert.match(result.payload.message, /10MB/)
  assert.match(result.payload.message, /文件超过大小限制/)
})

test('M12:导入超限的 HttpException 返回 413 和 5MB 中文文案', () => {
  const result = catchException(new PayloadTooLargeException('File too large'), '/vouchers/import')
  assert.equal(result.status, 413)
  assert.match(result.payload.message, /5MB/)
})
