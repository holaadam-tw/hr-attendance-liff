#!/usr/bin/env node
// 會計查看連結（唯讀）：Edge allowlist、公司注入、token 管理與速率限制。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
let source = fs.readFileSync(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts'), 'utf8');
if (process.env.ACCOUNTANT_EDGE_TRUST_COMPANY === '1') {
  source = source.replace('{ p_company_id: companyId, ...rpcArgs }', '{ p_company_id: body.company_id, ...rpcArgs }');
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const A = '10000000-0000-0000-0000-000000000001';
const TOKEN_ID = '20000000-0000-0000-0000-000000000001';
const TOKEN = 'a'.repeat(43);
const LINE = 'U' + 'a'.repeat(32);
const env = key => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key' })[key];
const req = body => new Request('https://fn.test/line-push', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

function fakeFetch(options = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (url.includes('/oauth2/v2.1/verify')) return Response.json({ client_id: '2008962829', expires_in: 3600 });
    if (url.includes('/v2/profile')) return Response.json({ userId: LINE });
    if (url.includes('/rest/v1/rpc/')) {
      const fn = url.split('/').pop();
      if (fn === 'report_token_resolve') {
        return Response.json(options.invalidToken ? [] : [{ company_id: A, token_id: TOKEN_ID, label: '會計' }]);
      }
      if (fn === 'admin_report_token_create_verified') {
        return Response.json({ id: TOKEN_ID, label: body.p_label, report_token: TOKEN, expires_at: '2027-01-01T00:00:00Z' });
      }
      if (fn === 'admin_report_token_list_verified') return Response.json([{ id: TOKEN_ID, label: '會計' }]);
      if (fn === 'admin_report_token_revoke_verified') return Response.json({ success: true, id: TOKEN_ID });
      return Response.json({ fn, company_id: body.p_company_id, args: body });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetch, calls };
}

async function main() {
  console.log('\n=== 會計查看連結（唯讀） Edge ===');
  const handler = await import(pathToFileURL(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts')).href);
  const expected = ['report_daily_attendance','report_monthly_attendance','report_weekly_schedules','report_pending_makeups','report_anomalies'];
  check('allowlist 恰為五支唯讀報表', JSON.stringify(Object.keys(handler.REPORT_RPC_SPECS).sort()) === JSON.stringify(expected.sort()));
  check('公司參數只由 resolver 注入', source.includes("const companyId = uuidOrNull(tokenRow?.company_id)")
    && source.includes('callRpc(deps, fn, { p_company_id: companyId, ...rpcArgs })')
    && !source.includes('callRpc(deps, fn, { p_company_id: body.company_id, ...rpcArgs })'));

  for (const [fn, args] of [
    ['report_daily_attendance', { p_date: '2026-12-07' }],
    ['report_monthly_attendance', { p_year: 2026, p_month: 12 }],
    ['report_weekly_schedules', { p_start_date: '2026-12-07' }],
    ['report_pending_makeups', {}],
    ['report_anomalies', {}],
  ]) {
    handler.resetReportRateLimitsForTests();
    const fake = fakeFetch();
    const response = await handler.handleLinePush(req({ action: 'report_rpc', report_token: TOKEN, fn, args }), { fetch: fake.fetch, env });
    const output = await response.json();
    const rpc = fake.calls.filter(c => c.url.includes('/rest/v1/rpc/'));
    check(`${fn} 可讀且公司由 token 鎖定`, response.status === 200 && output.ok === true
      && rpc[0]?.url.endsWith('/report_token_resolve') && rpc[1]?.url.endsWith('/' + fn)
      && rpc[1]?.body.p_company_id === A);
    check(`${fn} 不呼叫 LINE 驗證`, !fake.calls.some(c => c.url.includes('line.me')));
  }

  for (const [name, body] of [
    ['未知函式', { action: 'report_rpc', report_token: TOKEN, fn: 'quick_check_in', args: {} }],
    ['嘗試帶公司', { action: 'report_rpc', report_token: TOKEN, fn: 'report_anomalies', args: { p_company_id: A } }],
    ['嘗試帶額外欄位', { action: 'report_rpc', report_token: TOKEN, fn: 'report_anomalies', args: {}, company_id: A }],
    ['無效日期', { action: 'report_rpc', report_token: TOKEN, fn: 'report_daily_attendance', args: { p_date: '2026-02-30' } }],
    ['無效月份', { action: 'report_rpc', report_token: TOKEN, fn: 'report_monthly_attendance', args: { p_year: 2026, p_month: 13 } }],
  ]) {
    handler.resetReportRateLimitsForTests();
    const fake = fakeFetch();
    const response = await handler.handleLinePush(req(body), { fetch: fake.fetch, env });
    check(`${name} 被擋在 RPC 前`, response.status === 400 && !fake.calls.some(c => c.url.includes('/rest/v1/rpc/')));
  }

  handler.resetReportRateLimitsForTests();
  let fake = fakeFetch({ invalidToken: true });
  let response = await handler.handleLinePush(req({ action: 'report_rpc', report_token: TOKEN, fn: 'report_anomalies', args: {} }), { fetch: fake.fetch, env });
  let output = await response.json();
  check('無效／過期／撤銷 token 回 401', response.status === 401 && output.code === 'invalid_report_token');

  handler.resetReportRateLimitsForTests();
  fake = fakeFetch();
  for (let i = 0; i < 60; i++) {
    response = await handler.handleLinePush(req({ action: 'report_rpc', report_token: TOKEN, fn: 'report_anomalies', args: {} }), { fetch: fake.fetch, env });
    if (response.status !== 200) break;
  }
  response = await handler.handleLinePush(req({ action: 'report_rpc', report_token: TOKEN, fn: 'report_anomalies', args: {} }), { fetch: fake.fetch, env });
  output = await response.json();
  check('同 token 每分鐘第 61 次回 429', response.status === 429 && output.code === 'rate_limited');

  for (const [action, extra, expectedFn] of [
    ['report_token_create', { label: '月報', expires_days: 90 }, 'admin_report_token_create_verified'],
    ['report_token_list', {}, 'admin_report_token_list_verified'],
    ['report_token_revoke', { token_id: TOKEN_ID }, 'admin_report_token_revoke_verified'],
  ]) {
    const adminFake = fakeFetch();
    response = await handler.handleLinePush(req({ action, liff_access_token: 'valid', company_id: A, ...extra }), { fetch: adminFake.fetch, env });
    const rpc = adminFake.calls.find(c => c.url.endsWith('/' + expectedFn));
    check(`${action} 必須先經 LINE 驗證並注入 userId`, response.status === 200
      && adminFake.calls.some(c => c.url.includes('/oauth2/v2.1/verify'))
      && adminFake.calls.some(c => c.url.includes('/v2/profile'))
      && rpc?.body.p_line_user_id === LINE && rpc.body.p_company_id === A);
  }

  if (!process.env.ACCOUNTANT_EDGE_MUTATION_CHILD) {
    const child = spawnSync(process.execPath, [__filename], {
      encoding: 'utf8', env: { ...process.env, ACCOUNTANT_EDGE_MUTATION_CHILD: '1', ACCOUNTANT_EDGE_TRUST_COMPANY: '1' }
    });
    check('反向測試可攔截呼叫端指定公司', child.status !== 0);
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exitCode = fail ? 1 : 0;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
