export interface ParsedStatementRow {
  date: Date
  amount: number
  memo: string
  rowNo: number
}

const MAX_ROWS = 10000

function parseRows(csv: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const pushField = () => { row.push(field.trim()); field = '' }
  const pushRow = () => { pushField(); if (row.some((v) => v !== '')) rows.push(row); row = [] }
  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i]
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') { field += '"'; i += 1; continue }
      if (ch === '"') { quoted = false; continue }
      field += ch
      continue
    }
    if (ch === '"') { quoted = true; continue }
    if (ch === ',') { pushField(); continue }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csv[i + 1] === '\n') i += 1
      pushRow()
      continue
    }
    field += ch
  }
  if (quoted) throw new Error('CSV 存在未闭合引号')
  pushRow()
  return rows
}

function parseDate(raw: string, rowNo: number): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!match) throw new Error(`第 ${rowNo} 行日期格式必须为 YYYY-MM-DD`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`第 ${rowNo} 行日期不存在`)
  }
  return date
}

function parseAmount(raw: string, rowNo: number): number {
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw)) {
    throw new Error(`第 ${rowNo} 行金额须为最多两位小数的数字`)
  }
  const amount = Number(raw.replace(/,/g, ''))
  if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 1e12) {
    throw new Error(`第 ${rowNo} 行金额必须为非零且绝对值不超过 1 万亿`)
  }
  return Math.round(amount * 100) / 100
}

/** 解析标准银行 CSV:日期,金额,摘要(或 date,amount,memo)。任何非法行使整批失败。 */
export function parseStatementCsv(csv: string): ParsedStatementRow[] {
  const rows = parseRows(csv)
  if (rows.length < 2) throw new Error('CSV 必须包含表头和至少一行数据')
  const header = rows[0].map((v) => v.toLowerCase())
  const chinese = header[0] === '日期' && header[1] === '金额' && header[2] === '摘要'
  const english = header[0] === 'date' && header[1] === 'amount' && header[2] === 'memo'
  if (!chinese && !english) throw new Error('CSV 表头必须为 日期,金额,摘要 或 date,amount,memo')
  if (rows.length - 1 > MAX_ROWS) throw new Error(`单次最多导入 ${MAX_ROWS} 行`)
  return rows.slice(1).map((cols, index) => {
    const rowNo = index + 2
    if (cols.length !== 3) throw new Error(`第 ${rowNo} 行必须恰好包含日期、金额、摘要三列`)
    if (cols[2].length > 500) throw new Error(`第 ${rowNo} 行摘要不能超过 500 字`)
    return { date: parseDate(cols[0], rowNo), amount: parseAmount(cols[1], rowNo), memo: cols[2], rowNo }
  })
}
