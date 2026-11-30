#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const mutation = process.env.PLANB_LONG_LIVED_MUTATION || '';
const only = process.env.PLANB_LONG_LIVED_ONLY || '';
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

let common = read('common.js').replace(/\r\n/g, '\n'); // Windows 工作區是 CRLF，下方突變字串用 LF
let helper = read('modules/verified-rpc.js');
const htmlFiles = fs.readdirSync(root).filter(file => file.endsWith('.html')).sort();
const sources = new Map(htmlFiles.map(file => [file, read(file)]));
for (const file of fs.readdirSync(path.join(root, 'modules')).filter(file => file.endsWith('.js'))) {
  sources.set(`modules/${file}`, read(`modules/${file}`));
}

if (mutation === 'punch_callpoint') {
  sources.set('checkin.html', sources.get('checkin.html')
    .replace("callPunchRpcWithRollout('quick_check_in'", "callPunchRpcWithRollout('quick_check_in_changed'"));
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
if (mutation === 'default_on') {
  common = common.replace("Object.freeze({ mode: 'off',", "Object.freeze({ mode: 'on',");
}
if (mutation === 'business_fallback') {
  common = common.replace('if (!verified?.error) return verified;',
    'if (!verified?.error && verified?.success !== false) return verified;');
}
if (mutation === 'double_fallback') {
  common = common.replace('recordPunchVerifiedFallback(fn, code, legacyArgs, options);\n    return legacyCall();',
    'recordPunchVerifiedFallback(fn, code, legacyArgs, options);\n    await legacyCall();\n    return legacyCall();');
}
sources.set('common.js', common);
sources.set('i18n.js', read('i18n.js'));

let passed = 0;
let failed = 0;
function check(name, ok, detail = '', selector = '') {
  if (only && selector !== only) return;
  if (ok) passed++; else failed++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function versionsFor(asset) {
  const refs = [];
  const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`${escaped}\\?v=([^"'\\s<]+)`, 'g');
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
    if (end < 0) throw new Error(`${callee} 呼叫括號未閉合`);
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
  const starts = [`async function ${name}(`, `function ${name}(`]
    .map(pattern => source.indexOf(pattern)).filter(index => index >= 0);
  if (!starts.length) throw new Error(`找不到函式 ${name}`);
  const start = Math.min(...starts);
  const paramsOpen = source.indexOf('(', start);
  let paramsDepth = 0;
  let paramsQuote = '';
  let paramsEscaped = false;
  let paramsClose = -1;
  for (let i = paramsOpen; i < source.length; i++) {
    const char = source[i];
    if (paramsQuote) {
      if (paramsEscaped) paramsEscaped = false;
      else if (char === '\\') paramsEscaped = true;
      else if (char === paramsQuote) paramsQuote = '';
      continue;
    }
    if (char === "'" || char === '"' || char === '`') { paramsQuote = char; continue; }
    if (char === '(') paramsDepth++;
    if (char === ')' && --paramsDepth === 0) { paramsClose = i; break; }
  }
  if (paramsClose < 0) throw new Error(`${name} 參數括號未閉合`);
  const brace = source.indexOf('{', paramsClose);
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
  throw new Error(`${name} 函式未閉合`);
}

(async () => {
  console.log('\n=== Plan B 長期契約測試 ===');
  const handler = await import(pathToFileURL(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts')).href);
  const adminSpecs = handler.ADMIN_RPC_SPECS;
  const selfSpecs = handler.SELF_RPC_SPECS;
  const adminFns = Object.keys(adminSpecs);
  const selfFns = Object.keys(selfSpecs);

  const expectedPunchCalls = {
    quick_check_in: 1,
    quick_check_out_after_clock_in_makeup: 1,
    log_checkin_failure: 1,
    submit_makeup_punch: 2,
    get_my_makeup_requests: 2,
  };
  const punchCalls = [...sources.entries()].flatMap(([file, source]) =>
    parseLiteralCalls(source, 'callPunchRpcWithRollout').map(call => ({ ...call, file })));
  const actualPunchCounts = Object.fromEntries(Object.keys(expectedPunchCalls)
    .map(fn => [fn, punchCalls.filter(call => call.fn === fn).length]));
  check('七個打卡呼叫點只透過 rollout helper',
    punchCalls.length === 7 && JSON.stringify(actualPunchCounts) === JSON.stringify(expectedPunchCalls),
    JSON.stringify(actualPunchCounts), 'punch_callpoint');

  const rolloutHelper = extractFunction(common, 'callPunchRpcWithRollout');
  check('rollout 預設為 off', /PUNCH_VERIFIED_ROLLOUT_DEFAULT\s*=\s*Object\.freeze\(\{\s*mode:\s*['"]off['"]/.test(common),
    '', 'default_on');
  check('rollout off 走原 RPC，verified 商業拒絕不 fallback',
    /if\s*\(!verified\?\.error\)\s*return verified;/.test(rolloutHelper)
      && /if\s*\(!verifiedEnabled\)\s*return legacyCall\(\);/.test(rolloutHelper), '', 'business_fallback');
  check('同一次操作最多呼叫一次 fallback',
    (rolloutHelper.match(/legacyCall\(\)/g) || []).length === 2, '', 'double_fallback');
  check('fallback 僅允許四種部署或傳輸錯誤',
    /PUNCH_VERIFIED_FALLBACK_CODES\s*=\s*new Set\(\[\s*['"]unauthenticated['"],\s*['"]network_error['"],\s*['"]service_unavailable['"],\s*['"]db_not_migrated['"]\s*\]\)/.test(common));
  check('verified 路徑移除 p_line_user_id 且停用自動重登入',
    /delete safeArgs\.p_line_user_id/.test(rolloutHelper) && /autoRelogin:\s*false/.test(rolloutHelper));

  const pending = extractFunction(common, 'loadTodayPendingMakeups');
  const submit = extractFunction(common, 'submitMakeupPunch');
  const history = extractFunction(common, 'loadMakeupHistory');
  check('兩個本人補卡查詢保留公司與 50／10 筆限制',
    /p_company_id\s*:/.test(pending) && /p_limit\s*:\s*50/.test(pending)
      && /p_company_id\s*:/.test(history) && /p_limit\s*:\s*10/.test(history));
  check('補卡送出保留完整舊參數',
    ['p_line_user_id', 'p_punch_date', 'p_punch_type', 'p_punch_time', 'p_reason', 'p_note', 'p_company_id']
      .every(name => new RegExp(`\\b${name}\\s*:`).test(submit)));

  const commonRefs = versionsFor('common.js');
  const helperRefs = versionsFor('modules/verified-rpc.js');
  const commonVersions = [...new Set(commonRefs.map(ref => ref.version))];
  const helperVersions = [...new Set(helperRefs.map(ref => ref.version))];
  check('所有載入 common.js 的頁面使用同一版本', commonRefs.length > 0 && commonVersions.length === 1,
    commonRefs.map(ref => `${ref.file}:${ref.version}`).join(', '), 'common_version');
  check('所有載入 verified-rpc.js 的頁面使用同一版本', helperRefs.length > 0 && helperVersions.length === 1,
    helperRefs.map(ref => `${ref.file}:${ref.version}`).join(', '));
  const checkinCommon = commonRefs.find(ref => ref.file === 'checkin.html')?.version;
  const checkinI18n = [...sources.get('checkin.html').matchAll(/i18n\.js\?v=([^"'\s<]+)/g)][0]?.[1];
  check('checkin 的 i18n 與 common 版本一致', Boolean(checkinCommon) && checkinI18n === checkinCommon,
    `i18n=${checkinI18n}, common=${checkinCommon}`);
  for (const file of ['kiosk.html', 'employee_register.html']) {
    check(`${file} 保留 i18n 版本參數`, /i18n\.js\?v=[^"'\s<]+/.test(sources.get(file)));
  }

  const auditBody = extractFunction(common, 'recordPunchVerifiedFallback');
  check('fallback 稽核直接呼叫舊 log 且不遞迴 rollout helper',
    /sb\.rpc\(\s*['"]log_checkin_failure['"]/.test(auditBody)
      && !/callPunchRpcWithRollout/.test(auditBody));
  const commonWithoutAudit = common.replace(auditBody, '');
  // 2026-11-30 hotfix：attendance_public.html 暫時回到改版前（會計在電腦上讀不到資料），重新改走 LINE 驗證前先排除
  const scanSources = [...sources.entries()].filter(([file]) => file !== 'attendance_public.html').map(([file, source]) => ({
    file,
    source: file === 'common.js' ? commonWithoutAudit : source,
  }));
  const direct = scanSources.flatMap(({ file, source }) => [...adminFns, ...selfFns]
    .filter(fn => new RegExp(`sb\\.rpc\\(\\s*['"]${fn}['"]`).test(source)).map(fn => `${file}:${fn}`));
  check(`已換版前端除 fallback 稽核外不直接呼叫 ${adminFns.length}＋${selfFns.length} 支受驗證 RPC`,
    direct.length === 0, direct.join(', '), 'direct_rpc');

  const allFrontend = [...sources.entries()].map(([file, source]) => ({ file, source }));
  for (const [callee, specs] of [['callVerifiedRpc', adminSpecs], ['callSelfRpc', selfSpecs]]) {
    const calls = allFrontend.flatMap(({ file, source }) => parseLiteralCalls(source, callee).map(call => ({ ...call, file })));
    const unknownFns = calls.filter(call => !Object.hasOwn(specs, call.fn));
    check(`${callee} 的函式名稱都存在 handler 白名單`, unknownFns.length === 0,
      unknownFns.map(call => `${call.file}:${call.fn}`).join(', '));
    const invalidParams = calls.flatMap(call => {
      if (!Object.hasOwn(specs, call.fn)) return [];
      const allowed = callee === 'callVerifiedRpc'
        ? new Set(Object.keys(specs[call.fn].params))
        : new Set(specs[call.fn].signatures.flatMap(signature => Object.keys(signature.params)));
      if (callee === 'callVerifiedRpc') allowed.add('p_line_user_id');
      return call.params.filter(param => !allowed.has(param)).map(param => `${call.file}:${call.fn}:${param}`);
    });
    check(`${callee} 的靜態參數都符合 handler 白名單`, invalidParams.length === 0, invalidParams.join(', '));
  }

  const expectedCompanyFns = selfFns.filter(fn => selfSpecs[fn].signatures
    .some(signature => Object.hasOwn(signature.params, 'p_company_id'))).sort();
  const commonCompanyFns = extractSet(common, 'SELF_RPC_COMPANY_FNS');
  const helperCompanyFns = extractSet(helper, 'SELF_RPC_COMPANY_FNS');
  check('common 與 helper 的 SELF_RPC_COMPANY_FNS 一致',
    JSON.stringify(commonCompanyFns) === JSON.stringify(helperCompanyFns),
    `common=${commonCompanyFns.join(',')}; helper=${helperCompanyFns.join(',')}`, 'company_list');
  check('兩份 SELF_RPC_COMPANY_FNS 精確符合 handler 公司參數',
    JSON.stringify(commonCompanyFns) === JSON.stringify(expectedCompanyFns)
      && JSON.stringify(helperCompanyFns) === JSON.stringify(expectedCompanyFns), expectedCompanyFns.join(', '));

  if (!mutation) {
    for (const kind of ['punch_callpoint', 'common_version', 'direct_rpc', 'company_list',
      'default_on', 'business_fallback', 'double_fallback']) {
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
