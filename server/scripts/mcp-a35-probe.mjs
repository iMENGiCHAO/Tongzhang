import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const API = process.env.MCP_API_BASE;
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/mcp/server.js'],
  env: { ...process.env, MCP_API_BASE: API, MCP_USERNAME: 'admin', MCP_PASSWORD: 'Admin@123', MCP_QUOTA_PER_MINUTE: '3' },
});
const client = new Client({ name: 'probe', version: '1.0.0' });
await client.connect(transport);

// 1) 非法月份必须被拒绝
const bad = await client.callTool({ name: 'get_cash_flow', arguments: { year: 2026, month: 13 } }).catch((e) => ({ err: String(e?.message || e) }));
const badText = (bad?.content?.[0]?.text || bad?.err || '');
console.log('非法月份 →', badText.includes('参数不合法') || badText.includes('invalid') ? '已拒绝 ✅' : '未拒绝 ❌ ' + badText.slice(0, 120));

// 2) 未知参数必须被拒绝
const unknown = await client.callTool({ name: 'list_periods', arguments: { foo: 1 } }).catch((e) => ({ err: String(e?.message || e) }));
const uText = (unknown?.content?.[0]?.text || unknown?.err || '');
console.log('未知参数 →', uText.includes('参数不合法') || uText.includes('invalid') ? '已拒绝 ✅' : '未拒绝 ❌ ' + uText.slice(0, 120));

// 3) 配额:每分钟 3 次,第 4 次应被拒
for (let i = 0; i < 3; i++) await client.callTool({ name: 'query_arap_aging', arguments: {} }).catch(() => {});
const over = await client.callTool({ name: 'query_arap_aging', arguments: {} }).catch((e) => ({ err: String(e?.message || e) }));
const oText = (over?.content?.[0]?.text || over?.err || '');
console.log('超配额 →', oText.includes('频繁') || oText.includes('上限') ? '已拒绝 ✅' : '未拒绝 ❌ ' + oText.slice(0, 120));

await client.close();
process.exit(0);
