#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations', '164_planb_batch4_punch_verified.sql'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const COMPANY = '10000000-0000-0000-0000-000000000001';
const LINE = 'U' + 'a'.repeat(32);
const PHOTO = 'https://db.test/storage/v1/object/public/selfies/test.jpg';
const env = key => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key' })[key];

function request(body) {
  return new Request('https://fn.test/line-push', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'self_rpc', liff_access_token: 'valid', ...body }),
  });
}

function fakeFetch(rpcResponder = () => ({ status: 200, body: { success: true } })) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (url.includes('/oauth2/v2.1/verify')) return Response.json({ client_id: '2008962829', expires_in: 3600 });
    if (url.includes('/v2/profile')) return Response.json({ userId: LINE });
    if (url.includes('/rest/v1/rpc/')) {
      const answer = rpcResponder(url.split('/').pop(), body);
      return Response.json(answer.body, { status: answer.status });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetch, calls };
}

function sqlSignatures(sql) {
  const out = {};
  const re = /CREATE OR REPLACE FUNCTION public\.(\w+)_verified\(([\s\S]*?)\)\s+RETURNS/g;
  let match;
  while ((match = re.exec(sql))) {
    const params = match[2].split(',').map(value => value.trim().replace(/\s+/g, ' ')).map(definition => {
      const parsed = definition.match(/^(p_\w+)\s+(.+)$/);
      if (!parsed) throw new Error(`cannot parse ${definition}`);
      return { name: parsed[1], sqlType: parsed[2], required: true };
    }).filter(param => param.name !== 'p_line_user_id');
    (out[match[1]] ||= []).push(params);
  }
  return out;
}

function edgeTypeForSql(sqlType) {
  if (sqlType === 'uuid') return 'uuid';
  if (sqlType === 'date') return 'date';
  if (/^time /.test(sqlType)) return 'time';
  if (sqlType === 'integer') return 'integer';
  if (sqlType === 'numeric' || sqlType === 'double precision') return 'number';
  if (sqlType === 'jsonb') return 'jsonb';
  if (sqlType === 'text') return 'text';
  throw new Error(`unmapped SQL type ${sqlType}`);
}

function normalizedSqlSignatures(items) {
  return items.map(params => params.map(param => ({ name: param.name, type: edgeTypeForSql(param.sqlType), required: true }))
    .sort((a, b) => a.name.localeCompare(b.name)));
}
function normalizedEdgeSignatures(spec) {
  return spec.signatures.map(item => Object.entries(item.params).map(([name, param]) => ({
    name, type: param.type, required: param.required === true,
  })).sort((a, b) => a.name.localeCompare(b.name)));
}

function sample(name, spec) {
  if (name === 'p_photo_url') return PHOTO;
  if (name === 'p_device_id') return 'Mozilla/5.0 test';
  if (name === 'p_latitude') return 25;
  if (name === 'p_longitude') return 121;
  if (name === 'p_detail') return { source: 'test' };
  if (name === 'p_note') return null;
  if (spec.type === 'uuid') return COMPANY;
  if (spec.type === 'date') return '2026-11-28';
  if (spec.type === 'time') return '08:00';
  if (spec.type === 'integer') return 10;
  if (spec.type === 'number') return 1;
  if (spec.type === 'text') return spec.allowed?.[0] || 'test';
  return {};
}

(async () => {
  console.log('\n=== Plan B 第四批 line-push self_rpc ===');
  const handler = await import(pathToFileURL(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts')).href);
  const parsed = sqlSignatures(migration);
  const names = [...handler.PUNCH_SELF_RPC_NAMES];
  check('第四批 Edge 白名單恰為 5 支', names.length === 5 && new Set(names).size === 5, names.join(', '));
  check('migration 與第四批 Edge 函式名稱完全一致',
    JSON.stringify(Object.keys(parsed).sort()) === JSON.stringify([...names].sort()));
  for (const fn of names) {
    check(`${fn} 參數名稱／型別／必填與 164 一致`,
      JSON.stringify(normalizedSqlSignatures(parsed[fn] || [])) === JSON.stringify(normalizedEdgeSignatures(handler.SELF_RPC_SPECS[fn])));
  }

  for (const fn of names) {
    const spec = handler.SELF_RPC_SPECS[fn];
    const selected = spec.signatures[0];
    const args = {};
    for (const [name, param] of Object.entries(selected.params)) {
      if (name !== 'p_company_id') args[name] = sample(name, param);
    }
    const needsCompany = Object.hasOwn(selected.params, 'p_company_id');
    const fake = fakeFetch();
    const response = await handler.handleLinePush(request({ ...(needsCompany ? { company_id: COMPANY } : {}), fn, args }), { fetch: fake.fetch, env });
    const rpc = fake.calls.find(call => call.url.includes('/rest/v1/rpc/'));
    check(`${fn} 只呼叫 verified 並由 Edge 注入 LINE`, response.status === 200
      && rpc?.url.endsWith(`/rpc/${fn}_verified`) && rpc.body.p_line_user_id === LINE
      && (!needsCompany || rpc.body.p_company_id === COMPANY));
  }

  const quickArgs = {
    p_latitude: 25, p_longitude: 121, p_photo_url: PHOTO,
    p_device_id: 'test', p_action: 'check_in',
  };
  const logArgs = {
    p_punch_type: 'check_in', p_stage: 'rpc', p_failure_code: 'test',
    p_outcome: 'blocked', p_detail: { value: 'x' },
  };
  const submitArgs = {
    p_punch_date: '2026-11-28', p_punch_type: 'clock_in', p_punch_time: '08:00',
    p_reason: 'test', p_note: null,
  };
  for (const [label, body] of [
    ['未知參數', { fn: 'quick_check_in', args: { ...quickArgs, surprise: true } }],
    ['夾帶 p_line_user_id', { fn: 'quick_check_in', args: { ...quickArgs, p_line_user_id: 'Uspoof' } }],
    ['照片非本專案 selfies', { fn: 'quick_check_in', args: { ...quickArgs, p_photo_url: 'https://evil.test/a.jpg' } }],
    ['照片 bucket 錯誤', { fn: 'quick_check_in', args: { ...quickArgs, p_photo_url: 'https://db.test/storage/v1/object/public/other/a.jpg' } }],
    ['緯度越界', { fn: 'quick_check_in', args: { ...quickArgs, p_latitude: 91 } }],
    ['經度越界', { fn: 'quick_check_in', args: { ...quickArgs, p_longitude: -181 } }],
    ['座標型別錯誤', { fn: 'quick_check_in', args: { ...quickArgs, p_latitude: '25' } }],
    ['device_id 過長', { fn: 'quick_check_in', args: { ...quickArgs, p_device_id: 'x'.repeat(501) } }],
    ['action 列舉錯誤', { fn: 'quick_check_in', args: { ...quickArgs, p_action: 'auto' } }],
    ['failure detail 過大', { company_id: COMPANY, fn: 'log_checkin_failure', args: { ...logArgs, p_detail: { value: 'x'.repeat(17000) } } }],
    ['submit company 缺失', { fn: 'submit_makeup_punch', args: submitArgs }],
    ['get company 缺失', { fn: 'get_my_makeup_requests', args: { p_limit: 10 } }],
  ]) {
    const fake = fakeFetch();
    const response = await handler.handleLinePush(request(body), { fetch: fake.fetch, env });
    check(`${label}回 400 且不碰 RPC`, response.status === 400 && !fake.calls.some(call => call.url.includes('/rest/v1/rpc/')));
  }

  let fake = fakeFetch();
  let response = await handler.handleLinePush(request({ fn: 'quick_check_in', args: { ...quickArgs, p_photo_url: null } }), { fetch: fake.fetch, env });
  check('照片 null 合法且仍走 verified', response.status === 200
    && fake.calls.some(call => call.url.endsWith('/rpc/quick_check_in_verified')));

  fake = fakeFetch(() => ({ status: 404, body: { code: 'PGRST202', message: 'not found' } }));
  response = await handler.handleLinePush(request({ fn: 'quick_check_in', args: quickArgs }), { fetch: fake.fetch, env });
  const missing = await response.json();
  check('第四批 wrapper 缺少時明確回 db_not_migrated 164', response.status === 503
    && missing.code === 'db_not_migrated' && /164/.test(missing.error));

  fake = fakeFetch();
  response = await handler.handleLinePush(request({ fn: 'get_my_current_salary', args: {} }), { fetch: fake.fetch, env });
  check('第三批 self_rpc 行為未變且仍標 migration 163', response.status === 200
    && fake.calls.some(call => call.url.endsWith('/rpc/get_my_current_salary_verified')));
  check('既有 admin 白名單與第四批 5 支打卡函式數量不變',
    Object.keys(handler.ADMIN_RPC_SPECS).length === 29
      && handler.PUNCH_SELF_RPC_NAMES.length === 5
      && handler.PUNCH_SELF_RPC_NAMES.every(fn => Object.hasOwn(handler.SELF_RPC_SPECS, fn)));

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exitCode = fail ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

