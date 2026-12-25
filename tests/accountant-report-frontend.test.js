#!/usr/bin/env node
// 會計查看連結（唯讀）：管理頁與 attendance_public.html 的 rt 模式契約。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
let page = fs.readFileSync(path.join(root, 'attendance_public.html'), 'utf8');
const admin = fs.readFileSync(path.join(root, 'admin.html'), 'utf8');
const settings = fs.readFileSync(path.join(root, 'modules', 'settings.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'modules', 'index.js'), 'utf8');
if (process.env.ACCOUNTANT_FRONTEND_SEND_COMPANY === '1') {
  page = page.replace(
    "{ action: 'report_rpc', report_token: reportToken, fn: fn, args: args || {} }",
    "{ action: 'report_rpc', report_token: reportToken, fn: fn, args: args || {}, company_id: companyId }"
  );
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

function functionSource(source, name) {
  const marker = `function ${name}`;
  const markerAt = source.indexOf(marker);
  if (markerAt < 0) throw new Error(`找不到 ${name}`);
  let start = source.lastIndexOf('\n', markerAt) + 1;
  let open = source.indexOf('{', markerAt);
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return source.slice(start, i + 1).replace(/^export\s+/, '');
  }
  throw new Error(`${name} 未結束`);
}

async function main() {
  console.log('\n=== 會計查看連結（唯讀） frontend ===');

  const reportCalls = [];
  const reportContext = {
    console, JSON, URLSearchParams,
    reportMode: true, reportToken: 'a'.repeat(43), companyId: '不得送出',
    SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon-key',
    fetch: async (url, init) => {
      reportCalls.push({ url, init, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: { rows: [] }, company_id: '10000000-0000-0000-0000-000000000001' }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      });
    }
  };
  vm.createContext(reportContext);
  vm.runInContext(functionSource(page, 'callReportRpc'), reportContext);
  const read = await reportContext.callReportRpc('report_daily_attendance', { p_date: '2026-12-07' });
  const requestBody = reportCalls[0]?.body || {};
  check('rt 報表請求可執行', !read.error && read.company_id === '10000000-0000-0000-0000-000000000001');
  check('rt 請求只帶 token、fn、args', JSON.stringify(Object.keys(requestBody).sort()) === JSON.stringify(['action','args','fn','report_token'].sort()), JSON.stringify(requestBody));
  check('rt 請求不帶 LIFF 或公司參數', !('liff_access_token' in requestBody) && !('company_id' in requestBody));

  const initText = functionSource(page, 'init');
  check('rt 先解析 token，再由回應取得公司', initText.indexOf("reportToken = params.get('rt')") < initText.indexOf("companyId = initial.company_id"));
  check('rt 初始化不讀 LINE 快取', initText.indexOf('if (reportMode)') < initText.indexOf('getCachedAttendanceProfile()'));
  check('無 rt 的既有 LINE／公司流程仍保留', initText.includes("companyId = reportMode ? null : params.get('company')")
    && initText.includes('getCachedAttendanceProfile()') && initText.includes(".from('companies')") && initText.includes(".from('employees')"));
  check('rt 模式停止錯誤紀錄寫入', page.includes("if (new URLSearchParams(location.search).has('rt')) return;"));
  check('rt 模式封鎖既有寫入 helper', page.includes("if (reportMode) return { ok: false, code: 'read_only'"));
  check('rt 模式隱藏入口與非報表頁籤', page.includes("document.getElementById('entryCard').style.display = 'none'")
    && page.includes("tabTraffic.style.display = 'none'") && page.includes("tabHuman.style.display = 'none'"));
  check('rt 模式不顯示異常解除按鈕', page.includes("(reportMode ? '' : '<button onclick=\"resolveAnomaly"));
  check('五支報表都有前端讀取路徑', [
    'report_daily_attendance','report_monthly_attendance','report_weekly_schedules','report_pending_makeups','report_anomalies'
  ].every(fn => page.includes(`callReportRpc('${fn}'`)));

  // 173：月報的公司設定（週末上班、午休、遲到容忍）主管與會計兩條路線共用同一段套用邏輯
  const loadMonthlyText = functionSource(page, 'loadMonthlyData');
  const policyText = functionSource(page, 'loadCompanyPolicyAndHolidays');
  check('會計月報以 report.settings 套用公司設定（含午休、遲到容忍）', loadMonthlyText.includes('applyMonthPolicySettings(report.settings)'));
  check('主管月報同樣經 applyMonthPolicySettings', policyText.includes('applyMonthPolicySettings('));
  check('會計月報不再只看週末旗標', !page.includes('report.weekend_work_enabled'));
  const policyContext = vm.createContext({ currentWeekendPolicy: 'x', monthLunchRange: null, monthLateThreshold: 5 });
  vm.runInContext(functionSource(page, 'monthLeaveTimeToMinutes') + '\n' + functionSource(page, 'applyMonthPolicySettings'), policyContext);
  vm.runInContext(`applyMonthPolicySettings([
    { key: 'lunch_break_start', value: '12:00' }, { key: 'lunch_break_end', value: '13:30' },
    { key: 'late_threshold_minutes', value: 3 }, { key: 'default_weekend_work_start', value: '09:00' }])`, policyContext);
  check('套用設定：午休、遲到容忍、週末上班都生效',
    policyContext.monthLunchRange?.start === 720 && policyContext.monthLunchRange?.end === 810
    && policyContext.monthLateThreshold === 3 && policyContext.currentWeekendPolicy === 'working',
    JSON.stringify({ lunch: policyContext.monthLunchRange, th: policyContext.monthLateThreshold, wk: policyContext.currentWeekendPolicy }));
  vm.runInContext('applyMonthPolicySettings(null)', policyContext);
  check('設定讀取失敗時週末回到固定制、其餘維持', policyContext.currentWeekendPolicy === 'fixed' && policyContext.monthLateThreshold === 3);

  const nodes = {};
  const actions = [];
  const toasts = [];
  const element = id => (nodes[id] ||= { id, value: '', textContent: '', disabled: false, style: {} });
  element('reportAccessLabel').value = '王會計';
  element('reportAccessDays').value = '90';
  const adminContext = {
    console, URL,
    window: { currentCompanyId: '10000000-0000-0000-0000-000000000001', location: { href: 'https://example.test/admin.html' } },
    document: { getElementById: element },
    showToast: message => toasts.push(message),
    callVerifiedAction: async (action, payload) => {
      actions.push({ action, payload });
      return { ok: true, data: { result: { report_token: 'b'.repeat(43) } } };
    },
    loadReportTokens: async () => {}
  };
  vm.createContext(adminContext);
  vm.runInContext(functionSource(settings, 'createReportToken'), adminContext);
  await adminContext.createReportToken();
  const generated = new URL(element('reportAccessCreatedUrl').value);
  check('管理頁建立動作走 verified action', actions[0]?.action === 'report_token_create'
    && actions[0]?.payload.company_id === adminContext.window.currentCompanyId && actions[0]?.payload.expires_days === 90);
  check('管理頁只產生 rt 網址', generated.pathname.endsWith('/attendance_public.html')
    && generated.searchParams.get('rt') === 'b'.repeat(43) && generated.searchParams.size === 1);
  check('完整網址只放在建立後顯示框', element('reportAccessCreated').style.display === 'block'
    && admin.includes('離開後無法再次顯示完整網址'));

  check('管理頁提供建立／列表／撤銷控制', ['reportAccessCreateBtn','reportAccessList','revokeReportToken'].every(text => (admin + settings).includes(text)));
  check('設定模組僅對管理角色顯示', settings.includes("!!window.isPlatformAdmin || window.currentAdminEmployee?.role === 'admin'"));
  check('模組匯入與 window 綁定完整', ['loadReportTokens','createReportToken','revokeReportToken','copyReportLink'].every(name => index.includes(name)));

  if (!process.env.ACCOUNTANT_FRONTEND_MUTATION_CHILD) {
    const child = spawnSync(process.execPath, [__filename], {
      encoding: 'utf8', env: { ...process.env, ACCOUNTANT_FRONTEND_MUTATION_CHILD: '1', ACCOUNTANT_FRONTEND_SEND_COMPANY: '1' }
    });
    check('反向測試可攔截前端送出公司', child.status !== 0);
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exitCode = fail ? 1 : 0;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
