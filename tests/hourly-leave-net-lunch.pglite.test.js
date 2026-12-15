// migration 170：時數假扣午休、天數兩位小數、工時扣除中途請假（純本機 PGlite，不連線）。
// 基線＝170 rollback 檔內的正式庫舊定義；同一組案例同時驗前端函式，確保兩邊口徑一致。
// HL_MIGRATION / HL_COMMON / HL_PAYROLL 可指向改壞的副本做反向對照。
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');
const root = path.join(__dirname, '..');
const read = (env, ...p) => fs.readFileSync(process.env[env] || path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n');
const migration = read('HL_MIGRATION', 'migrations', '170_hourly_leave_net_lunch.sql');
const rollback = read('HL_ROLLBACK', 'migrations', '170_hourly_leave_net_lunch_rollback.sql');
const commonSrc = read('HL_COMMON', 'common.js');
const payrollSrc = read('HL_PAYROLL', 'modules', 'payroll.js');
const publicSrc = read('HL_PUBLIC', 'attendance_public.html');

const A = '8a669e2c-0000-4000-8000-000000000001', B = '8a669e2c-0000-4000-8000-000000000002';
const E1 = '00000000-0000-4000-8000-000000000001', E2 = '00000000-0000-4000-8000-000000000002';
let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok ? '' : `  → 得到 ${JSON.stringify(got)}，應為 ${JSON.stringify(want)}`}`);
};
function grab(source, name) {
  const start = source.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('找不到函式：' + name);
  let depth = 0, opened = false;
  for (let i = source.indexOf(') {', start); i < source.length; i++) {
    if (source[i] === '{') { depth++; opened = true; }
    if (source[i] === '}' && --depth === 0 && opened) return source.slice(start, i + 1);
  }
  throw new Error('函式括號不完整：' + name);
}
const LUNCH = { lunch_break_start: '12:00', lunch_break_end: '13:00' };
function frontend(settings) {
  const names = ['leaveTimeToMinutes', 'getLunchBreakMinutes', 'netMinutesExcludingLunch', 'getHourlyLeaveMinutes', 'getHourlyLeaveDays',
    'getLeaveOverlapMinutes', 'formatLeaveDuration', 'getLeaveHoursForAudit', 'getTaiwanMinutesFromTimestamp', 'getLeaveAdjustedLateMinutes'];
  const payNames = ['calcLeaveOverlapDays', 'toTaipeiDate', 'buildTaipeiDateTime', 'calcLunchOverlapMs', 'calcLeaveOverlapMs', 'calcCappedWorkHours'];
  return new Function('settings', `const getCachedSetting = k => settings[k];
    ${names.map(n => grab(commonSrc, n)).join('\n')}
    const window = { getHourlyLeaveDays };
    ${payNames.map(n => grab(payrollSrc, n)).join('\n')}
    return { ${[...names, ...payNames].join(',')} };`)(settings);
}
function publicPage(range) {
  return new Function('range', `let monthLunchRange = range; const MONTHLY_LATE_BASELINE_MIN = 480;
    ${['monthLeaveTimeToMinutes', 'monthLeaveAdjustedLateMinutes', 'monthLeaveHoursOf', 'monthLeaveDaysOf'].map(n => grab(publicSrc, n)).join('\n')}
    return { monthLeaveAdjustedLateMinutes, monthLeaveHoursOf, monthLeaveDaysOf };`)(range);
}
const DAY = '2026-12-01';   // 週二
const leave = (s, e, x = {}) => ({ leave_period: 'hourly', status: 'approved', start_date: DAY, end_date: DAY, leave_start_time: s, leave_end_time: e, ...x });

(async () => {
  const db = new PGlite();
  const one = async sql => (await db.query(sql)).rows[0];
  await db.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE TABLE employees(id uuid PRIMARY KEY, company_id uuid, name text, department text, "position" text, status text DEFAULT 'approved',
      is_active boolean DEFAULT true, no_checkin boolean DEFAULT false, is_kiosk boolean DEFAULT false, fixed_shift_start time, fixed_shift_end time);
    CREATE TABLE system_settings(company_id uuid, key text, value jsonb);
    CREATE TABLE shift_types(id uuid, start_time time, end_time time, is_overnight boolean);
    CREATE TABLE schedules(id uuid, employee_id uuid, date date, is_off_day boolean, shift_type_id uuid);
    CREATE TABLE attendance(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, date date, check_in_time timestamptz, check_out_time timestamptz,
      total_work_hours numeric, is_late boolean, is_early_leave boolean, check_in_location text, check_out_location text);
    CREATE TABLE makeup_punch_requests(employee_id uuid, punch_date date, status text);
    CREATE TABLE attendance_anomalies(employee_id uuid, date date, anomaly_type text, status text);
    CREATE TABLE leave_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, leave_type varchar, leave_period text, leave_hours numeric,
      leave_start_time time, leave_end_time time, start_date date, end_date date, days numeric(3,1), reason text, status text, created_at timestamptz DEFAULT now());
    CREATE FUNCTION has_company_access(text, uuid, boolean) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION is_company_holiday(uuid, date) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION is_makeup_location(text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION count_employee_workdays(uuid, date, date) RETURNS integer LANGUAGE sql AS 'SELECT 1';
    CREATE FUNCTION find_overlapping_leave(uuid, date, date, uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
    CREATE FUNCTION leave_overlap_message(jsonb, text) RETURNS text LANGUAGE sql AS 'SELECT $2';
    -- 與 096 正式定義同邏輯（只取當日午休）
    CREATE FUNCTION lunch_overlap_hours(c uuid, d date, s timestamp, e timestamp) RETURNS numeric LANGUAGE sql STABLE AS $$
      SELECT COALESCE((SELECT GREATEST(0, EXTRACT(EPOCH FROM (LEAST(e, d + (b.value #>> '{}')::time) - GREATEST(s, d + (a.value #>> '{}')::time))) / 3600.0)
        FROM system_settings a JOIN system_settings b USING (company_id)
        WHERE a.company_id = c AND a.key = 'lunch_break_start' AND b.key = 'lunch_break_end'), 0)::numeric $$;
    INSERT INTO employees(id, company_id, name, fixed_shift_start, fixed_shift_end) VALUES ('${E1}','${A}','甲','08:00','17:00'), ('${E2}','${B}','乙','08:00','17:00');
    INSERT INTO system_settings VALUES ('${A}','lunch_break_start','"12:00"'), ('${A}','lunch_break_end','"13:00"'), ('${A}','late_threshold_minutes','3');
  `);
  await db.exec(rollback);   // 正式庫舊定義當基線
  const submit = async (s, e, emp = E1, co = A) => {
    await db.exec('DELETE FROM leave_requests');
    const r = (await one(`SELECT submit_leave_request_internal('${emp}','${co}','personal','${DAY}','${DAY}','測試','hourly','${s}','${e}',NULL) r`)).r;
    const row = await one('SELECT days::float days, leave_hours::float h FROM leave_requests');
    return { ok: r.success, error: r.error, ...row };
  };
  const seed = async (inT, outT, s, e, status = 'approved') => {
    await db.exec(`DELETE FROM leave_requests; DELETE FROM attendance;
      INSERT INTO attendance(id,employee_id,date,check_in_time,check_out_time,total_work_hours) VALUES ('${E2}','${E1}','${DAY}','${DAY} ${inT}+08','${DAY} ${outT}+08',8);
      ${s ? `INSERT INTO leave_requests(employee_id,leave_type,leave_period,leave_start_time,leave_end_time,start_date,end_date,days,status)
        VALUES ('${E1}','personal','hourly','${s}','${e}','${DAY}','${DAY}',0.3,'${status}');` : ''}`);
    const hours = (await one(`SELECT calc_payable_work_hours('${E2}')::float h`)).h;
    const miss = (await one(`SELECT calculate_missing_work_hours('${E1}','${DAY}') m`)).m;
    const month = await one(`SELECT leave_days::float d, total_work_hours::float h FROM get_company_monthly_attendance('${A}',2026,12,'x')`);
    return { hours, late: miss.late_minutes, early: miss.early_minutes, days: month?.d, monthHours: month?.h };
  };

  console.log('\n=== 修改前（重現問題）===');
  let r = await submit('10:00', '12:00');
  eq('舊：2 小時被存成 0.3 天', [r.h, r.days], [2, 0.3]);
  r = await submit('11:00', '14:00');
  eq('舊：11:00–14:00 算 3 小時', r.h, 3);
  eq('舊：中途請假 2 小時，工時仍 8 小時', (await seed('08:00', '17:00', '10:00', '12:00')).hours, 8);

  const before = await one(`SELECT count(*)::int n, sum(days)::float d FROM leave_requests`);
  await db.exec(migration);
  eq('套用 170 不改既有假單', await one(`SELECT count(*)::int n, sum(days)::float d FROM leave_requests`), before);

  console.log('\n=== 請假時數與天數（DB＝前端＝查看頁）===');
  const fe = frontend(LUNCH), pub = publicPage({ start: 720, end: 780 });
  for (const [s, e, h, d, text] of [
    ['10:00', '12:00', 2, 0.25, '2 小時'], ['10:00', '11:20', 1.33, 0.17, '1 小時 20 分'], ['11:00', '14:00', 2, 0.25, '2 小時'],
    ['08:00', '09:00', 1, 0.13, '1 小時'], ['11:30', '13:30', 1, 0.13, '1 小時'], ['09:00', '17:00', 7, 0.88, '7 小時'],
    ['08:00', '17:00', 8, 1, '8 小時'], ['13:00', '14:24', 1.4, 0.18, '1 小時 24 分'], ['12:30', '14:15', 1.25, 0.16, '1 小時 15 分']]) {
    r = await submit(s, e);
    eq(`${s}–${e} → ${h} 小時、${d} 天`, [r.ok, r.h, r.days], [true, h, d]);
    const l = leave(s, e, { days: 0.3 });
    eq('  前端、薪資、查看頁相同', [fe.getLeaveHoursForAudit(l), fe.getHourlyLeaveDays(l), fe.calcLeaveOverlapDays(l, '2026-12-01', '2026-12-31'),
      pub.monthLeaveHoursOf(l), pub.monthLeaveDaysOf(l), fe.formatLeaveDuration(fe.getHourlyLeaveMinutes(l))], [h, d, d, h, d, text]);
  }
  let mismatch = [];
  for (let m = 60; m <= 480; m++) {
    const end = `${String(Math.floor((780 + m) / 60)).padStart(2, '0')}:${String((780 + m) % 60).padStart(2, '0')}`;
    const dbDays = (await one(`SELECT ROUND(hourly_leave_net_minutes('${A}','${DAY}','13:00','${end}')/480.0,2)::float d`)).d;
    if (dbDays !== fe.getHourlyLeaveDays(leave('13:00', end)) || dbDays !== pub.monthLeaveDaysOf(leave('13:00', end))) mismatch.push(m);
  }
  eq('60–480 分鐘逐分鐘比對，DB／前端／查看頁天數全部相同', mismatch, []);
  r = await submit('12:00', '13:00'); eq('只請午休時段 → 拒絕', [r.ok, r.error], [false, '時數假扣除午休後至少 1 小時']);
  r = await submit('11:30', '13:00'); eq('扣午休後只剩 30 分 → 拒絕', r.ok, false);
  r = await submit('11:00', '14:00', E2, B); eq('未設定午休的公司不扣', [r.h, r.days], [3, 0.38]);
  eq('前端未設定午休也不扣', frontend({}).getLeaveHoursForAudit(leave('11:00', '14:00')), 3);
  eq('舊假單沒有起訖：用 leave_hours', fe.getHourlyLeaveDays(leave(null, null, { leave_hours: 2, days: 1 })), 0.25);
  eq('全日假仍用 days', fe.calcLeaveOverlapDays({ leave_period: 'full_day', start_date: DAY, end_date: DAY, days: 1 }, '2026-12-01', '2026-12-31'), 1);

  console.log('\n=== 工時與遲到早退 ===');
  for (const [name, i, o, s, e, h, late, early, days, status] of [
    ['沒請假', '08:00', '17:00', null, null, 8, 0, 0, 0],
    ['中途 10:00–12:00', '08:00', '17:00', '10:00', '12:00', 6, 0, 0, 0.25],
    ['中途跨午休 11:00–14:00，午休不重複扣', '08:00', '17:00', '11:00', '14:00', 6, 0, 0, 0.25],
    ['晚到 08:00–10:00', '10:00', '17:00', '08:00', '10:00', 6, 0, 0, 0.25],
    ['早退 15:00–17:00', '08:00', '15:00', '15:00', '17:00', 6, 0, 0, 0.25],
    ['上午請 08:00–12:00，13:00 到班', '13:00', '17:00', '08:00', '12:00', 4, 0, 0, 0.5],
    ['上午請 08:00–12:00，13:10 到班', '13:10', '17:00', '08:00', '12:00', 3.83, 10, 0, 0.5],
    ['下午請 13:00–17:00，12:00 離開', '08:00', '12:00', '13:00', '17:00', 4, 0, 0, 0.5],
    ['待審假單不扣工時', '08:00', '17:00', '10:00', '12:00', 8, 0, 0, 0, 'pending']]) {
    eq(name, await seed(i, o, s, e, status), { hours: h, late, early, days, monthHours: h });
    const l = s ? [leave(s, e, { status: status || 'approved' })].filter(x => x.status === 'approved') : [];
    const att = { employee_id: E1, date: DAY, check_in_time: `${DAY}T${i}:00+08:00`, check_out_time: `${DAY}T${o}:00+08:00`, total_work_hours: 8 };
    const min = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    eq('  薪資頁工時、前端與查看頁遲到相同', [fe.calcCappedWorkHours(att, {}, l), fe.getLeaveAdjustedLateMinutes(min(i), DAY, l), pub.monthLeaveAdjustedLateMinutes(min(i), DAY, l)], [h, late, late]);
  }
  eq('別天的假單不扣當天工時', fe.calcCappedWorkHours({ employee_id: E1, date: DAY, check_in_time: `${DAY}T08:00:00+08:00`, check_out_time: `${DAY}T17:00:00+08:00` }, {}, [leave('10:00', '12:00', { start_date: '2026-12-02' })]), 8);
  eq('CSV 彙總扣除分鐘', fe.getLeaveOverlapMinutes([leave('11:00', '14:00')], DAY, 480, 1020), 120);

  console.log('\n=== 權限與回復 ===');
  for (const role of ['anon', 'authenticated']) eq(`${role} 不能呼叫新函式`, (await one(`SELECT has_function_privilege('${role}','hourly_leave_net_minutes(uuid,date,time,time)','EXECUTE') p`)).p, false);
  await db.exec(rollback);
  eq('rollback 後恢復舊行為', (await seed('08:00', '17:00', '10:00', '12:00')).hours, 8);
  console.log(`\n  結果：${pass} 通過，${fail} 失敗`);
  if (fail) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
