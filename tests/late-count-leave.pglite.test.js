// migration 172：核准請假順延應到時間（純本機 PGlite，不連正式庫）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n');
const migration = read('migrations', '172_late_count_respects_leave.sql');
const rollback = read('migrations', '172_late_count_respects_leave_rollback.sql');
// rollback 內的四支函式就是上線前正式庫原文（下方以 SHA-256 鎖定），兼作測試的「修正前」基準。
const liveDefs = rollback;
const LIVE_SHA256 = {
  get_my_year_end_stats: '306d2fd209b23eb107e9674908132df6dba00f3f4afc12adb5aa9283775a2fcb',
  get_monthly_attendance: 'df66e887ecc54715b81bef0880807b3c3752618d61fe5a62191220000366f21e',
  get_company_daily_attendance: 'c39c5f858f92b0b47c9443a442757cadb054a4c802e9a4f4d4ac75bd2567dcfb',
  get_company_monthly_attendance: '9652f06497dde1b873941ac78b714dac924a6eace7bb8b4b68d6708662b76686',
};
const commonSrc = read('common.js');
const COMPANY = '80000000-0000-4000-8000-000000000001';
const EMPLOYEE = 'e0000000-0000-4000-8000-000000000001';
const EMPLOYEE_2 = 'e0000000-0000-4000-8000-000000000002';
const DAY = '2026-12-16';

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok ? '' : ` → 得到 ${JSON.stringify(got)}，應為 ${JSON.stringify(want)}`}`);
}
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok || !detail ? '' : ` → ${detail}`}`);
}
function grabFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`找不到前端函式：${name}`);
  let depth = 0, opened = false;
  for (let i = source.indexOf(') {', start); i < source.length; i++) {
    if (source[i] === '{') { depth++; opened = true; }
    if (source[i] === '}' && opened && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`函式括號不完整：${name}`);
}
function liveFunction(name) {
  const start = liveDefs.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if (start < 0) throw new Error(`rollback 缺少 ${name}`);
  const tail = liveDefs.slice(start);
  const match = tail.match(/\$function\$\s*;/);
  if (!match) throw new Error(`rollback 函式未結束：${name}`);
  return tail.slice(0, match.index + match[0].length).trimEnd();
}
const frontend = new Function('settings', `
  const getCachedSetting = key => settings[key];
  ${['leaveTimeToMinutes', 'getLunchBreakMinutes', 'getTaiwanMinutesFromTimestamp', 'getLeaveAdjustedLateMinutes', 'isLateAfterLeave'].map(n => grabFunction(commonSrc, n)).join('\n')}
  return { isLateAfterLeave };
`)({ lunch_break_start: '12:00', lunch_break_end: '13:00' });

const baseNames = ['get_my_year_end_stats', 'get_monthly_attendance', 'get_company_daily_attendance', 'get_company_monthly_attendance'];

(async () => {
  check('migration 不含頂層 BEGIN/COMMIT', !/^\s*(BEGIN|COMMIT)\s*;/mi.test(migration));
  check('rollback 不含頂層 BEGIN/COMMIT', !/^\s*(BEGIN|COMMIT)\s*;/mi.test(rollback));
  baseNames.forEach(name => check(`rollback 的 ${name} 與上線前正式庫原文雜湊一致`, crypto.createHash('sha256').update(liveFunction(name)).digest('hex') === LIVE_SHA256[name]));

  const db = new PGlite();
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;
    CREATE TABLE employees(
      id uuid PRIMARY KEY, company_id uuid, name text, department text, "position" text,
      status text DEFAULT 'approved', is_active boolean DEFAULT true, no_checkin boolean DEFAULT false,
      is_kiosk boolean DEFAULT false, resigned_date date, shift_mode text DEFAULT 'fixed',
      fixed_shift_start time, fixed_shift_end time, line_user_id text, hire_date date
    );
    CREATE TABLE system_settings(company_id uuid, key text, value jsonb);
    CREATE TABLE shift_types(id uuid PRIMARY KEY, name text, start_time time, end_time time, is_overnight boolean DEFAULT false);
    CREATE TABLE schedules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, date date, is_off_day boolean DEFAULT false, shift_type_id uuid);
    CREATE TABLE attendance(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, date date,
      check_in_time timestamptz, check_out_time timestamptz, total_work_hours numeric,
      is_late boolean, is_early_leave boolean, check_in_location text, check_out_location text, photo_url text
    );
    CREATE TABLE leave_requests(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, leave_type text,
      leave_period text, leave_hours numeric, leave_start_time time, leave_end_time time,
      start_date date, end_date date, days numeric, status text
    );
    CREATE FUNCTION has_company_access(text, uuid, boolean) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    CREATE FUNCTION is_company_holiday(uuid, date) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION is_makeup_location(text) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    CREATE FUNCTION calc_payable_work_hours(uuid) RETURNS numeric LANGUAGE sql AS
      'SELECT COALESCE((SELECT total_work_hours FROM attendance WHERE id = $1), 0)';
    CREATE FUNCTION hourly_leave_net_minutes(uuid, date, time, time) RETURNS integer LANGUAGE sql AS
      'SELECT CASE WHEN $3 IS NULL OR $4 IS NULL THEN NULL ELSE EXTRACT(EPOCH FROM ($4-$3))/60 END::integer';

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

    REVOKE ALL ON FUNCTION get_company_monthly_attendance(uuid,integer,integer,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION get_company_monthly_attendance(uuid,integer,integer,text) TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION get_company_daily_attendance(uuid,date,text) TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION get_monthly_attendance(text,integer,integer) TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION get_my_year_end_stats(text,integer) TO anon, authenticated, service_role;

    INSERT INTO employees(id,company_id,name,department,"position",fixed_shift_start,fixed_shift_end,line_user_id,hire_date)
    VALUES ('${EMPLOYEE}','${COMPANY}','測試甲','測試部','測試職','08:00','17:00','fixture-line-1','2025-01-01'),
           ('${EMPLOYEE_2}','${COMPANY}','測試乙','測試部','測試職','08:00','17:00','fixture-line-2','2025-01-01');
    INSERT INTO system_settings(company_id,key,value) VALUES
      ('${COMPANY}','lunch_break_start','"12:00"'), ('${COMPANY}','lunch_break_end','"13:00"'),
      ('${COMPANY}','late_threshold_minutes','0'), ('${COMPANY}','default_weekday_work_start','"08:00"'),
      ('${COMPANY}','default_weekday_work_end','"17:00"');
    INSERT INTO attendance(id,employee_id,date,check_in_time,check_out_time,total_work_hours,is_late,is_early_leave,check_in_location)
    VALUES ('a0000000-0000-4000-8000-000000000001','${EMPLOYEE}','${DAY}','${DAY} 12:56:00+08','${DAY} 17:00+08',4,true,false,'公司'),
           ('a0000000-0000-4000-8000-000000000002','${EMPLOYEE_2}','${DAY}','${DAY} 08:01:00+08','${DAY} 17:00+08',8,true,false,'公司');
    INSERT INTO leave_requests(employee_id,leave_type,leave_period,start_date,end_date,days,status)
    VALUES ('${EMPLOYEE}','personal','am','${DAY}','${DAY}',0.5,'approved');
  `);

  const attendanceBefore = await one(`SELECT json_agg(row_to_json(a) ORDER BY a.id)::text snapshot FROM attendance a`);
  await db.exec(migration);
  eq('套用 migration 不修改 attendance', await one(`SELECT json_agg(row_to_json(a) ORDER BY a.id)::text snapshot FROM attendance a`), attendanceBefore);

  async function setLeave(c) {
    await db.exec('DELETE FROM leave_requests');
    if (!c.period) return;
    await db.query(`INSERT INTO leave_requests(employee_id,leave_type,leave_period,leave_start_time,leave_end_time,start_date,end_date,days,status)
      VALUES ($1,'personal',$2,$3,$4,$5,$5,1,$6)`, [EMPLOYEE, c.period, c.start || null, c.end || null, DAY, c.status || 'approved']);
  }
  async function dbLate(c) {
    await setLeave(c);
    return (await one(`SELECT attendance_is_late_after_leave($1,$2,$3,true) late`, [EMPLOYEE, DAY, `${DAY}T${c.check}+08:00`])).late;
  }
  function jsLate(c) {
    const leaves = c.period ? [{ employee_id: EMPLOYEE, leave_period: c.period, leave_start_time: c.start || null,
      leave_end_time: c.end || null, start_date: DAY, end_date: DAY, status: c.status || 'approved' }] : [];
    return frontend.isLateAfterLeave({ employee_id: EMPLOYEE, date: DAY, check_in_time: `${DAY}T${c.check}+08:00`, is_late: true }, leaves, 480, 0);
  }

  console.log('\n=== 必測案例：DB 與前端逐筆一致 ===');
  const cases = [
    ['am 12:56', { period:'am', check:'12:56:00' }, false],
    ['am 13:00:57（秒捨去）', { period:'am', check:'13:00:57' }, false],
    ['am 13:03', { period:'am', check:'13:03:00' }, true],
    ['full_day 12:56', { period:'full_day', check:'12:56:00' }, false],
    ['full_day 13:04', { period:'full_day', check:'13:04:00' }, false],
    ['hourly 08–10，09:48', { period:'hourly', start:'08:00', end:'10:00', check:'09:48:00' }, false],
    ['hourly 08–10，10:33', { period:'hourly', start:'08:00', end:'10:00', check:'10:33:00' }, true],
    ['hourly 08–12，13:00', { period:'hourly', start:'08:00', end:'12:00', check:'13:00:00' }, false],
    ['hourly 08–12，13:01', { period:'hourly', start:'08:00', end:'12:00', check:'13:01:00' }, true],
    ['hourly 09–17 不銜接，08:04', { period:'hourly', start:'09:00', end:'17:00', check:'08:04:00' }, true],
    ['hourly 16–17 不銜接，08:01', { period:'hourly', start:'16:00', end:'17:00', check:'08:01:00' }, true],
    ['hourly 舊資料無起訖，08:07', { period:'hourly', check:'08:07:00' }, true],
    ['am pending，12:56', { period:'am', status:'pending', check:'12:56:00' }, true],
    ['無假單，08:01', { check:'08:01:00' }, true],
    ['pm 08:05', { period:'pm', check:'08:05:00' }, true]
  ];
  for (const [name, c, want] of cases) eq(name, [await dbLate(c), jsLate(c)], [want, want]);
  eq('原 is_late=false 永遠不會變 true', (await one(`SELECT attendance_is_late_after_leave($1,$2,$3,false) late`, [EMPLOYEE, DAY, `${DAY}T14:00:00+08:00`])).late, false);

  await setLeave({ period:'am' });
  const minuteRows = (await db.query(`SELECT m::int minute_value,
      attendance_is_late_after_leave('${EMPLOYEE}','${DAY}',(('${DAY}'::date + time '00:00' + m * interval '1 minute') AT TIME ZONE 'Asia/Taipei'),true) late
    FROM generate_series(475,840) m ORDER BY m`)).rows;
  const minuteMismatch = minuteRows.filter(r => {
    const hh = String(Math.floor(r.minute_value / 60)).padStart(2, '0');
    const mm = String(r.minute_value % 60).padStart(2, '0');
    return r.late !== frontend.isLateAfterLeave({ date: DAY, check_in_time: `${DAY}T${hh}:${mm}:00+08:00`, is_late: true },
      [{ leave_period:'am', start_date:DAY, end_date:DAY, status:'approved' }], 480, 0);
  });
  eq('07:55–14:00 逐分鐘 DB／前端結果相同', minuteMismatch.map(r => r.minute_value), []);

  console.log('\n=== 四支函式、排序、wrapper 與 ACL ===');
  await setLeave({ period:'am' });
  const daily = (await db.query(`SELECT employee_id::text,is_late FROM get_company_daily_attendance($1,$2,'fixture')`, [COMPANY, DAY])).rows;
  eq('每日函式 is_late 已扣核准假且排序使用同值', daily.map(r => [r.employee_id, r.is_late]), [[EMPLOYEE_2, true], [EMPLOYEE, false]]);
  eq('每日 verified wrapper 自動跟隨', (await db.query(`SELECT employee_id::text,is_late FROM get_company_daily_attendance_verified('fixture',$1,$2)`, [COMPANY, DAY])).rows.map(r => [r.employee_id,r.is_late]), [[EMPLOYEE_2,true],[EMPLOYEE,false]]);
  eq('個人月曆函式與 wrapper', [
    (await one(`SELECT is_late FROM get_monthly_attendance('fixture-line-1',2026,12)`)).is_late,
    (await one(`SELECT is_late FROM get_monthly_attendance_verified('fixture-line-1',2026,12)`)).is_late
  ], [false, false]);
  eq('公司月統計 late_days 與 wrapper', [
    (await one(`SELECT late_days FROM get_company_monthly_attendance($1,2026,12,'fixture') WHERE employee_id=$2`, [COMPANY, EMPLOYEE])).late_days,
    (await one(`SELECT late_days FROM get_company_monthly_attendance_verified('fixture',$1,2026,12) WHERE employee_id=$2`, [COMPANY, EMPLOYEE])).late_days
  ], [0, 0]);
  eq('年終 late_count 與 wrapper', [
    (await one(`SELECT (get_my_year_end_stats('fixture-line-1',2026)->>'late_count')::int n`)).n,
    (await one(`SELECT (get_my_year_end_stats_verified('fixture-line-1',2026)->>'late_count')::int n`)).n
  ], [0, 0]);

  eq('PUBLIC 無 helper EXECUTE', (await one(`SELECT COALESCE(array_to_string(proacl,','),'') !~ '(^|,)=X/' p FROM pg_proc WHERE oid='attendance_is_late_after_leave(uuid,date,timestamp with time zone,boolean)'::regprocedure`)).p, true);
  for (const role of ['anon','authenticated']) {
    eq(`${role} 無 helper EXECUTE`, (await one(`SELECT has_function_privilege($1,'attendance_is_late_after_leave(uuid,date,timestamp with time zone,boolean)','EXECUTE') p`, [role])).p, false);
  }
  eq('service_role 有 helper EXECUTE', (await one(`SELECT has_function_privilege('service_role','attendance_is_late_after_leave(uuid,date,timestamp with time zone,boolean)','EXECUTE') p`)).p, true);
  eq('四支既有 ACL 保持', {
    dailyPublic: (await one(`SELECT COALESCE(array_to_string(proacl,','),'') ~ '(^|,)=X/' p FROM pg_proc WHERE oid='get_company_daily_attendance(uuid,date,text)'::regprocedure`)).p,
    companyMonthPublic: (await one(`SELECT COALESCE(array_to_string(proacl,','),'') ~ '(^|,)=X/' p FROM pg_proc WHERE oid='get_company_monthly_attendance(uuid,integer,integer,text)'::regprocedure`)).p,
    selfMonthPublic: (await one(`SELECT COALESCE(array_to_string(proacl,','),'') ~ '(^|,)=X/' p FROM pg_proc WHERE oid='get_monthly_attendance(text,integer,integer)'::regprocedure`)).p,
    yearPublic: (await one(`SELECT COALESCE(array_to_string(proacl,','),'') ~ '(^|,)=X/' p FROM pg_proc WHERE oid='get_my_year_end_stats(text,integer)'::regprocedure`)).p
  }, { dailyPublic:true, companyMonthPublic:false, selfMonthPublic:true, yearPublic:true });

  await db.exec(rollback);
  eq('rollback 移除 helper', (await one(`SELECT to_regprocedure('attendance_is_late_after_leave(uuid,date,timestamp with time zone,boolean)') IS NULL gone`)).gone, true);
  eq('rollback 還原原始 is_late', (await one(`SELECT is_late FROM get_monthly_attendance('fixture-line-1',2026,12)`)).is_late, true);
  eq('rollback 不修改 attendance', await one(`SELECT json_agg(row_to_json(a) ORDER BY a.id)::text snapshot FROM attendance a`), attendanceBefore);
  await db.exec(migration);
  eq('rollback 後可重套 migration', (await one(`SELECT attendance_is_late_after_leave($1,$2,$3,true) late`, [EMPLOYEE, DAY, `${DAY}T12:56:00+08:00`])).late, false);

  console.log(`\n  結果：${pass} 通過，${fail} 失敗`);
  if (fail) process.exit(1);
})().catch(error => { console.error(error); process.exit(1); });
