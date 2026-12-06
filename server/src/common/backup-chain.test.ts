import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CRITICAL_TABLES,
  backupArtifact,
  backupFileName,
  cronLine,
  cronToSystemdOnCalendar,
  formatSha256File,
  majorOfToolVersion,
  parseSha256File,
  pgToolCandidates,
  samePgMajor,
  selectPgTool,
  sha256Matches,
  verifyBackupIntegrity,
} from './backup-chain'

const HEX = 'a'.repeat(64)
const HEX2 = 'b'.repeat(64)

test('备份链:备份文件名带时间戳且可排序', () => {
  const name = backupFileName(new Date('2026-12-06T03:04:05.678Z'))
  assert.match(name, /^fm-backup-2026-12-06T03-04-05\.dump\.gz$/)
})

test('备份链:产物文件名包含 sha256 校验文件', () => {
  const art = backupArtifact('fm-backup-x.sql.gz')
  assert.deepEqual(art, {
    fileName: 'fm-backup-x.sql.gz',
    checksumFileName: 'fm-backup-x.sql.gz.sha256',
  })
})

test('备份链:解析 sha256 校验文件(sha256sum 兼容格式)', () => {
  const raw = formatSha256File('b.sql.gz', HEX)
  const entry = parseSha256File(raw, 'b.sql.gz')
  assert.deepEqual(entry, { fileName: 'b.sql.gz', sha256: HEX })
})

test('备份链:解析 sha256 校验文件支持二进制模式星号前缀', () => {
  const entry = parseSha256File(`${HEX} *b.sql.gz\n`, 'b.sql.gz')
  assert.deepEqual(entry, { fileName: 'b.sql.gz', sha256: HEX })
})

test('备份链:校验文件文件名不匹配时判定为非法', () => {
  const entry = parseSha256File(formatSha256File('other.sql.gz', HEX), 'b.sql.gz')
  assert.equal(entry, null)
})

test('备份链:校验文件内容畸形时判定为非法', () => {
  assert.equal(parseSha256File('not-a-hash  b.sql.gz'), null)
  assert.equal(parseSha256File(''), null)
  assert.equal(parseSha256File(`${HEX}  a.sql.gz\n${HEX2}  b.sql.gz`), null)
})

test('备份链:摘要比较大小写不敏感且长度必须为 64', () => {
  assert.equal(sha256Matches(HEX, HEX.toUpperCase()), true)
  assert.equal(sha256Matches(HEX, HEX2), false)
  assert.equal(sha256Matches('abc', 'abc'), false)
})

test('备份链:完整性校验通过(每个备份都有匹配的 sha256)', () => {
  const report = verifyBackupIntegrity(
    [{ fileName: 'b1.sql.gz', sha256: HEX }],
    [{ fileName: 'b1.sql.gz.sha256', content: formatSha256File('b1.sql.gz', HEX) }],
  )
  assert.equal(report.ok, true)
  assert.deepEqual(report.missingChecksum, [])
  assert.deepEqual(report.mismatched, [])
  assert.deepEqual(report.malformed, [])
})

test('备份链:缺少校验文件的备份被判定为不完整', () => {
  const report = verifyBackupIntegrity(
    [{ fileName: 'b1.sql.gz', sha256: HEX }],
    [],
  )
  assert.equal(report.ok, false)
  assert.deepEqual(report.missingChecksum, ['b1.sql.gz'])
})

test('备份链:校验文件摘要与实际不符时判定为损坏', () => {
  const report = verifyBackupIntegrity(
    [{ fileName: 'b1.sql.gz', sha256: HEX2 }],
    [{ fileName: 'b1.sql.gz.sha256', content: formatSha256File('b1.sql.gz', HEX) }],
  )
  assert.equal(report.ok, false)
  assert.deepEqual(report.mismatched, ['b1.sql.gz'])
})

test('备份链:校验文件格式非法时判定为损坏', () => {
  const report = verifyBackupIntegrity(
    [{ fileName: 'b1.sql.gz', sha256: HEX }],
    [{ fileName: 'b1.sql.gz.sha256', content: 'garbage' }],
  )
  assert.equal(report.ok, false)
  assert.deepEqual(report.malformed, ['b1.sql.gz.sha256'])
})

test('备份链:cron 转 systemd OnCalendar 正确(每天)', () => {
  assert.equal(cronToSystemdOnCalendar('0 3 * * *'), '*-*-* 03:00:00')
})

test('备份链:cron 转 systemd OnCalendar 必须保留星期(不能退化成每天)', () => {
  assert.equal(cronToSystemdOnCalendar('0 3 * * 1'), 'Mon *-*-* 03:00:00')
  assert.equal(cronToSystemdOnCalendar('0 4 * * 0'), 'Sun *-*-* 04:00:00')
  assert.equal(cronToSystemdOnCalendar('0 4 * * 7'), 'Sun *-*-* 04:00:00')
  assert.equal(cronToSystemdOnCalendar('0 5 * * 0,3'), 'Sun,Wed *-*-* 05:00:00')
  assert.equal(cronToSystemdOnCalendar('30 2 * * 1-5'), 'Mon..Fri *-*-* 02:30:00')
})

test('备份链:cron 星期字段非法时抛出异常', () => {
  assert.throws(() => cronToSystemdOnCalendar('0 3 * * 9'), /星期/)
  assert.throws(() => cronToSystemdOnCalendar('0 3 * * */2'), /星期/)
})

test('备份链:cron 表达式字段数错误时抛出异常', () => {
  assert.throws(() => cronToSystemdOnCalendar('0 3 * *'), /格式错误/)
  assert.throws(() => cronLine('bad', 'cmd'), /格式错误/)
})

test('备份链:cron 行拼接正确', () => {
  assert.equal(cronLine('0 3 * * *', '/opt/tz/backup.sh'), '0 3 * * * /opt/tz/backup.sh')
})

test('备份链:pg 工具候选按显式目录→同主版本→Postgres.app→PATH 排序', () => {
  const cands = pgToolCandidates('16', 'pg_dump', '/custom/bin')
  assert.equal(cands[0].path, '/custom/bin/pg_dump')
  assert.equal(cands[0].source, 'explicit')
  assert.ok(cands.some((c) => c.path === '/usr/local/opt/postgresql@16/bin/pg_dump' && c.source === 'versioned'))
  assert.ok(cands.some((c) => c.path === '/opt/homebrew/opt/postgresql@16/bin/pg_dump'))
  assert.ok(cands.some((c) => c.source === 'postgres-app'))
  assert.equal(cands[cands.length - 1].source, 'path')
})

test('备份链:pg 工具选择命中已存在的同主版本候选', () => {
  const cands = pgToolCandidates('16', 'pg_dump')
  const picked = selectPgTool(cands, (p) => p === '/usr/local/opt/postgresql@16/bin/pg_dump')
  assert.equal(picked?.path, '/usr/local/opt/postgresql@16/bin/pg_dump')
  assert.equal(picked?.major, '16')
})

test('备份链:pg 工具候选都不存在且不允许 PATH 兜底时返回 null', () => {
  const cands = pgToolCandidates('16', 'pg_dump')
  const picked = selectPgTool(cands, () => false, { allowPathFallback: false })
  assert.equal(picked, null)
})

test('备份链:解析 pg 工具版本主版本号', () => {
  assert.equal(majorOfToolVersion('pg_dump (PostgreSQL) 16.15 (Homebrew)'), '16')
  assert.equal(majorOfToolVersion('pg_restore (PostgreSQL) 14.24 (Homebrew)'), '14')
  assert.equal(majorOfToolVersion('unknown'), null)
})

test('备份链:pg 工具与数据库主版本不一致时判定为不可用', () => {
  assert.equal(samePgMajor('16', '16'), true)
  assert.equal(samePgMajor('16', '14'), false)
  assert.equal(samePgMajor('16', null), false)
  assert.equal(samePgMajor(null, null), false)
})
test('备份链:关键表清单为合法 SQL 标识符且非空', () => {
  assert.ok(CRITICAL_TABLES.length > 0)
  for (const table of CRITICAL_TABLES) {
    assert.match(table, /^[A-Za-z_][A-Za-z0-9_]*$/)
  }
})
