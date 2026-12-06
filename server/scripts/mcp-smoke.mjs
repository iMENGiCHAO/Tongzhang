/**
 * MCP Server 冒烟测试:
 * 用官方 SDK Client 以 stdio 方式拉起 MCP server 子进程,
 * 走真实 JSON-RPC 协议验证 initialize → tools/list → **全部 10 个工具**逐个调用。
 *
 * A39:原脚本只覆盖 6 个工具,另外 4 个(get_balance_sheet / get_income_statement /
 * query_arap_aging / query_expense_claims)从未被冒烟,等于没测。
 * 现在要求:tools/list 返回的工具**全部**被调用成功,结尾打印「实际覆盖 N/M」,
 * 覆盖不全直接非零退出。
 *
 * 前置:通账 Tongzhang Books 后端已运行于 API_BASE(默认 127.0.0.1:3100)。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const API_BASE = process.env.MCP_API_BASE || 'http://127.0.0.1:3100/api/v1';
// A39:冒烟要覆盖全部 10 个工具,包括看板 —— 演示「会计」角色没有 dashboard:view,
// 用它会把权限差异误报成工具故障。故默认用超管账号;部署校验请用 MCP_USERNAME 覆盖。
const MCP_USERNAME = process.env.MCP_USERNAME || 'admin';
const MCP_PASSWORD = process.env.MCP_PASSWORD || 'Admin@123';

const results = [];
const covered = new Set();
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
};

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/mcp/server.js'],
  env: {
    ...process.env,
    MCP_API_BASE: API_BASE,
    MCP_USERNAME,
    MCP_PASSWORD,
  },
});

const client = new Client({ name: 'tongzhang-smoke', version: '1.0.0' });
await client.connect(transport);

/** 调用一个工具并记录覆盖情况;失败不抛出,只记为未通过 */
async function callTool(name, args, verify) {
  try {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content?.[0]?.text || '';
    const ok = verify(text);
    if (ok) covered.add(name);
    check(name, ok, ok ? text.split('\n')[0].slice(0, 60) : text.split('\n')[0].slice(0, 100));
  } catch (e) {
    check(name, false, String(e?.message || e).slice(0, 100));
  }
}

// 1) tools/list
const tools = await client.listTools();
const toolNames = tools.tools.map((t) => t.name);
console.log(`========== MCP 冒烟(tools=${tools.tools.length}) ==========`);
check('工具数量 ≥ 10', tools.tools.length >= 10, `${tools.tools.length} 个: ${toolNames.join(', ')}`);

// 取一个进行中期间的 id(供报表类工具使用)
let periodId;
try {
  const login = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: MCP_USERNAME, password: MCP_PASSWORD }),
  }).then((r) => r.json());
  const tok = login?.data?.accessToken;
  const plist = await fetch(`${API_BASE}/periods`, { headers: { Authorization: `Bearer ${tok}` } }).then((r) => r.json());
  periodId = (plist?.data?.list || []).find((p) => p.status === 1)?.id ?? (plist?.data?.list || [])[0]?.id;
} catch {
  periodId = undefined;
}

// 2) list_periods
await callTool('list_periods', {}, (t) => t.includes('2026-') || t.includes('期间'));

// 3) get_dashboard
await callTool('get_dashboard', {}, (t) => t.length > 10 && !t.includes('失败'));

// 4) get_balance_sheet(A39 新增覆盖)
await callTool('get_balance_sheet', periodId ? { periodId } : {}, (t) => t.includes('资产负债表'));

// 5) get_income_statement(A39 新增覆盖)
await callTool('get_income_statement', periodId ? { periodId } : {}, (t) => t.includes('利润表'));

// 6) get_cash_flow(2026-02:种子态有现金流动)
await callTool('get_cash_flow', { year: 2026, month: 2 }, (t) => t.includes('现金流量表'));

// 7) query_subject_balances(一级折叠)
await callTool('query_subject_balances', { year: 2026, month: 2, level: 1 }, (t) => t.includes('科目余额表'));

// 8) query_vouchers
await callTool('query_vouchers', { page: 1, pageSize: 20 }, (t) => t.includes('凭证'));

// 9) query_arap_aging(A39 新增覆盖)
await callTool('query_arap_aging', {}, (t) => t.includes('账龄') || t.includes('应收'));

// 10) query_expense_claims(A39 新增覆盖)
await callTool('query_expense_claims', {}, (t) => t.includes('报销'));

// 11) create_voucher(写路径:AI 记账)
await callTool(
  'create_voucher',
  {
    date: '2026-02-15',
    memo: 'MCP 智能体冒烟记账',
    entries: [
      { summary: 'MCP 冒烟-办公费', subjectCode: '560201', debit: 123.45, departmentName: '综合部' },
      { summary: 'MCP 冒烟-办公费', subjectCode: '100201', credit: 123.45 },
    ],
  },
  (t) => t.includes('草稿'),
);

// 12) 记账后清理:走 API 删除(冒烟不留痕)
{
  const login = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: MCP_USERNAME, password: MCP_PASSWORD }),
  }).then((r) => r.json());
  const tok = login?.data?.accessToken;
  const list = await fetch(`${API_BASE}/vouchers?page=1&pageSize=100`, { headers: { Authorization: `Bearer ${tok}` } }).then((r) => r.json());
  const target = (list?.data?.list || []).find((v) => v.memo === 'MCP 智能体冒烟记账');
  if (target) {
    await fetch(`${API_BASE}/vouchers/${target.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } });
    check('清理冒烟凭证', true);
  } else {
    check('清理冒烟凭证', false, '未找到');
  }
}

await client.close();

// A39:覆盖率断言 —— 服务提供的工具必须全部被冒烟过
const missing = toolNames.filter((n) => !covered.has(n));
console.log(`========== MCP 冒烟结果:${results.filter((r) => r).length} / ${results.length} ==========`);
console.log(`工具覆盖:${covered.size} / ${toolNames.length}${missing.length ? '(未覆盖: ' + missing.join(', ') + ')' : '(全部覆盖)'}`);
if (missing.length) {
  console.error(`❌ 以下工具未被冒烟覆盖:${missing.join(', ')}`);
  process.exit(1);
}
const failed = results.filter((r) => !r).length;
if (failed) {
  console.error(`❌ 有 ${failed} 项检查未通过`);
  process.exit(1);
}
console.log('✅ MCP Server 全链路冒烟通过');
process.exit(0);
