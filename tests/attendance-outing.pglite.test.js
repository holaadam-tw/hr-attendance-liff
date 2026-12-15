// 171：外出／返回打卡資料庫行為（純本機 PGlite，不連外部資料庫）。
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations', '171_attendance_outing_punch.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'migrations', '171_attendance_outing_punch_rollback.sql'), 'utf8');
let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const C1 = '10000000-0000-0000-0000-000000000001';
const C2 = '10000000-0000-0000-0000-000000000002';
const E1 = '20000000-0000-0000-0000-000000000001';
const E2 = '20000000-0000-0000-0000-000000000002';
const E3 = '20000000-0000-0000-0000-000000000003';
const K1 = '20000000-0000-0000-0000-000000000004';
const N1 = '20000000-0000-0000-0000-000000000005';
const R1 = '20000000-0000-0000-0000-000000000006';
const B1 = '20000000-0000-0000-0000-000000000007';

(async () => {
  console.log('\n=== 171 外出／返回打卡（PGlite）===');
  const db = new PGlite();
  const query = async (sql, params) => (await db.query(sql, params)).rows;
  const one = async (sql, params) => (await query(sql, params))[0];
  const as = async (role, sql, params) => {
    try {
      await db.exec(`SET ROLE ${role}`);
      return { rows: await query(sql, params) };
    } catch (error) {
      return { error: error.message, code: error.code };
    } finally {
      await db.exec('RESET ROLE');
    }
  };
  const apply = async sql => {
    try {
      await db.exec('SET ROLE prod_postgres');
      await db.exec(sql);
      return '';
    } catch (error) {
      try { await db.exec('ROLLBACK'); } catch (_) { /* no transaction */ }
      return `${error.code || ''} ${error.message}`.trim();
    } finally {
      await db.exec('RESET ROLE');
    }
  };
  const phonePunch = async (line, company, action, photo = null, lat = null, lng = null) => {
    const r = await as('service_role', `SELECT public.attendance_outing_punch_verified(
      $1::text,$2::uuid,$3::text,$4::text,$5::float8,$6::float8) value`, [line, company, action, photo, lat, lng]);
    return r.error ? r : r.rows[0].value;
  };
  const kioskPunch = async (line, employee, action) => {
    const r = await as('service_role', `SELECT public.kiosk_outing_punch_verified(
      $1::text,$2::uuid,$3::text,NULL,NULL,NULL) value`, [line, employee, action]);
    return r.error ? r : r.rows[0].value;
  };

  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE ROLE prod_postgres NOLOGIN;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE, CREATE ON SCHEMA public TO prod_postgres;
    SET ROLE prod_postgres;
    CREATE TABLE public.companies(id uuid PRIMARY KEY, name text);
    CREATE TABLE public.employees(
      id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES public.companies(id),
      employee_number text NOT NULL, name text NOT NULL, line_user_id text,
      is_active boolean DEFAULT true, status text DEFAULT 'approved',
      is_kiosk boolean DEFAULT false, no_checkin boolean DEFAULT false,
      fixed_shift_start time, fixed_shift_end time, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.shift_types(id uuid PRIMARY KEY, start_time time, end_time time, is_overnight boolean DEFAULT false);
    CREATE TABLE public.schedules(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid, date date, shift_type_id uuid, is_off_day boolean DEFAULT false);
    CREATE TABLE public.attendance(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL REFERENCES public.employees(id),
      date date NOT NULL, check_in_time timestamptz, check_out_time timestamptz,
      notes text, updated_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.leave_requests(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL,
      leave_type text, leave_period text DEFAULT 'full_day', leave_start_time time, leave_end_time time,
      start_date date NOT NULL, end_date date, status text, created_at timestamptz DEFAULT now()
    );
    CREATE TABLE public.makeup_punch_requests(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), employee_id uuid NOT NULL,
      punch_date date NOT NULL, punch_type text NOT NULL, status text NOT NULL
    );
    CREATE TABLE public.system_settings(company_id uuid, key text, value jsonb);
    CREATE FUNCTION public.has_company_access(text,uuid,boolean) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public
      AS $$ SELECT ($1='U-ADMIN' OR (NOT $3 AND $1='U-A')) AND $2='${C1}'::uuid $$;
    CREATE FUNCTION public.kiosk_resolve_verified(p_line_user_id text)
      RETURNS TABLE(kiosk_id uuid,company_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public
      AS $$ SELECT e.id,e.company_id FROM public.employees e WHERE e.line_user_id=p_line_user_id
        AND e.is_active=true AND e.is_kiosk=true $$;
    INSERT INTO public.companies VALUES ('${C1}','甲公司'),('${C2}','乙公司');
    INSERT INTO public.employees(id,company_id,employee_number,name,line_user_id,is_active,status,is_kiosk,no_checkin,fixed_shift_start,fixed_shift_end) VALUES
      ('${E1}','${C1}','A001','員工甲','U-A',true,'approved',false,false,'08:00','17:00'),
      ('${E2}','${C2}','B001','員工乙','U-B',true,'approved',false,false,'08:00','17:00'),
      ('${E3}','${C1}','A003','無打卡者','U-C',true,'approved',false,false,'08:00','17:00'),
      ('${K1}','${C1}','K001','公務機','U-K',true,'approved',true,true,NULL,NULL),
      ('${N1}','${C1}','A005','免打卡','U-N',true,'approved',false,true,'08:00','17:00'),
      ('${R1}','${C1}','A006','離職員工','U-R',false,'resigned',false,false,'08:00','17:00'),
      ('${B1}','${C1}','A007','待審上班','U-P',true,'approved',false,false,'08:00','17:00');
    INSERT INTO public.system_settings VALUES
      ('${C1}','lunch_break_start','"12:00"'),('${C1}','lunch_break_end','"13:00"');
    INSERT INTO public.attendance(employee_id,date,check_in_time)
      VALUES('${E1}',(now() AT TIME ZONE 'Asia/Taipei')::date,now()-interval '2 hours');
    GRANT SELECT ON public.employees,public.attendance,public.leave_requests,public.makeup_punch_requests,
      public.system_settings,public.schedules,public.shift_types,public.companies TO service_role;
    RESET ROLE;
  `);

  let error = await apply(migration);
  check('migration 171 可套用且 self-check 通過', error === '', error);
  error = await apply(migration);
  check('migration 171 可重複套用', error === '', error);
  check('migration 檔內沒有 BEGIN／COMMIT', !/^\s*(BEGIN|COMMIT)\s*;/mi.test(migration));

  const beforeAttendance = JSON.stringify(await query(`SELECT * FROM public.attendance ORDER BY id`));
  let result = await phonePunch('U-A', C1, 'out', 'https://example.invalid/selfies/a.jpg', 25.1, 121.5);
  check('08→外出：手機外出成功且以伺服器時間回傳', result.success && result.type === 'out' && result.name === '員工甲' && result.out_at, JSON.stringify(result));
  result = await phonePunch('U-A', C1, 'out');
  check('連點外出被部分唯一索引／員工鎖擋下', result.error_code === 'already_out', JSON.stringify(result));
  result = await phonePunch('U-A', C1, 'return');
  check('返回成功並回傳分鐘與假單狀態', result.success && result.type === 'return' && Number.isInteger(result.minutes) && result.leave_status === 'none', JSON.stringify(result));
  const afterAttendance = JSON.stringify(await query(`SELECT * FROM public.attendance ORDER BY id`));
  check('完整四次打卡前後 attendance 完全不變', beforeAttendance === afterAttendance);
  check('外出憑證保存照片、定位與 phone 來源', (await one(`SELECT out_photo_url,out_latitude,out_longitude,out_source,return_source FROM public.attendance_outings WHERE employee_id=$1`, [E1])).out_source === 'phone');

  result = await phonePunch('U-A', C1, 'out');
  check('同一天可第二次外出', result.success === true);
  result = await phonePunch('U-A', C1, 'return');
  check('同一天第二次可返回', result.success === true);
  check('同一天保留兩筆外出憑證', Number((await one(`SELECT count(*) n FROM public.attendance_outings WHERE employee_id=$1`, [E1])).n) === 2);

  result = await phonePunch('U-C', C1, 'out');
  check('未上班不可外出', result.error_code === 'not_checked_in' && result.error === '請先打上班卡', JSON.stringify(result));
  result = await phonePunch('U-C', C1, 'return');
  check('沒有外出不可返回', result.error_code === 'no_open_outing', JSON.stringify(result));
  await apply(`INSERT INTO public.attendance(employee_id,date,check_in_time,check_out_time)
    VALUES('${E3}',(now() AT TIME ZONE 'Asia/Taipei')::date,now()-interval '3 hours',now()-interval '1 hour')`);
  result = await phonePunch('U-C', C1, 'out');
  check('今天已下班不可外出', result.error_code === 'already_checked_out' && result.error === '今天已打下班卡', JSON.stringify(result));

  await apply(`INSERT INTO public.makeup_punch_requests(employee_id,punch_date,punch_type,status)
    VALUES('${B1}',(now() AT TIME ZONE 'Asia/Taipei')::date,'clock_in','pending')`);
  result = await phonePunch('U-P', C1, 'out');
  check('今天待審上班補卡仍可外出', result.success === true, JSON.stringify(result));
  result = await phonePunch('U-P', C1, 'return');
  check('待審上班補卡可完成返回', result.success === true);

  await apply(`UPDATE public.attendance SET date=(now() AT TIME ZONE 'Asia/Taipei')::date-1,
    check_in_time=now()-interval '5 hours',check_out_time=NULL WHERE employee_id='${E1}';
    DELETE FROM public.attendance_outings WHERE employee_id='${E1}';`);
  result = await phonePunch('U-A', C1, 'out');
  let cross = await one(`SELECT work_date::text,((now() AT TIME ZONE 'Asia/Taipei')::date-1)::text yesterday,out_at FROM public.attendance_outings WHERE employee_id=$1`, [E1]);
  check('16 小時內跨夜班外出沿用 attendance.date', result.success && cross.work_date === cross.yesterday, JSON.stringify(cross));
  result = await phonePunch('U-A', C1, 'return');
  check('跨夜班可返回', result.success === true);

  await apply(`DELETE FROM public.attendance_outings WHERE employee_id='${E1}';
    UPDATE public.attendance SET check_in_time=now()-interval '17 hours',check_out_time=NULL WHERE employee_id='${E1}'`);
  result = await phonePunch('U-A', C1, 'out');
  check('昨天逾 16 小時的漏下班不會誤掛外出', result.error_code === 'not_checked_in', JSON.stringify(result));

  result = await phonePunch('U-N', C1, 'out');
  check('免打卡員工被拒絕', result.error_code === 'employee_no_checkin', JSON.stringify(result));
  result = await phonePunch('U-R', C1, 'out');
  check('離職員工被拒絕', result.error_code === 'employee_not_found', JSON.stringify(result));
  result = await phonePunch('U-K', C1, 'out');
  check('公務機帳號不可走手機本人外出', result.error_code === 'employee_not_found', JSON.stringify(result));
  result = await phonePunch('U-A', C2, 'out');
  check('手機跨公司身分被拒絕', result.error_code === 'employee_not_found', JSON.stringify(result));
  result = await kioskPunch('U-K', E2, 'out');
  check('公務機不可替別公司員工打外出', result.error_code === 'employee_not_found', JSON.stringify(result));

  await apply(`DELETE FROM public.attendance_outings WHERE employee_id='${E1}';
    UPDATE public.attendance SET date=(now() AT TIME ZONE 'Asia/Taipei')::date,check_in_time=now()-interval '4 hours',check_out_time=NULL WHERE employee_id='${E1}';
    INSERT INTO public.leave_requests(employee_id,leave_type,leave_period,leave_start_time,leave_end_time,start_date,end_date,status)
    VALUES('${E1}','personal','hourly','10:00','12:00',(now() AT TIME ZONE 'Asia/Taipei')::date,(now() AT TIME ZONE 'Asia/Taipei')::date,'approved');
    INSERT INTO public.attendance_outings(company_id,employee_id,work_date,out_at,return_at,out_source,return_source)
    VALUES('${C1}','${E1}',(now() AT TIME ZONE 'Asia/Taipei')::date,
      date_trunc('day',now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' + interval '9 hours 50 minutes',
      date_trunc('day',now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' + interval '13 hours','phone','phone')`);
  let admin = await as('service_role', `SELECT * FROM public.get_company_outings_verified('U-ADMIN',$1,$2,$2)`, [C1, (await one(`SELECT (now() AT TIME ZONE 'Asia/Taipei')::date d`)).d]);
  const flagged = admin.rows.find(row => row.employee_id === E1);
  check('主管查詢回員工、假單與照片欄位', !admin.error && flagged.employee_name === '員工甲' && flagged.leave_status === 'approved' && flagged.leave_period === 'hourly', JSON.stringify(flagged));
  check('早離依假單開始時間計算 10 分鐘', flagged.early_out_minutes === 10, JSON.stringify(flagged));
  check('假單結束等於午休開始時順延至 13:00，準時返回為 0 分', flagged.late_return_minutes === 0, JSON.stringify(flagged));
  const my = await as('service_role', `SELECT * FROM public.get_my_outings_verified('U-A',$1,$2,$2)`, [C1, flagged.work_date]);
  check('本人查詢只回本人', !my.error && my.rows.length === 1 && my.rows.every(r => r.employee_id === E1));
  const denied = await as('service_role', `SELECT * FROM public.get_company_outings_verified('U-BAD',$1,$2,$2)`, [C1, flagged.work_date]);
  check('非管理員不可查公司外出', denied.code === '42501', denied.error);
  const staff = await as('service_role', `SELECT * FROM public.get_company_outings_verified('U-A',$1,$2,$2)`, [C1, flagged.work_date]);
  check('同公司一般員工不能查全公司外出', /access_denied/.test(staff.error || ''), JSON.stringify(staff));
  const tooLong = await as('service_role', `SELECT * FROM public.get_company_outings_verified('U-ADMIN',$1,$2::date,$2::date+62)`, [C1, flagged.work_date]);
  check('公司查詢最多 62 天', tooLong.code === '22023', tooLong.error);

  for (const role of ['anon', 'authenticated']) {
    const read = await as(role, `SELECT * FROM public.attendance_outings`);
    const write = await as(role, `INSERT INTO public.attendance_outings(company_id,employee_id,work_date,out_source) VALUES('${C1}','${E1}',current_date,'phone')`);
    const call = await as(role, `SELECT public.attendance_outing_punch_verified('U-A','${C1}','out',NULL,NULL,NULL)`);
    check(`${role} 直接讀寫表與執行函式均被拒絕`, read.code === '42501' && write.code === '42501' && call.code === '42501', `${read.code},${write.code},${call.code}`);
  }
  const serviceTable = await as('service_role', `SELECT * FROM public.attendance_outings`);
  const serviceInternal = await as('service_role', `SELECT public.attendance_outing_punch_internal('${E1}','${C1}','out',NULL,NULL,NULL,'phone')`);
  check('service_role 也不能直接讀表或呼叫 internal', serviceTable.code === '42501' && serviceInternal.code === '42501');

  error = await apply(rollback);
  check('有資料時 rollback 可套用並保留表', error === '' && (await one(`SELECT to_regclass('public.attendance_outings') IS NOT NULL kept`)).kept, error);
  check('rollback 移除全部 171 函式', (await one(`SELECT to_regprocedure('public.attendance_outing_punch_verified(text,uuid,text,text,double precision,double precision)') IS NULL gone`)).gone);
  error = await apply(migration);
  check('保留資料後仍可重套 migration 171', error === '', error);
  await apply(`TRUNCATE public.attendance_outings`);
  error = await apply(rollback);
  check('空表 rollback 會移除表', error === '' && (await one(`SELECT to_regclass('public.attendance_outings') IS NULL gone`)).gone, error);

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  await db.close();
  process.exitCode = fail ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
