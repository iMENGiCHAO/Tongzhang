import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SystemController } from './system.controller'

/**
 * 备份下载回归测试(A7):
 * 下载端点必须把真实 .gz 字节直接写给客户端,
 * 不能被 EnvelopeInterceptor 二次包装成 {"code":0,...} JSON。
 *
 * 复现路径:controller 同步返回,拦截器在 headersSent 之前抢先 res.json()。
 */

function makeRes() {
  const chunks: Buffer[] = []
  const headers: Record<string, string> = {}
  let ended = false
  const res: any = {
    headersSent: false,
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = v },
    getHeader(k: string) { return headers[k.toLowerCase()] },
    write(chunk: Buffer) { chunks.push(Buffer.from(chunk)); return true },
    end(chunk?: Buffer) {
      if (chunk) chunks.push(Buffer.from(chunk))
      ended = true
      res.headersSent = true
      return res
    },
    send(chunk: Buffer) { return res.end(chunk) },
    status() { return res },
    json() { return res },
  }
  return { res, chunks, headers, ended: () => ended }
}

test('备份下载:返回真实 gz 字节而非 envelope JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-backup-'))
  const name = 'fm-backup-test.sql.gz'
  const payload = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x42, 0x42, 0x42, 0x42])
  writeFileSync(join(dir, name), payload)
  try {
    const svc = {
      backupPath: (n: string) => {
        if (n !== name) throw new Error('备份文件不存在')
        return join(dir, n)
      },
    }
    const controller = new SystemController(svc as any, {} as any)
    const { res, chunks } = makeRes()
    let marker: any = null
    try {
      await controller.download(name, res)
    } catch (e: any) {
      marker = e
    }
    // 必须抛 ResponseSentError 标记,拦截器才不会二次包装
    assert.equal(marker?.name, 'ResponseSentError', '应抛 ResponseSentError 标记')
    const body = Buffer.concat(chunks)
    assert.ok(body.length > 0, '响应体不应为空')
    assert.deepEqual(body, payload, '响应体应是原始 gz 字节')
    assert.notEqual(body.toString('utf8').includes('"code":0'), true, '不应返回 envelope JSON')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
