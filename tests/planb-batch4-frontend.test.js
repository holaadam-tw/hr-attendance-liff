#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const mutation = process.env.PLANB164_FRONTEND_MUTATION || '';
let common = read('common.js').replace(/\r\n/g, '\n'); // Windows 工作區是 CRLF，下方突變字串用 LF
const checkin = read('checkin.html');

if (mutation === 'default_on') {
  common = common.replace("Object.freeze({ mode: 'off', pilot_employee_ids: [] })", "Object.freeze({ mode: 'on', pilot_employee_ids: [] })");
}
if (mutation === 'business_fallback') {
  common = common.replace(
    'if (!verified?.error) return verified;',
    "if (!verified?.error && verified?.data?.success !== false) return verified;\n    if (!verified?.error) return legacyCall();"
  );
}
if (mutation === 'double_fallback') {
  common = common.replace(
    'recordPunchVerifiedFallback(fn, code, legacyArgs, options);\n    return legacyCall();',
    'recordPunchVerifiedFallback(fn, code, legacyArgs, options);\n    await legacyCall();\n    return legacyCall();'
  );
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function extractFunction(source, name) {
  const patterns = [`async function ${name}(`, `function ${name}(`];
  const starts = patterns.map(pattern => source.indexOf(pattern)).filter(index => index >= 0);
  if (!starts.length) throw new Error(`找不到 ${name}`);
  const start = Math.min(...starts);
  const paramsOpen = source.indexOf('(', start);
  let paramsDepth = 0;
  let paramsQuote = '';
  let paramsEscaped = false;
  let paramsClose = -1;
  for (let i = paramsOpen; i < source.length; i++) {
    const ch = source[i];
    if (paramsQuote) {
      if (paramsEscaped) paramsEscaped = false;
      else if (ch === '\\') paramsEscaped = true;
      else if (ch === paramsQuote) paramsQuote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { paramsQuote = ch; continue; }
    if (ch === '(') paramsDepth++;
    if (ch === ')' && --paramsDepth === 0) { paramsClose = i; break; }
  }
  if (paramsClose < 0) throw new Error(`${name} parameter list is not closed`);
  const brace = source.indexOf('{', paramsClose);
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = brace; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return source.slice(start, i + 1).replace(/\r\n/g, '\n');
  }
  throw new Error(`${name} 大括號未閉合`);
}

function splitTopLevelArgs(text) {
  const args = [];
  let start = 0;
  let round = 0;
  let curly = 0;
  let square = 0;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') round++;
    else if (ch === ')') round--;
    else if (ch === '{') curly++;
    else if (ch === '}') curly--;
    else if (ch === '[') square++;
    else if (ch === ']') square--;
    else if (ch === ',' && round === 0 && curly === 0 && square === 0) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

function callsFor(source, callee, fn) {
  const marker = `${callee}('${fn}'`;
  const calls = [];
  let pos = 0;
  while ((pos = source.indexOf(marker, pos)) >= 0) {
    const open = source.indexOf('(', pos);
    let depth = 0;
    let quote = '';
    let escaped = false;
    let end = -1;
    for (let i = open; i < source.length; i++) {
      const ch = source[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) quote = '';
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
      if (ch === '(') depth++;
      if (ch === ')' && --depth === 0) { end = i; break; }
    }
    if (end < 0) throw new Error(`${callee}/${fn} 括號未閉合`);
    calls.push(splitTopLevelArgs(source.slice(open + 1, end)));
    pos = end + 1;
  }
  return calls;
}

function gitBase(file) {
  const result = spawnSync('git', ['show', `8482b0d:${file}`], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`無法讀基準 ${file}: ${result.stderr}`);
  return result.stdout.replace(/\r\n/g, '\n');
}

function normalizeArgExpression(value) {
  return value.replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

function helperHarness() {
  const defaultLine = common.match(/const PUNCH_VERIFIED_ROLLOUT_KEY[^\n]*\nconst PUNCH_VERIFIED_ROLLOUT_DEFAULT[^\n]*/)?.[0];
  const fallbackConst = common.match(/const PUNCH_VERIFIED_FALLBACK_CODES = new Set\([\s\S]*?\);/)?.[0];
  if (!defaultLine || !fallbackConst) throw new Error('找不到 rollout constants');
  const rpcCalls = [];
  const selfCalls = [];
  const context = {
    console,
    Promise,
    setTimeout,
    clearTimeout,
    rolloutValue: undefined,
    currentEmployee: { id: '20000000-0000-0000-0000-000000000001' },
    liffProfile: { userId: 'Ualpha' },
    getCachedSetting() { return context.rolloutValue; },
    sb: { rpc: async (fn, args) => {
      rpcCalls.push({ fn, args });
      return { data: { success: true, legacy: true }, error: null };
    } },
    selfResult: { data: { success: true, verified: true }, error: null },
  };
  context.window = context;
  context.callSelfRpc = async (fn, args, options) => {
    selfCalls.push({ fn, args, options });
    return context.selfResult;
  };
  vm.createContext(context);
  vm.runInContext([
    defaultLine + ';',
    extractFunction(common, 'normalizePunchVerifiedRollout'),
    extractFunction(common, 'getPunchVerifiedRollout'),
    extractFunction(common, 'shouldUsePunchVerified'),
    fallbackConst,
    extractFunction(common, 'recordPunchVerifiedFallback'),
    extractFunction(common, 'callPunchRpcWithRollout'),
    'window.PUNCH_VERIFIED_FALLBACK_CODES = PUNCH_VERIFIED_FALLBACK_CODES;',
    'window.callPunchRpcWithRollout = callPunchRpcWithRollout;',
  ].join('\n'), context);
  return { context, rpcCalls, selfCalls };
}

(async () => {
  console.log('\n=== Plan B 第四批前端漸進切換 ===');

  // 開關 off 時的舊路徑參數，以 8482b0d（第四批前的 main）抽出的正規化快照比對；
  // 快照存在 fixtures，CI 淺 clone 拿不到舊 commit 也能跑。PLANB4_DUMP_BASELINE=1 可從 git 重新產生。
  const fixturePath = path.join(__dirname, 'fixtures', 'planb4-legacy-punch-args.json');
  const targets = [
    ['checkin', checkin, 'log_checkin_failure', 1],
    ['checkin', checkin, 'quick_check_in', 1],
    ['checkin', checkin, 'quick_check_out_after_clock_in_makeup', 1],
    ['checkin', checkin, 'submit_makeup_punch', 1],
    ['common', common, 'get_my_makeup_requests', 2],
    ['common', common, 'submit_makeup_punch', 1],
  ];
  if (process.env.PLANB4_DUMP_BASELINE === '1') {
    const bases = { checkin: gitBase('checkin.html'), common: gitBase('common.js') };
    const dump = {};
    for (const [file, , fn] of targets) dump[`${file}:${fn}`] = callsFor(bases[file], 'sb.rpc', fn).map(call => normalizeArgExpression(call[1]));
    fs.mkdirSync(path.dirname(fixturePath), { recursive: true });
    fs.writeFileSync(fixturePath, JSON.stringify(dump, null, 2) + String.fromCharCode(10));
    console.log('baseline written', fixturePath);
  }
  const baseline = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  for (const [file, after, fn, count] of targets) {
    const oldArgs = baseline[`${file}:${fn}`] || [];
    const newCalls = callsFor(after, 'callPunchRpcWithRollout', fn);
    check(`${file} ${fn} 的 off legacy 參數保持基準快照`, oldArgs.length === count && newCalls.length === count
      && oldArgs.every((arg, index) => arg === normalizeArgExpression(newCalls[index][1])),
    `${oldArgs.length}/${newCalls.length}`);
  }

  let h = helperHarness();
  check('缺設定／格式錯誤一律預設 off', h.context.normalizePunchVerifiedRollout(undefined).mode === 'off'
    && h.context.normalizePunchVerifiedRollout('{bad').mode === 'off');
  check('rollout 設定不寫入 sessionStorage 快取',
    /delete cacheToStore\[PUNCH_VERIFIED_ROLLOUT_KEY\]/.test(common)
    && /delete _settingsCache\[PUNCH_VERIFIED_ROLLOUT_KEY\]/.test(common));

  const fns = ['quick_check_in', 'quick_check_out_after_clock_in_makeup', 'log_checkin_failure', 'submit_makeup_punch', 'get_my_makeup_requests'];
  h.context.rolloutValue = { mode: 'off', pilot_employee_ids: [] };
  for (const fn of fns) await h.context.callPunchRpcWithRollout(fn, { p_line_user_id: 'Ualpha', p_action: 'check_in' });
  check('off 時 5 支全部只走舊路徑', h.selfCalls.length === 0
    && fns.every(fn => h.rpcCalls.some(call => call.fn === fn)));

  h = helperHarness();
  h.context.rolloutValue = { mode: 'pilot', pilot_employee_ids: ['20000000-0000-0000-0000-000000000002'] };
  await h.context.callPunchRpcWithRollout('quick_check_in', { p_line_user_id: 'Ualpha', p_action: 'check_in' });
  check('pilot 未命中本人仍走舊路徑', h.selfCalls.length === 0 && h.rpcCalls.filter(call => call.fn === 'quick_check_in').length === 1);

  h = helperHarness();
  h.context.rolloutValue = { mode: 'pilot', pilot_employee_ids: ['20000000-0000-0000-0000-000000000001'] };
  await h.context.callPunchRpcWithRollout('quick_check_in', { p_line_user_id: 'Ualpha', p_action: 'check_in' });
  check('pilot 命中本人走 verified 且移除前端 LINE ID', h.selfCalls.length === 1
    && !Object.hasOwn(h.selfCalls[0].args, 'p_line_user_id')
    && h.rpcCalls.filter(call => call.fn === 'quick_check_in').length === 0);

  for (const code of ['unauthenticated', 'network_error', 'service_unavailable', 'db_not_migrated']) {
    h = helperHarness();
    h.context.rolloutValue = { mode: 'on', pilot_employee_ids: [] };
    h.context.selfResult = { data: null, error: { code, message: code } };
    await h.context.callPunchRpcWithRollout('quick_check_in', { p_line_user_id: 'Ualpha', p_action: 'check_in' });
    await new Promise(resolve => setImmediate(resolve));
    check(`${code} 只 fallback 舊主路徑一次並記錄`, h.selfCalls.length === 1
      && h.rpcCalls.filter(call => call.fn === 'quick_check_in').length === 1
      && h.rpcCalls.filter(call => call.fn === 'log_checkin_failure').length === 1);
  }

  h = helperHarness();
  h.context.rolloutValue = { mode: 'on', pilot_employee_ids: [] };
  h.context.selfResult = { data: { success: false, error: 'already_checked_in_today' }, error: null };
  const business = await h.context.callPunchRpcWithRollout('quick_check_in', { p_line_user_id: 'Ualpha', p_action: 'check_in' });
  check('DB 業務拒絕不 fallback、不重送', business.data?.error === 'already_checked_in_today'
    && h.rpcCalls.filter(call => call.fn === 'quick_check_in').length === 0);

  h = helperHarness();
  h.context.rolloutValue = { mode: 'on', pilot_employee_ids: [] };
  h.context.selfResult = { data: null, error: { code: 'rpc_failed', message: 'db rejected' } };
  await h.context.callPunchRpcWithRollout('quick_check_in', { p_line_user_id: 'Ualpha', p_action: 'check_in' });
  check('DB／未知拒絕碼不 fallback', h.rpcCalls.filter(call => call.fn === 'quick_check_in').length === 0);

  h = helperHarness();
  h.context.rolloutValue = { mode: 'on', pilot_employee_ids: [] };
  h.context.selfResult = { data: null, error: { code: 'network_error', message: 'offline' } };
  await h.context.callPunchRpcWithRollout('log_checkin_failure', {
    p_line_user_id: 'Ualpha', p_punch_type: 'check_in', p_stage: 'rpc', p_failure_code: 'x',
    p_outcome: 'blocked', p_detail: {}, p_company_id: '10000000-0000-0000-0000-000000000001',
  });
  check('失敗記錄自身 fallback 不遞迴且只寫一次', h.rpcCalls.filter(call => call.fn === 'log_checkin_failure').length === 1);

  check('verified 呼叫固定不自動重登', /callSelfRpc\(fn, safeArgs, \{ autoRelogin: false \}\)/.test(common));
  check('fallback 白名單沒有模糊 invalid_response／rpc_failed',
    !h.context.PUNCH_VERIFIED_FALLBACK_CODES.has('invalid_response')
    && !h.context.PUNCH_VERIFIED_FALLBACK_CODES.has('rpc_failed'));
  check('checkin 與 common 七個呼叫點全走 rollout helper',
    callsFor(checkin, 'callPunchRpcWithRollout', 'log_checkin_failure').length === 1
    && callsFor(checkin, 'callPunchRpcWithRollout', 'quick_check_in').length === 1
    && callsFor(checkin, 'callPunchRpcWithRollout', 'quick_check_out_after_clock_in_makeup').length === 1
    && callsFor(checkin, 'callPunchRpcWithRollout', 'submit_makeup_punch').length === 1
    && callsFor(common, 'callPunchRpcWithRollout', 'get_my_makeup_requests').length === 2
    && callsFor(common, 'callPunchRpcWithRollout', 'submit_makeup_punch').length === 1);

  if (!mutation) {
    for (const kind of ['default_on', 'business_fallback', 'double_fallback']) {
      const child = spawnSync(process.execPath, [__filename], {
        cwd: root, encoding: 'utf8', env: { ...process.env, PLANB164_FRONTEND_MUTATION: kind },
      });
      check(`反向突變 ${kind} 會被測試攔截`, child.status !== 0, `exit=${child.status}`);
    }
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exitCode = fail ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
