// 年終獎金全年 attendance / schedules 分頁、失敗中止與競態防護。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
let source = fs.readFileSync(path.join(root, 'modules', 'payroll.js'), 'utf8').replace(/\r\n/g, '\n');
const mutation = process.env.YEAR_END_MUTATION || '';

function mutate(from, to) {
  if (!source.includes(from)) throw new Error(`突變目標不存在：${mutation}`);
  source = source.replace(from, to);
}
if (mutation === 'stop_short') mutate("if (pageRows.length === 0) return { data: rows, error: null };", "if (pageRows.length < pageSize) return { data: rows.concat(pageRows), error: null };");
if (mutation === 'offset_page_size') mutate('offset += pageRows.length;', 'offset += pageSize;');
if (mutation === 'partial_error') mutate('if (error) return { data: null, error };', 'if (error) return { data: rows, error: null };');
if (mutation === 'attendance_tenant') mutate(".select('id, employee_id, date, check_in_time, is_late, employees!inner(company_id)').eq('employees.company_id', window.currentCompanyId)", ".select('id, employee_id, date, check_in_time, is_late, employees!inner(company_id)')");
if (mutation === 'schedule_tenant') mutate(".select('id, employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight), employees!schedules_employee_id_fkey!inner(company_id)').eq('employees.company_id', window.currentCompanyId)", ".select('id, employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight), employees!schedules_employee_id_fkey!inner(company_id)')");
if (mutation === 'stale_request') mutate('if (requestId !== bonusLoadRequestId) return;', 'if (false) return;');
if (mutation === 'attendance_error') mutate('if (attRes.error) throw attRes.error;', 'if (attRes.error) showToast(String(attRes.error), \'error\');');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok || !detail ? '' : ` → ${detail}`}`);
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const rows = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ id: `id-${String(i).padStart(5, '0')}`, employee_id: 'E1', date: `2026-01-${String(i % 28 + 1).padStart(2, '0')}`, check_in_time: '2026-01-01T08:05:00+08:00', is_late: true, ...extra }));

function setupDom(year = 2026) {
  const elements = {};
  const make = id => elements[id] = {
    id, value: id === 'bonusYear' ? String(year) : id === 'bonusEmpDropdown' ? 'E1' : '',
    style: { display: '' }, innerHTML: '', textContent: '',
    querySelector: selector => id === 'bonusEmpDropdown' && selector === 'option[value="E1"]' ? {} : null
  };
  ['bonusYear','bonusList','bonusLoading','bonusSummary','bonusActions','matrixRef','bonusEmpSelect','bonusEmpDropdown','eligibleCount','totalBudget','avgBonus','matrixRefBody'].forEach(make);
  global.document = { getElementById: id => elements[id] || make(id), querySelectorAll: () => [] };
  global.window = {
    currentCompanyId: 'COMPANY-A', currentAdminEmployee: { line_user_id: 'LINE-A' },
    leaveTimeToMinutes: value => { const [h,m] = String(value).split(':').map(Number); return h * 60 + m; },
    isLateAfterLeave: (attendance, leaves) => leaves.length === 0
  };
  global.escapeHTML = value => String(value ?? '').replace(/</g, '&lt;');
  global.friendlyError = error => error?.message || String(error);
  global.getCachedSetting = key => key === 'late_threshold_minutes' ? '0' : null;
  global.showToast = () => {};
  global.callVerifiedAction = async () => ({ ok: true, data: { result: [{ employee_id: 'E1', base_salary: 30000 }] } });
  global.callVerifiedRpc = async () => ({ data: [], error: null });
  return elements;
}

function fakeSb({ attendance = [], schedules = [], serverCap = 1000, failAttendanceFrom = -1, delays = {}, captures = [] } = {}) {
  return { from(table) {
    const state = { table, filters: [], fromDate: null };
    const query = {
      select() { return query; },
      eq(column, value) { state.filters.push([column, value]); return query; },
      gte(column, value) { if (column === 'date') state.fromDate = value; return query; },
      lte() { return query; }, order() { return query; }, in() { return query; },
      then(resolve) {
        if (table !== 'employees') return resolve({ data: [], error: null });
        return resolve({ data: [{ id:'E1', name:'測試員工', employee_number:'001', department:'測試', hire_date:null, fixed_shift_start:'08:00', fixed_shift_end:'17:00' }], error:null });
      },
      async range(from, to) {
        captures.push({ table, filters:[...state.filters], fromDate:state.fromDate, from, to });
        if (delays[state.fromDate]) await wait(delays[state.fromDate]);
        if (table === 'attendance' && from === failAttendanceFrom) return { data:null, error:new Error('第二頁失敗') };
        const sourceRows = table === 'attendance'
          ? (typeof attendance === 'function' ? attendance(state.fromDate) : attendance)
          : (typeof schedules === 'function' ? schedules(state.fromDate) : schedules);
        const count = Math.min(to - from + 1, serverCap);
        return { data: sourceRows.slice(from, from + count), error:null };
      }
    };
    return query;
  }};
}

async function importPayroll() {
  const url = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Date.now()}-${Math.random()}`;
  return import(url);
}

(async () => {
  setupDom();
  const payroll = await importPayroll();

  console.log('\n=== helper 分頁邊界 ===');
  for (const count of [1000, 2000]) {
    const all = rows(count);
    let calls = 0;
    const result = await payroll.fetchAllPages(() => ({ range: async (from, to) => { calls++; return { data:all.slice(from, to + 1), error:null }; } }));
    check(`剛好 ${count} 筆仍讀下一個空頁`, result.data?.length === count && calls === count / 1000 + 1, `${result.data?.length}/${calls}`);
  }
  const capped = rows(2550);
  const cappedResult = await payroll.fetchAllPages(() => ({ range: async (from, to) => ({ data:capped.slice(from, Math.min(from + 500, to + 1)), error:null }) }));
  check('伺服器單頁上限 500 時仍取回 2,550 筆且不重複', cappedResult.data?.length === 2550 && new Set(cappedResult.data.map(r => r.id)).size === 2550);
  let page = 0;
  const failed = await payroll.fetchAllPages(() => ({ range: async () => ++page === 2 ? { data:null, error:new Error('boom') } : { data:rows(1000), error:null } }));
  check('第二頁失敗不回部分資料', failed.data === null && failed.error?.message === 'boom');

  console.log('\n=== loadHybridBonusData 原始資料流 ===');
  let elements = setupDom();
  const captures = [];
  global.sb = fakeSb({ attendance:rows(2550), schedules:rows(1200, { is_off_day:false }), serverCap:1000, captures });
  await payroll.loadHybridBonusData();
  check('2,550 筆全年出勤全部計入且同一筆不重複', elements.bonusList.innerHTML.includes('2550 次'));
  const tenantQueries = captures.filter(c => c.table === 'attendance' || c.table === 'schedules');
  check('attendance 與 schedules 每頁皆保留公司隔離', tenantQueries.length >= 5 && tenantQueries.every(c => c.filters.some(([k,v]) => k === 'employees.company_id' && v === 'COMPANY-A')));

  elements = setupDom();
  global.callVerifiedRpc = async name => name === 'get_company_leave_requests' ? { data:[{ employee_id:'E1', start_date:'2026-01-01', end_date:'2026-01-01', days:1, status:'approved' }], error:null } : { data:[], error:null };
  global.sb = fakeSb({ attendance:rows(1), schedules:[] });
  await payroll.loadHybridBonusData();
  check('核准請假扣除仍生效', elements.bonusList.innerHTML.includes('0 次') && elements.bonusList.innerHTML.includes('1 天'), elements.bonusList.innerHTML.replace(/\s+/g, ' ').slice(0, 500));

  elements = setupDom();
  global.callVerifiedRpc = async () => ({ data:[], error:null });
  global.sb = fakeSb({ attendance:rows(1500), schedules:[], failAttendanceFrom:1000 });
  await payroll.loadHybridBonusData();
  check('出勤第二頁失敗只顯示載入失敗、不顯示獎金', elements.bonusList.innerHTML.includes('載入失敗') && !elements.bonusList.innerHTML.includes('最終金額') && elements.bonusSummary.style.display === 'none');

  elements = setupDom(2025);
  elements.bonusYear.value = '2025';
  global.sb = fakeSb({
    attendance: fromDate => rows(fromDate?.startsWith('2025') ? 5 : 2), schedules:[],
    delays: { '2025-01-01':30 }
  });
  const oldRequest = payroll.loadHybridBonusData();
  elements.bonusYear.value = '2026';
  const newRequest = payroll.loadHybridBonusData();
  await Promise.all([oldRequest, newRequest]);
  check('較晚回來的舊年度請求不覆蓋新結果', elements.bonusList.innerHTML.includes('2 次') && !elements.bonusList.innerHTML.includes('5 次'));

  check('快取版本更新 payroll 模組鏈（後台與 salary.html 兩個入口）', fs.readFileSync(path.join(root,'modules/index.js'),'utf8').includes("./payroll.js?v=20261216-yearend")
    && fs.readFileSync(path.join(root,'admin.html'),'utf8').match(/modules\/index\.js\?v=(\d{8})/)?.[1] >= '20261216'
    && fs.readFileSync(path.join(root,'salary.html'),'utf8').includes('modules/payroll.js?v=20261216-yearend')
    && fs.readFileSync(path.join(root,'admin.html'),'utf8').includes('common.js?v=20261216-latecount172'));

  if (!mutation) {
    console.log('\n=== 環境變數突變反向對照 ===');
    for (const kind of ['stop_short','offset_page_size','partial_error','attendance_tenant','schedule_tenant','stale_request','attendance_error']) {
      const child = spawnSync(process.execPath, [__filename], { cwd:root, encoding:'utf8', env:{ ...process.env, YEAR_END_MUTATION:kind } });
      check(`突變 ${kind} 會被測試攔下`, child.status !== 0);
    }
  }
  console.log(`\n  結果：${pass} 通過，${fail} 失敗`);
  if (fail) process.exit(1);
})().catch(error => { console.error(error); process.exit(1); });
