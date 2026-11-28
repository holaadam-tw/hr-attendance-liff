#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const mutation = process.env.PLANB_LONG_LIVED_MUTATION || '';
const only = process.env.PLANB_LONG_LIVED_ONLY || '';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

let common = read('common.js');
let helper = read('modules/verified-rpc.js');
const htmlFiles = fs.readdirSync(root).filter(file => file.endsWith('.html')).sort();
const sources = new Map(htmlFiles.map(file => [file, read(file)]));
for (const file of fs.readdirSync(path.join(root, 'modules')).filter(file => file.endsWith('.js'))) {
  sources.set(`modules/${file}`, read(`modules/${file}`));
}
sources.set('common.js', common);
sources.set('i18n.js', read('i18n.js'));

if (mutation === 'quick_check_in') {
  sources.set('checkin.html', sources.get('checkin.html').replace("sb.rpc('quick_check_in'", "sb.rpc('quick_check_in_changed'"));
}
if (mutation === 'common_version') {
  for (const file of htmlFiles) {
    sources.set(file, sources.get(file).replace(/common\.js\?v=[^"'\s<]+/g, 'common.js?v=normalized-control-version'));
  }
  const first = htmlFiles.find(file => /common\.js\?v=/.test(sources.get(file)));
  sources.set(first, sources.get(first).replace(/common\.js\?v=[^"'\s<]+/, 'common.js?v=mutation-version'));
}
if (mutation === 'direct_rpc') {
  sources.set('salary.html', `${sources.get('salary.html')}\n<script>sb.rpc('get_my_payslip', {})</script>`);
}
if (mutation === 'company_list') {
  helper = helper.replace("'get_leave_history',", "'get_leave_history', 'mutation_only_fn',");
  sources.set('modules/verified-rpc.js', helper);
}

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  const selectors = {
    quick_check_in: name === 'checkin 保留直接 quick_check_in 路徑',
    common_version: name === '所有載入 common.js 的頁面使用同一版本',
    direct_rpc: name === '已換版前端不直接呼叫 29＋15 支受驗證 RPC',
    company_list: name === 'common 與 helper 的 SELF_RPC_COMPANY_FNS 一致',
  };
  if (only && !selectors[only]) return;
  if (ok) passed++; else failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function versionsFor(asset) {
  const refs = [];
  const pattern = new RegExp(`${asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\?v=([^"'\\s<]+)`, 'g');
  for (const file of htmlFiles) {
    for (const match of sources.get(file).matchAll(pattern)) refs.push({ file, version: match[1] });
  }
  return refs;
}

function parseLiteralCalls(source, callee) {
  const calls = [];
  const startPattern = new RegExp(`${callee}\\(\\s*['"]([^'"]+)['"]`, 'g');
  let match;
  while ((match = startPattern.exec(source))) {
    const open = source.indexOf('(', match.index);
    let depth = 0;
    let quote = '';
    let escaped = false;
    let end = -1;
    for (let i = open; i < source.length; i++) {
      const char = source[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === quote) quote = '';
        continue;
      }
      if (char === "'" || char === '"' || char === '`') { quote = char; continue; }
      if (char === '(') depth++;
      if (char === ')' && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) throw new Error(`${callee} 呼叫未閉合`);
    const expression = source.slice(match.index, end);
    calls.push({
      fn: match[1],
      params: [...new Set([...expression.matchAll(/\b(p_\w+)\s*:/g)].map(item => item[1]))],
    });
    startPattern.lastIndex = end;
  }
  return calls;
}

function extractSet(source, name) {
  const match = source.match(new RegExp(`${name}\\s*=\\s*new Set\\(\\[([\\s\\S]*?)\\]\\)`));
  return [...(match?.[1] || '').matchAll(/['"]([^'"]+)['"]/g)].map(item => item[1]).sort();
}

function extractFunction(source, name) {
  const start = [`async function ${name}(`, `function ${name}(`]
    .map(pattern => source.indexOf(pattern)).find(index => index >= 0);
  if (start == null) throw new Error(`找不到 ${name}`);
  const brace = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;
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
  throw new Error(`${name} 大括號未閉合`);
}

(async () => {
  console.log('\n=== Plan B 長期內容契約 ===');
  const handler = await import(pathToFileURL(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts')).href);
  const adminSpecs = handler.ADMIN_RPC_SPECS;
  const selfSpecs = handler.SELF_RPC_SPECS;
  const adminFns = Object.keys(adminSpecs);
  const selfFns = Object.keys(selfSpecs);

  const checkin = sources.get('checkin.html');
  const deferredCheckinFns = ['quick_check_in', 'quick_check_out_after_clock_in_makeup', 'log_checkin_failure', 'submit_makeup_punch'];
  for (const fn of deferredCheckinFns) {
    check(`checkin 保留直接 ${fn} 路徑`, new RegExp(`sb\\.rpc\\(\\s*['"]${fn}['"]`).test(checkin));
  }

  const pending = extractFunction(common, 'loadTodayPendingMakeups');
  const submit = extractFunction(common, 'submitMakeupPunch');
  const history = extractFunction(common, 'loadMakeupHistory');
  check('common 保留兩個 get_my_makeup_requests 呼叫', [pending, history]
    .filter(body => /sb\.rpc\(\s*['"]get_my_makeup_requests['"]/.test(body)).length === 2);
  check('待審與歷史查詢保留公司與各自筆數限制', /p_company_id\s*:/.test(pending) && /p_limit\s*:\s*50/.test(pending)
    && /p_company_id\s*:/.test(history) && /p_limit\s*:\s*10/.test(history));
  check('common 保留 submit_makeup_punch 直接路徑與必要參數', /sb\.rpc\(\s*['"]submit_makeup_punch['"]/.test(submit)
    && ['p_line_user_id', 'p_punch_date', 'p_punch_type', 'p_punch_time', 'p_reason', 'p_note', 'p_company_id']
      .every(name => new RegExp(`\\b${name}\\s*:`).test(submit)));

  const commonRefs = versionsFor('common.js');
  const helperRefs = versionsFor('modules/verified-rpc.js');
  const commonVersions = [...new Set(commonRefs.map(ref => ref.version))];
  const helperVersions = [...new Set(helperRefs.map(ref => ref.version))];
  check('所有載入 common.js 的頁面使用同一版本', commonRefs.length > 0 && commonVersions.length === 1,
    commonRefs.map(ref => `${ref.file}:${ref.version}`).join(', '));
  check('所有載入 verified-rpc.js 的頁面使用同一版本', helperRefs.length > 0 && helperVersions.length === 1,
    helperRefs.map(ref => `${ref.file}:${ref.version}`).join(', '));
  const checkinCommon = commonRefs.find(ref => ref.file === 'checkin.html')?.version;
  const checkinI18n = [...sources.get('checkin.html').matchAll(/i18n\.js\?v=([^"'\s<]+)/g)][0]?.[1];
  check('checkin 的 i18n 與 common 版本一致', Boolean(checkinCommon) && checkinI18n === checkinCommon,
    `i18n=${checkinI18n}, common=${checkinCommon}`);
  for (const file of ['kiosk.html', 'employee_register.html']) {
    check(`${file} 保留 i18n 版本參數`, /i18n\.js\?v=[^"'\s<]+/.test(sources.get(file)));
  }

  const allFrontend = [...sources.entries()].map(([file, source]) => ({ file, source }));
  const direct = allFrontend.flatMap(({ file, source }) => [...adminFns, ...selfFns]
    .filter(fn => new RegExp(`sb\\.rpc\\(\\s*['"]${fn}['"]`).test(source)).map(fn => `${file}:${fn}`));
  check('已換版前端不直接呼叫 29＋15 支受驗證 RPC', direct.length === 0, direct.join(', '));

  for (const [callee, specs] of [['callVerifiedRpc', adminSpecs], ['callSelfRpc', selfSpecs]]) {
    const calls = allFrontend.flatMap(({ file, source }) => parseLiteralCalls(source, callee).map(call => ({ ...call, file })));
    const unknownFns = calls.filter(call => !Object.hasOwn(specs, call.fn));
    check(`${callee} 的函式名都存在 handler 規格`, unknownFns.length === 0,
      unknownFns.map(call => `${call.file}:${call.fn}`).join(', '));
    const invalidParams = calls.flatMap(call => {
      if (!Object.hasOwn(specs, call.fn)) return [];
      const allowed = callee === 'callVerifiedRpc'
        ? new Set(Object.keys(specs[call.fn].params))
        : new Set(specs[call.fn].signatures.flatMap(signature => Object.keys(signature.params)));
      if (callee === 'callVerifiedRpc') allowed.add('p_line_user_id'); // helper 會複製後移除此相容欄位；既有單元測試另行鎖定。
      return call.params.filter(param => !allowed.has(param)).map(param => `${call.file}:${call.fn}:${param}`);
    });
    check(`${callee} 的靜態參數名都存在 handler 規格`, invalidParams.length === 0, invalidParams.join(', '));
  }

  const expectedCompanyFns = selfFns.filter(fn => selfSpecs[fn].signatures
    .some(signature => Object.hasOwn(signature.params, 'p_company_id'))).sort();
  const commonCompanyFns = extractSet(common, 'SELF_RPC_COMPANY_FNS');
  const helperCompanyFns = extractSet(helper, 'SELF_RPC_COMPANY_FNS');
  check('common 與 helper 的 SELF_RPC_COMPANY_FNS 一致', JSON.stringify(commonCompanyFns) === JSON.stringify(helperCompanyFns),
    `common=${commonCompanyFns.join(',')}; helper=${helperCompanyFns.join(',')}`);
  check('兩份 SELF_RPC_COMPANY_FNS 等於 handler 公司函式集合', JSON.stringify(commonCompanyFns) === JSON.stringify(expectedCompanyFns)
    && JSON.stringify(helperCompanyFns) === JSON.stringify(expectedCompanyFns), expectedCompanyFns.join(', '));

  if (!mutation) {
    for (const kind of ['quick_check_in', 'common_version', 'direct_rpc', 'company_list']) {
      const child = spawnSync(process.execPath, [__filename], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PLANB_LONG_LIVED_MUTATION: kind, PLANB_LONG_LIVED_ONLY: kind },
      });
      check(`反向突變 ${kind} 會被測試攔截`, child.status !== 0, `exit=${child.status}`);
    }
  }

  console.log(`\n結果：${passed} 通過，${failed} 失敗`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
