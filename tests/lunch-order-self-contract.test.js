#!/usr/bin/env node
// 便當訂單寫入改走 LINE 驗證：Edge／前端契約與突變防護。
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const mutation = process.env.LUNCH166_CONTRACT_MUTATION || '';
let services = read('services.html');
let checkin = read('checkin.html');

if (mutation === 'direct_write') services += "\nsb.from('lunch_orders').update({ status: 'ordered' });";
if (mutation === 'missing_param') services = services.replace('p_special_requirements: null,', 'p_missing_special_requirements: null,');
if (mutation === 'auto_relogin') services = services.replace('{ autoRelogin: true }', '{ autoRelogin: false }');
if (mutation === 'punch_flow') checkin = checkin.replace("window.location.href = 'services.html';", "window.location.href = 'index.html';");

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const COMPANY = '10000000-0000-0000-0000-000000000001';
const LINE = 'U' + 'a'.repeat(32);
const env = key => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key' })[key];
function request(args, extra = {}) {
  return new Request('https://fn.test/line-push', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'self_rpc', liff_access_token: 'valid', company_id: COMPANY,
      fn: 'lunch_order_self_save', args, ...extra,
    }),
  });
}
function fakeFetch(responder = () => ({ status: 200, body: { success: true } })) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (url.includes('/oauth2/v2.1/verify')) return Response.json({ client_id: '2008962829', expires_in: 3600 });
    if (url.includes('/v2/profile')) return Response.json({ userId: LINE });
    if (url.includes('/rest/v1/rpc/')) {
      const answer = responder(url.split('/').pop(), body);
      return Response.json(answer.body, { status: answer.status });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetch, calls };
}
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`) >= 0
    ? source.indexOf(`function ${name}(`) : source.indexOf(`async function ${name}(`);
  if (start < 0) throw new Error(`找不到 ${name}`);
  const brace = source.indexOf('{', source.indexOf(')', start));
  let depth = 0, quote = '', escaped = false;
  for (let i = brace; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === "'" || char === '"' || char === '`') { quote = char; continue; }
    if (char === '{') depth++;
    if (char === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} 未閉合`);
}

(async () => {
  console.log('\n=== 便當訂單寫入改走 LINE 驗證契約 ===');
  const handler = await import(pathToFileURL(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts')).href);
  const spec = handler.SELF_RPC_SPECS.lunch_order_self_save?.signatures?.[0]?.params;
  check('Edge 白名單包含唯一嚴格簽章', Boolean(spec) && Object.keys(spec).sort().join(',') === [
    'p_action', 'p_company_id', 'p_is_vegetarian', 'p_notes', 'p_order_date', 'p_special_requirements',
  ].sort().join(','));
  check('Edge 使用真正 date／boolean／enum／500 字限制', spec?.p_order_date?.type === 'date'
    && spec?.p_is_vegetarian?.type === 'boolean'
    && JSON.stringify(spec?.p_action?.allowed) === JSON.stringify(['order', 'modify', 'cancel'])
    && spec?.p_notes?.maxLength === 500 && spec?.p_special_requirements?.maxLength === 500);

  const validArgs = {
    p_order_date: '2026-12-09', p_action: 'order', p_is_vegetarian: false,
    p_special_requirements: null, p_notes: '少飯',
  };
  let fake = fakeFetch();
  let response = await handler.handleLinePush(request(validArgs), { fetch: fake.fetch, env });
  let rpc = fake.calls.find(call => call.url.includes('/rest/v1/rpc/'));
  check('合法請求只路由 verified 且由 Edge 注入 LINE／公司', response.status === 200
    && rpc?.url.endsWith('/rpc/lunch_order_self_save_verified')
    && rpc.body.p_line_user_id === LINE && rpc.body.p_company_id === COMPANY
    && !Object.hasOwn(rpc.body, 'p_employee_id'), JSON.stringify(rpc?.body));

  // 12/9 事故回歸：前端 checkin／services 的訂購與修改都送 p_notes: ''，空字串必須放行
  for (const [label, args] of [
    ['打卡後訂便當（備註空字串）', { ...validArgs, p_notes: '' }],
    ['便當頁修改（備註空字串）', { ...validArgs, p_action: 'modify', p_notes: '' }],
    ['特殊需求空字串', { ...validArgs, p_special_requirements: '', p_notes: '' }],
  ]) {
    fake = fakeFetch();
    response = await handler.handleLinePush(request(args), { fetch: fake.fetch, env });
    check(`${label}回 200 並呼叫 verified`, response.status === 200
      && fake.calls.some(call => call.url.endsWith('/rpc/lunch_order_self_save_verified')), String(response.status));
  }

  const invalid = [
    ['不存在日期', { ...validArgs, p_order_date: '2026-02-30' }],
    ['日期不是字串', { ...validArgs, p_order_date: 20261209 }],
    ['未知 action', { ...validArgs, p_action: 'proxy' }],
    ['素食不是 boolean', { ...validArgs, p_is_vegetarian: 'false' }],
    ['備註過長', { ...validArgs, p_notes: 'x'.repeat(501) }],
    ['缺必要欄位', { p_order_date: '2026-12-09', p_action: 'order' }],
    ['夾帶員工 ID', { ...validArgs, p_employee_id: '20000000-0000-0000-0000-000000000001' }],
    ['夾帶 LINE ID', { ...validArgs, p_line_user_id: 'Uspoof' }],
  ];
  for (const [label, args] of invalid) {
    fake = fakeFetch();
    response = await handler.handleLinePush(request(args), { fetch: fake.fetch, env });
    check(`${label}回 400 且不碰 RPC`, response.status === 400
      && !fake.calls.some(call => call.url.includes('/rest/v1/rpc/')));
  }
  fake = fakeFetch(() => ({ status: 404, body: { code: 'PGRST202', message: 'not found' } }));
  response = await handler.handleLinePush(request(validArgs), { fetch: fake.fetch, env });
  const missing = await response.json();
  check('缺函式時明確標示 migration 166', response.status === 503
    && missing.code === 'db_not_migrated' && /166/.test(missing.error));

  const directWrite = /from\(\s*['"]lunch_orders['"]\s*\)\s*\.(?:insert|upsert|update|delete)\s*\(/;
  check('services 與 checkin 不再直接寫 lunch_orders', !directWrite.test(services) && !directWrite.test(checkin));
  const serviceCalls = services.match(/callSelfRpc\(\s*['"]lunch_order_self_save['"]/g) || [];
  const checkinCalls = checkin.match(/callSelfRpc\(\s*['"]lunch_order_self_save['"]/g) || [];
  check('五個既有寫入點全改走 callSelfRpc', serviceCalls.length === 3 && checkinCalls.length === 2,
    `services=${serviceCalls.length}, checkin=${checkinCalls.length}`);
  for (const [file, source, expected] of [['services', services, 3], ['checkin', checkin, 2]]) {
    const blocks = [...source.matchAll(/callSelfRpc\(\s*['"]lunch_order_self_save['"]\s*,\s*\{([\s\S]*?)\}\s*,\s*\{\s*autoRelogin:\s*true\s*\}\s*\)/g)];
    check(`${file} 每次寫入均帶完整參數與 autoRelogin`, blocks.length === expected && blocks.every(match => [
      'p_company_id', 'p_order_date', 'p_action', 'p_is_vegetarian', 'p_special_requirements', 'p_notes',
    ].every(name => new RegExp(`\\b${name}\\s*:`).test(match[1]))));
  }
  const successFlow = extractFunction(checkin, 'showCheckInSuccess');
  check('上班打卡成功後的便當判斷與 services 跳轉保留', /checkShouldGoLunch\(\)/.test(successFlow)
    && /window\.location\.href\s*=\s*['"]services\.html['"]/.test(successFlow));
  const confirmFlow = extractFunction(checkin, 'confirmLunch');
  check('彈窗仍須使用者二次確認後才送出', /if\s*\(!confirm\(/.test(confirmFlow)
    && (confirmFlow.match(/callSelfRpc\(/g) || []).length === 2);
  check('既有打卡 rollout 呼叫點未被便當改動',
    (checkin.match(/callPunchRpcWithRollout\(\s*['"]quick_check_in['"]/g) || []).length === 1
      && (checkin.match(/callPunchRpcWithRollout\(\s*['"]quick_check_out_after_clock_in_makeup['"]/g) || []).length === 1
      && (checkin.match(/callPunchRpcWithRollout\(\s*['"]submit_makeup_punch['"]/g) || []).length === 1);

  if (!mutation) {
    for (const kind of ['direct_write', 'missing_param', 'auto_relogin', 'punch_flow']) {
      const child = spawnSync(process.execPath, [__filename], {
        cwd: root, encoding: 'utf8', env: { ...process.env, LUNCH166_CONTRACT_MUTATION: kind },
      });
      check(`突變 ${kind} 可被測試抓到`, child.status !== 0);
    }
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exitCode = fail ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
