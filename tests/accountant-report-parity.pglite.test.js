#!/usr/bin/env node
// migration 173：會計查看連結的日報／月報必須與主管畫面「同一份資料、同一個結果」。
// 1) 主管兩支 get_company_*（172 原文）在套 173 前後結果逐筆相同（抽出共用本體不改結果）。
// 2) report_daily_attendance／report_monthly_attendance 與 get_company_* 逐欄相同（含 170 時數假扣午休、172 請假內到班不算遲到）。
// 3) rollback 後主管兩支還原 172 原文且結果不變、共用本體移除。
// 反向對照：ACCT_PARITY_MUTATION=core_raw_late（本體改回原始遲到）／report_leave_floor（會計月報請假天數被改）都必須被攔下。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n');
const m172 = read('migrations', '172_late_count_respects_leave.sql');
let m173 = read('migrations', '173_accountant_report_access.sql');
const r173 = read('migrations', '173_accountant_report_access_rollback.sql');

const MUTATION = process.env.ACCT_PARITY_MUTATION || '';
if (MUTATION === 'core_raw_late') {
  const coreStart = m173.indexOf('CREATE OR REPLACE FUNCTION public.attendance_company_monthly_core(');
  const target = 'AND public.attendance_is_late_after_leave(a2.employee_id, a2.date, a2.check_in_time, a2.is_late)';
  const at = m173.indexOf(target, coreStart);
  if (coreStart < 0 || at < 0) throw new Error('mutation anchor missing');
  // 只改本體、不動 self-check 字串檢查：讓「結果比對」自己抓到
  m173 = m173.slice(0, at) + 'AND (a2.is_late IS TRUE OR false AND public.attendance_is_late_after_leave(a2.employee_id, a2.date, a2.check_in_time, a2.is_late))' + m173.slice(at + target.length);
}
if (MUTATION === 'report_leave_floor') {
  const target = "'leave_days', m.leave_days,";
  if (!m173.includes(target)) throw new Error('mutation anchor missing');
  m173 = m173.replace(target, "'leave_days', floor(m.leave_days),");
}

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok || !detail ? '' : ` → ${detail}`}`);
}
const norm = v => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'number' ? Math.round(x * 10000) / 10000 : x)));
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));

const A = '80000000-0000-4000-8000-00000000000a';
const B = '80000000-0000-4000-8000-00000000000b';
const E1 = 'e0000000-0000-4000-8000-000000000001';
const E2 = 'e0000000-0000-4000-8000-000000000002';
const E3 = 'e0000000-0000-4000-8000-000000000003';
const EB = 'e0000000-0000-4000-8000-0000000000b1';
const DAYS = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19'];

const fixture = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE TABLE companies(id uuid PRIMARY KEY, name text NOT NULL);
CREATE TABLE employees(
  id uuid PRIMARY KEY, company_id uuid, name text, department text, "position" text, employee_number text,
  status text DEFAULT 'approved', is_active boolean DEFAULT true, no_checkin boolean DEFAULT false,
  is_kiosk boolean DEFAULT false, resigned_date date, shift_mode text DEFAULT 'fixed', role text,
  fixed_shift_start time, fixed_shift_end time, line_user_id text, hire_date date
);
CREATE TABLE system_settings(company_id uuid, key text, value jsonb);
CREATE TABLE shift_types(id uuid PRIMARY KEY, company_id uuid, name text, code text, start_time time, end_time time, is_overnight boolean DEFAULT false);
CREATE TABLE schedules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, date date, is_off_day boolean DEFAULT false, shift_type_id uuid);
CREATE TABLE attendance(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, date date,
  check_in_time timestamptz, check_out_time timestamptz, total_work_hours numeric,
  is_late boolean, is_early_leave boolean, check_in_location text, check_out_location text, photo_url text
);
CREATE TABLE leave_requests(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, leave_type text,
  leave_period text, leave_hours numeric, leave_start_time time, leave_end_time time,
  start_date date, end_date date, days numeric, status text, created_at timestamptz DEFAULT now()
);
CREATE TABLE holidays(company_id uuid, holiday_date date, holiday_name text);
CREATE TABLE makeup_punch_requests(id uuid PRIMARY KEY, employee_id uuid, punch_date date, punch_type text, punch_time time, status text, created_at timestamptz);
CREATE TABLE attendance_anomalies(
  id uuid PRIMARY KEY, date date, employee_id uuid, company_id uuid, anomaly_type text, details jsonb, status text,
  notify_count integer, notified_at timestamptz, resolution text, resolved_at timestamptz
);
CREATE FUNCTION has_company_access(text, uuid, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = 'Uadmin' $$;
CREATE FUNCTION is_company_admin_caller(text, uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = 'Uadmin' $$;
CREATE FUNCTION is_company_holiday(uuid, date) RETURNS boolean LANGUAGE sql AS
  $$ SELECT EXISTS (SELECT 1 FROM holidays h WHERE h.company_id = $1 AND h.holiday_date = $2) $$;
CREATE FUNCTION is_makeup_location(text) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE($1 LIKE '補登%', false) $$;
CREATE FUNCTION calc_payable_work_hours(uuid) RETURNS numeric LANGUAGE sql AS
  $$ SELECT COALESCE((SELECT total_work_hours FROM attendance WHERE id = $1), 0) $$;
-- 時數假淨分鐘：扣 12:00–13:00 午休（測一致性用，與 170 口徑相同）
CREATE FUNCTION hourly_leave_net_minutes(uuid, date, time, time) RETURNS numeric LANGUAGE sql AS $$
  SELECT CASE WHEN $3 IS NULL OR $4 IS NULL THEN NULL WHEN $4 <= $3 THEN 0 ELSE
    EXTRACT(EPOCH FROM ($4 - $3)) / 60.0
    - GREATEST(0, EXTRACT(EPOCH FROM (LEAST($4, time '13:00') - GREATEST($3, time '12:00'))) / 60.0) END $$;

CREATE FUNCTION get_my_year_end_stats(text, integer) RETURNS json LANGUAGE sql AS 'SELECT json_build_object(''late_count'', 0)';
CREATE FUNCTION get_monthly_attendance(text, integer, integer)
  RETURNS TABLE(id uuid, date date, check_in_time timestamptz, check_out_time timestamptz, total_work_hours numeric,
    is_late boolean, is_early_leave boolean, check_in_location text, check_out_location text, photo_url text)
  LANGUAGE sql AS 'SELECT NULL::uuid,NULL::date,NULL::timestamptz,NULL::timestamptz,NULL::numeric,NULL::boolean,NULL::boolean,NULL::text,NULL::text,NULL::text WHERE false';
CREATE FUNCTION get_company_daily_attendance(uuid, date, text DEFAULT NULL)
  RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, check_in_time timestamptz,
    check_out_time timestamptz, is_late boolean, is_early_leave boolean, total_work_hours numeric,
    check_in_location text, check_out_location text, leave_type text, status text, shift_name text,
    shift_start time, shift_end time, is_off_day boolean)
  LANGUAGE sql AS 'SELECT NULL::uuid,NULL::text,NULL::text,NULL::text,NULL::timestamptz,NULL::timestamptz,NULL::boolean,NULL::boolean,NULL::numeric,NULL::text,NULL::text,NULL::text,NULL::text,NULL::text,NULL::time,NULL::time,NULL::boolean WHERE false';
CREATE FUNCTION get_company_monthly_attendance(uuid, integer, integer, text DEFAULT NULL)
  RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, expected_days integer,
    actual_days integer, late_days integer, early_leave_days integer, leave_days double precision,
    absent_days double precision, total_work_hours numeric)
  LANGUAGE sql AS 'SELECT NULL::uuid,NULL::text,NULL::text,NULL::text,NULL::integer,NULL::integer,NULL::integer,NULL::integer,NULL::double precision,NULL::double precision,NULL::numeric WHERE false';
CREATE FUNCTION get_company_daily_attendance_verified(text, uuid, date)
  RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, check_in_time timestamptz,
    check_out_time timestamptz, is_late boolean, is_early_leave boolean, total_work_hours numeric,
    check_in_location text, check_out_location text, leave_type text, status text, shift_name text,
    shift_start time, shift_end time, is_off_day boolean)
  LANGUAGE sql SECURITY DEFINER AS 'SELECT * FROM get_company_daily_attendance($2,$3,$1)';
CREATE FUNCTION get_company_monthly_attendance_verified(text, uuid, integer, integer)
  RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, expected_days integer,
    actual_days integer, late_days integer, early_leave_days integer, leave_days double precision,
    absent_days double precision, total_work_hours numeric)
  LANGUAGE sql SECURITY DEFINER AS 'SELECT * FROM get_company_monthly_attendance($2,$3,$4,$1)';
CREATE FUNCTION get_monthly_attendance_verified(text, integer, integer)
  RETURNS TABLE(id uuid, date date, check_in_time timestamptz, check_out_time timestamptz, total_work_hours numeric,
    is_late boolean, is_early_leave boolean, check_in_location text, check_out_location text, photo_url text)
  LANGUAGE sql SECURITY DEFINER AS 'SELECT * FROM get_monthly_attendance($1,$2,$3)';
CREATE FUNCTION get_my_year_end_stats_verified(text, integer) RETURNS json
  LANGUAGE sql SECURITY DEFINER AS 'SELECT get_my_year_end_stats($1,$2)';
GRANT EXECUTE ON FUNCTION get_company_monthly_attendance(uuid,integer,integer,text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION get_company_daily_attendance(uuid,date,text) TO anon, authenticated, service_role;

INSERT INTO companies VALUES ('${A}','甲公司'), ('${B}','乙公司');
INSERT INTO employees(id,company_id,name,department,"position",employee_number,fixed_shift_start,fixed_shift_end,line_user_id,hire_date)
VALUES ('${E1}','${A}','員工一','製造部','技師','A001','08:00','17:00','U1','2025-01-01'),
       ('${E2}','${A}','員工二','製造部','技師','A002','08:00','17:00','U2','2025-01-01'),
       ('${E3}','${A}','員工三','業務部','專員','A003','08:00','17:00','U3','2025-01-01'),
       ('${EB}','${B}','別家員工','乙部','工程','B001','08:00','17:00','UB','2025-01-01');
INSERT INTO system_settings(company_id,key,value) VALUES
  ('${A}','lunch_break_start','"12:00"'), ('${A}','lunch_break_end','"13:00"'),
  ('${A}','late_threshold_minutes','5'), ('${A}','default_weekday_work_start','"08:00"'),
  ('${A}','default_weekday_work_end','"17:00"');
INSERT INTO holidays VALUES ('${A}','2026-12-15','測試假日');
INSERT INTO attendance(employee_id,date,check_in_time,check_out_time,total_work_hours,is_late,is_early_leave,check_in_location,check_out_location) VALUES
  -- 172：08:00–10:00 核准時數假，10:03 到班 → 不算遲到
  ('${E1}','2026-12-14','2026-12-14 10:03+08','2026-12-14 17:00+08',6,true,false,'定位點X','定位點X'),
  -- 無假單 08:20 → 遲到
  ('${E1}','2026-12-16','2026-12-16 08:20+08','2026-12-16 17:00+08',7.5,true,false,'定位點X','定位點X'),
  -- 170：10:00–15:00 時數假（淨 4 小時＝0.5 天）
  ('${E1}','2026-12-17','2026-12-17 08:00+08','2026-12-17 10:00+08',2,false,false,'定位點X','定位點X'),
  -- 待審假單不抵遲到
  ('${E2}','2026-12-16','2026-12-16 08:30+08','2026-12-16 17:00+08',7.5,true,false,'定位點X','定位點X'),
  -- 補登地點不計遲到次數
  ('${E2}','2026-12-17','2026-12-17 08:40+08','2026-12-17 16:00+08',6,true,true,'補登：忘記打卡','補登：忘記打卡'),
  -- 上午假銜接午休：13:02 到班 → 不算遲到
  ('${E3}','2026-12-16','2026-12-16 13:02+08','2026-12-16 17:00+08',4,true,false,'定位點X','定位點X'),
  ('${E3}','2026-12-18','2026-12-18 08:00+08','2026-12-18 17:00+08',8,false,false,'定位點X','定位點X'),
  ('${EB}','2026-12-16','2026-12-16 09:00+08','2026-12-16 18:00+08',8,true,false,'別家','別家');
INSERT INTO leave_requests(employee_id,leave_type,leave_period,leave_start_time,leave_end_time,leave_hours,start_date,end_date,days,status) VALUES
  ('${E1}','personal','hourly','08:00','10:00',2,'2026-12-14','2026-12-14',0.25,'approved'),
  ('${E1}','personal','hourly','10:00','15:00',5,'2026-12-17','2026-12-17',0.5,'approved'),
  ('${E2}','sick','full_day',NULL,NULL,NULL,'2026-12-18','2026-12-18',1,'approved'),
  ('${E2}','personal','full_day',NULL,NULL,NULL,'2026-12-16','2026-12-16',1,'pending'),
  ('${E3}','personal','am',NULL,NULL,NULL,'2026-12-16','2026-12-16',0.5,'approved');
`;

const DAILY_FIELDS = ['employee_id', 'employee_name', 'department', 'position', 'check_in_time', 'check_out_time',
  'is_late', 'is_early_leave', 'total_work_hours', 'status', 'shift_name', 'shift_start', 'shift_end', 'is_off_day'];
const MONTHLY_FIELDS = ['employee_id', 'employee_name', 'department', 'expected_days', 'actual_days', 'late_days',
  'early_leave_days', 'leave_days', 'absent_days', 'total_work_hours'];

(async () => {
  console.log('\n=== migration 173：會計報表與主管畫面同一套算法 ===');
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;');
  await db.exec(fixture);
  await db.exec(m172);

  const rows = async (sql, params = []) => (await db.query(sql, params)).rows;
  const toIso = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) && k !== 'employee_name' ? Number(v) : v)]));
  async function managerDaily(day) {
    return (await rows(`SELECT * FROM get_company_daily_attendance($1,$2,'Uadmin')`, [A, day])).map(toIso);
  }
  async function managerMonthly() {
    return (await rows(`SELECT * FROM get_company_monthly_attendance($1,2026,12,'Uadmin')`, [A])).map(toIso);
  }
  async function snapshot() {
    const daily = {};
    for (const d of DAYS) daily[d] = await managerDaily(d);
    return { daily, monthly: await managerMonthly() };
  }

  const before = await snapshot();
  const e1 = before.monthly.find(r => r.employee_id === E1);
  check('前提：172 主管月報 員工一 遲到 1 次（10:03 被假單抵掉）', e1 && e1.late_days === 1, JSON.stringify(e1));
  check('前提：172 主管月報 員工一 請假 0.75 天（0.25＋淨 4 小時 0.5）', e1 && Math.abs(e1.leave_days - 0.75) < 1e-9, JSON.stringify(e1));
  check('前提：172 主管日報 12/16 員工三 13:02 不算遲到', before.daily['2026-12-16'].find(r => r.employee_id === E3)?.is_late === false);

  let error = '';
  try { await db.exec(m173); } catch (e) { error = e.message; }
  check('migration 173 可套用（含自檢）', error === '', error);
  if (error) { console.log(`\n結果：${pass} 通過，${fail} 失敗`); process.exitCode = 1; return; }

  const after = await snapshot();
  for (const d of DAYS) check(`主管日報 ${d} 套 173 前後逐筆相同`, same(before.daily[d], after.daily[d]));
  check('主管月報 套 173 前後逐筆相同', same(before.monthly, after.monthly), JSON.stringify(after.monthly));
  const denied = await rows(`SELECT count(*)::int n FROM pg_proc WHERE proname='get_company_daily_attendance'`);
  let accessErr = '';
  try { await db.query(`SELECT * FROM get_company_daily_attendance($1,$2,'Unobody')`, [A, DAYS[0]]); } catch (e) { accessErr = e.message; }
  check('主管日報仍驗身分（非管理員被擋）', /access_denied/.test(accessErr) && denied[0].n === 1, accessErr);
  accessErr = '';
  try { await db.query(`SELECT * FROM get_company_monthly_attendance($1,2026,12,'Unobody')`, [A]); } catch (e) { accessErr = e.message; }
  check('主管月報仍驗身分（非管理員被擋）', /access_denied/.test(accessErr), accessErr);

  for (const d of DAYS) {
    const rep = (await rows(`SELECT report_daily_attendance($1,$2) v`, [A, d]))[0].v;
    const repRows = (rep.rows || []).map(r => Object.fromEntries(DAILY_FIELDS.map(f => [f, r[f]])));
    const mgr = after.daily[d].map(r => Object.fromEntries(DAILY_FIELDS.map(f => [f, f === 'is_late' ? (r[f] ?? false) : r[f]])));
    const mgrIso = mgr.map(r => ({ ...r, check_in_time: r.check_in_time && new Date(r.check_in_time).toISOString(), check_out_time: r.check_out_time && new Date(r.check_out_time).toISOString() }));
    const repIso = repRows.map(r => ({ ...r, check_in_time: r.check_in_time && new Date(r.check_in_time).toISOString(), check_out_time: r.check_out_time && new Date(r.check_out_time).toISOString() }));
    check(`會計日報 ${d} 與主管日報逐欄逐筆相同（含順序）`, same(repIso, mgrIso), JSON.stringify({ rep: repIso.slice(0, 2), mgr: mgrIso.slice(0, 2) }));
    check(`會計日報 ${d} 不含別家公司`, !JSON.stringify(rep).includes(EB));
  }
  const repMonth = (await rows(`SELECT report_monthly_attendance($1,2026,12) v`, [A]))[0].v;
  const repMonthRows = repMonth.rows.map(r => Object.fromEntries(MONTHLY_FIELDS.map(f => [f, r[f]])));
  const mgrMonthRows = after.monthly.map(r => Object.fromEntries(MONTHLY_FIELDS.map(f => [f, r[f]])));
  check('會計月報與主管月報逐欄逐筆相同（遲到次數、請假天數、工時…）', same(repMonthRows, mgrMonthRows), JSON.stringify({ rep: repMonthRows, mgr: mgrMonthRows }));
  check('會計月報不含別家公司', !JSON.stringify(repMonth).includes(EB));
  const settingKeys = (repMonth.settings || []).map(s => s.key).sort();
  check('會計月報帶回午休與遲到容忍設定（前端 170／172 計算用）',
    ['late_threshold_minutes', 'lunch_break_end', 'lunch_break_start'].every(k => settingKeys.includes(k)), settingKeys.join(','));
  const forbidden = ['check_in_location', 'check_out_location', 'photo_url', '補登：', '定位點X'];
  const repText = JSON.stringify(repMonth) + JSON.stringify((await rows(`SELECT report_daily_attendance($1,$2) v`, [A, '2026-12-17']))[0].v);
  check('會計報表不含打卡地點／照片欄位', forbidden.every(f => !repText.includes(f)), forbidden.filter(f => repText.includes(f)).join(','));

  const acl = (await rows(`SELECT bool_and(p.prosecdef AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND has_function_privilege('service_role',p.oid,'EXECUTE')) ok, count(*)::int n
    FROM pg_proc p WHERE p.proname IN ('attendance_company_daily_core','attendance_company_monthly_core')`))[0];
  check('共用本體只授權 service_role（前端不能繞過驗身分）', acl.n === 2 && acl.ok === true, JSON.stringify(acl));
  const keepAcl = (await rows(`SELECT has_function_privilege('anon','get_company_daily_attendance(uuid,date,text)','EXECUTE') d,
      has_function_privilege('anon','get_company_monthly_attendance(uuid,integer,integer,text)','EXECUTE') m`))[0];
  check('主管兩支原有授權不變（CREATE OR REPLACE 保留 ACL）', keepAcl.d === true && keepAcl.m === true, JSON.stringify(keepAcl));

  error = '';
  try { await db.exec(r173); } catch (e) { error = e.message; }
  check('rollback 可套用', error === '', error);
  const restored = await snapshot();
  for (const d of DAYS) check(`rollback 後主管日報 ${d} 結果不變`, same(before.daily[d], restored.daily[d]));
  check('rollback 後主管月報結果不變', same(before.monthly, restored.monthly));
  const gone = (await rows(`SELECT count(*)::int n FROM pg_proc WHERE proname IN ('attendance_company_daily_core','attendance_company_monthly_core','report_daily_attendance','report_monthly_attendance')`))[0];
  check('rollback 移除共用本體與報表函式', gone.n === 0, JSON.stringify(gone));
  const defs = (await rows(`SELECT pg_get_functiondef('get_company_daily_attendance(uuid,date,text)'::regprocedure) d,
      pg_get_functiondef('get_company_monthly_attendance(uuid,integer,integer,text)'::regprocedure) m`))[0];
  check('rollback 後主管兩支不再依賴共用本體、保留 172 邏輯',
    !/_core\(/.test(defs.d + defs.m) && defs.d.includes('attendance_is_late_after_leave') && defs.m.includes('hourly_leave_net_minutes'));
  error = '';
  try { await db.exec(m173); } catch (e) { error = e.message; }
  check('rollback 後可重新套用 173', error === '', error);

  if (!MUTATION) {
    for (const mutation of ['core_raw_late', 'report_leave_floor']) {
      const child = spawnSync(process.execPath, [__filename], { encoding: 'utf8', env: { ...process.env, ACCT_PARITY_MUTATION: mutation } });
      check(`反向對照：${mutation} 會被攔下`, child.status !== 0, child.status === 0 ? '突變版本竟然通過' : '');
    }
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  await db.close();
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
