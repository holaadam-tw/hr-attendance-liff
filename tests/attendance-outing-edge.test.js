#!/usr/bin/env node
// 171：line-push 白名單、輸入驗證與身分注入。
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const COMPANY = '10000000-0000-0000-0000-000000000001';
const EMPLOYEE = '20000000-0000-0000-0000-000000000001';
const LINE = 'U' + 'a'.repeat(32);
const SUPABASE = 'https://db.test';
const PHOTO = `${SUPABASE}/storage/v1/object/public/selfies/outing.jpg`;
let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const env = key => ({ SUPABASE_URL: SUPABASE, SUPABASE_SERVICE_ROLE_KEY: 'service-key' })[key];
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
function req(body) {
  return new Request('https://fn.test/line-push', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}
const selfBody = args => ({ action: 'self_rpc', liff_access_token: 'valid', company_id: COMPANY, fn: 'attendance_outing_punch', args });

(async () => {
  console.log('\n=== 171 外出打卡 line-push ===');
  const handler = await import(pathToFileURL(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts')).href);
  const selfSpec = handler.SELF_RPC_SPECS.attendance_outing_punch?.signatures?.[0]?.params;
  check('本人外出 RPC 嚴格白名單完整', Object.keys(selfSpec || {}).sort().join(',') === [
    'p_action', 'p_company_id', 'p_latitude', 'p_longitude', 'p_photo_url',
  ].sort().join(','));
  check('外出動作、照片與 nullable 座標規格正確', JSON.stringify(selfSpec?.p_action?.allowed) === JSON.stringify(['out', 'return'])
    && selfSpec?.p_photo_url?.selfiesUrl === true && selfSpec?.p_photo_url?.nullable === true
    && selfSpec?.p_latitude?.nullable === true && selfSpec?.p_longitude?.nullable === true);
  check('本人與公司查詢白名單存在', Boolean(handler.SELF_RPC_SPECS.get_my_outings)
    && Boolean(handler.ADMIN_RPC_SPECS.get_company_outings));

  const valid = { p_action: 'out', p_photo_url: PHOTO, p_latitude: 25.1, p_longitude: 121.5 };
  let fake = fakeFetch();
  let response = await handler.handleLinePush(req(selfBody(valid)), { fetch: fake.fetch, env });
  let rpc = fake.calls.find(c => c.url.includes('/rest/v1/rpc/'));
  check('手機合法請求只呼叫 verified 並由 Edge 注入 LINE／公司', response.status === 200
    && rpc?.url.endsWith('/rpc/attendance_outing_punch_verified')
    && rpc.body.p_line_user_id === LINE && rpc.body.p_company_id === COMPANY
    && !Object.hasOwn(rpc.body, 'p_employee_id'), JSON.stringify(rpc?.body));

  fake = fakeFetch();
  response = await handler.handleLinePush(req(selfBody({ ...valid, p_photo_url: null, p_latitude: null, p_longitude: null })), { fetch: fake.fetch, env });
  rpc = fake.calls.find(c => c.url.includes('/rest/v1/rpc/'));
  check('手機無定位仍可送出 null 座標', response.status === 200 && rpc?.body.p_latitude === null && rpc?.body.p_longitude === null);

  const invalidSelf = [
    ['未知動作', { ...valid, p_action: 'checkout' }],
    ['照片非 selfies', { ...valid, p_photo_url: 'https://evil.invalid/x.jpg' }],
    ['緯度越界', { ...valid, p_latitude: 91 }],
    ['經度型別錯誤', { ...valid, p_longitude: '121.5' }],
    ['身分注入', { ...valid, p_line_user_id: 'Uspoof' }],
    ['員工注入', { ...valid, p_employee_id: EMPLOYEE }],
  ];
  for (const [label, args] of invalidSelf) {
    fake = fakeFetch();
    response = await handler.handleLinePush(req(selfBody(args)), { fetch: fake.fetch, env });
    check(`${label}回 400 且不碰 RPC`, response.status === 400 && !fake.calls.some(c => c.url.includes('/rest/v1/rpc/')));
  }

  fake = fakeFetch();
  response = await handler.handleLinePush(req({
    action: 'kiosk_outing', liff_access_token: 'valid', employee_id: EMPLOYEE,
    outing_action: 'return', photo_url: PHOTO, latitude: null, longitude: null,
  }), { fetch: fake.fetch, env });
  rpc = fake.calls.find(c => c.url.includes('/rest/v1/rpc/'));
  check('公務機外出不接受 company_id 且只路由 kiosk verified', response.status === 200
    && rpc?.url.endsWith('/rpc/kiosk_outing_punch_verified')
    && rpc.body.p_line_user_id === LINE && rpc.body.p_employee_id === EMPLOYEE
    && rpc.body.p_action === 'return' && !Object.hasOwn(rpc.body, 'p_company_id'), JSON.stringify(rpc?.body));

  const invalidKiosk = [
    ['公務機未知鍵', { debug: true }],
    ['公務機動作錯誤', { outing_action: 'check_out' }],
    ['公務機照片錯誤', { photo_url: 'https://evil.invalid/x.jpg' }],
    ['公務機座標越界', { latitude: -91 }],
  ];
  for (const [label, extra] of invalidKiosk) {
    fake = fakeFetch();
    response = await handler.handleLinePush(req({
      action: 'kiosk_outing', liff_access_token: 'valid', employee_id: EMPLOYEE,
      outing_action: 'out', photo_url: null, latitude: null, longitude: null, ...extra,
    }), { fetch: fake.fetch, env });
    check(`${label}被拒且不碰 RPC`, response.status === 400 && !fake.calls.some(c => c.url.includes('/rest/v1/rpc/')));
  }

  fake = fakeFetch(() => ({ status: 404, body: { code: 'PGRST202', message: 'not found' } }));
  response = await handler.handleLinePush(req(selfBody(valid)), { fetch: fake.fetch, env });
  let body = await response.json();
  check('手機函式缺少時標示 migration 171', response.status === 503 && body.code === 'db_not_migrated' && /171/.test(body.error));
  fake = fakeFetch(() => ({ status: 404, body: { code: 'PGRST202', message: 'not found' } }));
  response = await handler.handleLinePush(req({
    action: 'kiosk_outing', liff_access_token: 'valid', employee_id: EMPLOYEE,
    outing_action: 'out', photo_url: null, latitude: null, longitude: null,
  }), { fetch: fake.fetch, env });
  body = await response.json();
  check('公務機函式缺少時標示 migration 171', response.status === 503 && /171/.test(body.error));

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exitCode = fail ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
