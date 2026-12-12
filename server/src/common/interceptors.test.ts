import test from 'node:test'
import assert from 'node:assert/strict'
import { BadRequestException, HttpException, HttpStatus, PayloadTooLargeException } from '@nestjs/common'
import { AllExceptionsFilter, wrapBody } from './interceptors'

test('信封:业务对象自带 code 字段时仍必须包装,不能被误判为已包装', () => {
  const rule = { id: 1, code: 'timeout_reminder', name: '超时提醒', version: 1 }
  const wrapped: any = wrapBody(rule)
  assert.equal(wrapped.code, 0, '顶层 code 应为信封状态码')
  assert.deepEqual(wrapped.data, rule, '业务对象应完整放进 data')
})

test('信封:已包装响应保持原样', () => {
  const already = { code: 0, message: 'ok', data: { id: 1 } }
  assert.deepEqual(wrapBody(already), already)
})

test('信封:数组与原始值正常包装', () => {
  assert.deepEqual((wrapBody([1, 2]) as any).data, [1, 2])
  assert.equal((wrapBody(null) as any).data, null)
})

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

test('M12:其他 Multer 限制的 BadRequestException 返回 400 中文文案', () => {
  const result = catchException(new BadRequestException('Too many fields'))
  assert.equal(result.status, 400)
  assert.equal(result.payload.message, '文件上传被拒绝')
})

test('M12:原始 Multer LIMIT_FILE_SIZE 错误返回 413 中文文案', () => {
  const error = Object.assign(new Error('File too large'), { code: 'LIMIT_FILE_SIZE' })
  const result = catchException(error)
  assert.equal(result.status, 413)
  assert.match(result.payload.message, /10MB/)
})
