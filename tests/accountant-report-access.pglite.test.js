#!/usr/bin/env node
// 會計查看連結（唯讀）：migration 173 的 token、租戶隔離、ACL 與 rollback 契約。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');

const root = path.join(__dirname, '..');
let migration = fs.readFileSync(path.join(root, 'migrations', '173_accountant_report_access.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'migrations', '173_accountant_report_access_rollback.sql'), 'utf8');
if (process.env.ACCOUNTANT173_PUBLIC_ACL === '1') {
  migration = migration.replace(
    'REVOKE ALL ON TABLE public.report_access_tokens FROM PUBLIC, anon, authenticated;',
    'GRANT SELECT ON TABLE public.report_access_tokens TO PUBLIC, anon, authenticated;'
  );
}
if (process.env.ACCOUNTANT173_RAW_TOKEN === '1') {
  migration = migration.replace(
    "extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'),",
    "convert_to(v_token, 'UTF8'),"
  );
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const A = '10000000-0000-0000-0000-000000000001';
const B = '10000000-0000-0000-0000-000000000002';
const EA = '20000000-0000-0000-0000-000000000001';
const EB = '20000000-0000-0000-0000-000000000002';
const ATTA = '30000000-0000-0000-0000-000000000001';
const ATTB = '30000000-0000-0000-0000-000000000002';

const fixture = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE prod_postgres NOLOGIN;
GRANT CREATE ON DATABASE postgres TO prod_postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE, CREATE ON SCHEMA public TO prod_postgres;
SET ROLE prod_postgres;
CREATE TABLE public.companies(id uuid PRIMARY KEY, name text NOT NULL);
CREATE TABLE public.employees(
  id uuid PRIMARY KEY, company_id uuid NOT NULL, name text, department text, position text,
  employee_number text, line_user_id text, is_active boolean DEFAULT true, role text,
  status text, resigned_date date, no_checkin boolean DEFAULT false, shift_mode text,
  fixed_shift_start time, fixed_shift_end time
);
CREATE TABLE public.system_settings(company_id uuid, key text, value jsonb);
CREATE TABLE public.attendance(
  id uuid PRIMARY KEY, employee_id uuid, date date, check_in_time timestamptz,
  check_out_time timestamptz, is_late boolean, is_early_leave boolean, total_work_hours numeric,
  check_in_location text, check_out_location text
);
-- 173 日報／月報改用主管同一份計算本體；本測試只驗 token／隔離／ACL，170／172 helper 以簡化版代替
-- （算法一致性另由 accountant-report-parity.pglite.test.js 用 172 原文驗證）。
CREATE FUNCTION public.has_company_access(text, uuid, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.attendance_is_late_after_leave(uuid, date, timestamptz, boolean) RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE($4, false) $$;
CREATE FUNCTION public.is_company_holiday(uuid, date) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.is_makeup_location(text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.calc_payable_work_hours(uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION public.hourly_leave_net_minutes(uuid, date, time, time) RETURNS numeric LANGUAGE sql AS $$ SELECT NULL::numeric $$;
CREATE TABLE public.shift_types(
  id uuid PRIMARY KEY, company_id uuid, name text, start_time time, end_time time, is_overnight boolean
);
CREATE TABLE public.schedules(
  id uuid PRIMARY KEY, employee_id uuid, date date, shift_type_id uuid, is_off_day boolean
);
CREATE TABLE public.leave_requests(
  id uuid PRIMARY KEY, employee_id uuid, leave_type text, leave_period text, days numeric,
  leave_hours numeric, leave_start_time time, leave_end_time time, start_date date, end_date date,
  status text, created_at timestamptz
);
CREATE TABLE public.holidays(company_id uuid, holiday_date date, holiday_name text);
CREATE TABLE public.makeup_punch_requests(
  id uuid PRIMARY KEY, employee_id uuid, punch_date date, punch_type text, punch_time time,
  status text, created_at timestamptz
);
CREATE TABLE public.attendance_anomalies(
  id uuid PRIMARY KEY, date date, employee_id uuid, company_id uuid, anomaly_type text,
  details jsonb, status text, notify_count integer, notified_at timestamptz,
  resolution text, resolved_at timestamptz
);
CREATE FUNCTION public.is_company_admin_caller(p_line_user_id text, p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_line_user_id = 'Uadmin' AND p_company_id = '${A}'::uuid
$$;
INSERT INTO public.companies VALUES ('${A}','甲公司'),('${B}','乙公司');
INSERT INTO public.employees(id,company_id,name,department,position,employee_number,line_user_id,is_active,role,status,shift_mode,fixed_shift_start,fixed_shift_end)
VALUES ('${EA}','${A}','甲員工','甲部','會計','A001','Uadmin',true,'admin','approved','fixed','08:00','17:00'),
       ('${EB}','${B}','乙員工','乙部','工程','B001','Uother',true,'admin','approved','fixed','08:00','17:00');
INSERT INTO public.attendance VALUES
  ('${ATTA}','${EA}','2026-12-07','2026-12-07 08:00+08','2026-12-07 17:00+08',false,false,8),
  ('${ATTB}','${EB}','2026-12-07','2026-12-07 09:00+08','2026-12-07 18:00+08',true,false,8);
RESET ROLE;
`;

async function main() {
  console.log('\n=== 會計查看連結（唯讀） migration 173 ===');
  const db = new PGlite({ extensions: { pgcrypto } });
  const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
  async function as(role, sql, params = []) {
    try {
      await db.exec(`SET ROLE ${role}`);
      return { rows: (await db.query(sql, params)).rows };
    } catch (error) {
      return { error: error.message };
    } finally {
      await db.exec('RESET ROLE');
    }
  }
  async function apply(sql) {
    try {
      await db.exec('SET ROLE prod_postgres');
      await db.exec(sql);
      return '';
    } catch (error) {
      try { await db.exec('ROLLBACK'); } catch (_) { /* no active transaction */ }
      return error.message;
    } finally {
      await db.exec('RESET ROLE');
    }
  }

  await db.exec('CREATE SCHEMA IF NOT EXISTS extensions; CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;');
  await db.exec(fixture);
  await db.exec('GRANT USAGE ON SCHEMA extensions TO prod_postgres;');
  let error = await apply(migration);
  check('migration 可套用', error === '', error);
  if (error) throw new Error(error);

  let result = await as('service_role', `SELECT public.admin_report_token_create_verified('Uadmin',$1,'會計月報',90) value`, [A]);
  const createdRaw = result.rows?.[0]?.value;
  const created = typeof createdRaw === 'string' ? JSON.parse(createdRaw) : createdRaw;
  const token = created?.report_token;
  check('管理員可建立一次性明文 token', typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), result.error || JSON.stringify(createdRaw));
  if (!token) throw new Error(result.error || 'token create returned no token');
  const stored = await one("SELECT encode(token_hash,'hex') hash, encode(convert_to($1,'UTF8'),'hex') raw FROM public.report_access_tokens", [token]);
  check('資料表只保存 SHA-256，不保存明文', stored.hash !== stored.raw && stored.hash.length === 64);

  result = await as('service_role', `SELECT * FROM public.admin_report_token_list_verified('Uemployee',$1)`, [A]);
  check('非管理員不能列出 token', /access_denied/.test(result.error || ''), result.error);
  result = await as('service_role', `SELECT * FROM public.admin_report_token_list_verified('Uadmin',$1)`, [B]);
  check('跨公司不能列出 token', /access_denied/.test(result.error || ''), result.error);

  result = await as('service_role', 'SELECT * FROM public.report_token_resolve($1)', [token]);
  check('有效 token 只解析為自身公司', result.rows?.length === 1 && result.rows[0].company_id === A);
  const used = await one('SELECT use_count, last_used_at IS NOT NULL used FROM public.report_access_tokens');
  check('解析會留下最小使用稽核', Number(used.use_count) === 1 && used.used === true);

  const daily = (await as('service_role', 'SELECT public.report_daily_attendance($1,$2) value', [A, '2026-12-07'])).rows?.[0]?.value;
  const dailyText = JSON.stringify(daily);
  check('今日報表只含甲公司', daily?.rows?.length === 1 && daily.rows[0].employee_name === '甲員工' && !dailyText.includes('乙員工'));
  const forbidden = ['check_in_location','check_out_location','photo','device','phone','national_id','salary'];
  check('報表不含敏感欄位', forbidden.every(name => !dailyText.includes(name)), forbidden.filter(name => dailyText.includes(name)).join(','));

  await db.query("UPDATE public.report_access_tokens SET expires_at=now()-interval '1 minute'");
  result = await as('service_role', 'SELECT * FROM public.report_token_resolve($1)', [token]);
  check('過期 token 無法解析', result.rows?.length === 0);

  const second = (await as('service_role', `SELECT public.admin_report_token_create_verified('Uadmin',$1,'撤銷測試',90) value`, [A])).rows[0].value;
  result = await as('service_role', `SELECT public.admin_report_token_revoke_verified('Uadmin',$1,$2)`, [A, second.id]);
  check('管理員可撤銷同公司 token', !result.error);
  result = await as('service_role', 'SELECT * FROM public.report_token_resolve($1)', [second.report_token]);
  check('撤銷 token 無法解析', result.rows?.length === 0);

  const acl = await one(`SELECT count(*)::int n, bool_and(p.prosecdef
    AND has_function_privilege('service_role',p.oid,'EXECUTE')
    AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
    AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')) ok
    FROM pg_proc p WHERE p.proname = ANY(ARRAY[
      'admin_report_token_create_verified','admin_report_token_list_verified','admin_report_token_revoke_verified',
      'report_token_resolve','report_daily_attendance','report_monthly_attendance','report_weekly_schedules',
      'report_pending_makeups','report_anomalies'])`);
  check('九支函式只授權 service_role', acl.n === 9 && acl.ok === true, JSON.stringify(acl));
  const anonTable = await as('anon', 'SELECT count(*) FROM public.report_access_tokens');
  check('anon 無法直接讀 token 表', /permission denied/.test(anonTable.error || ''), anonTable.error);

  error = await apply(rollback);
  check('rollback 可套用', error === '', error);
  const gone = await one("SELECT to_regclass('public.report_access_tokens') IS NULL table_gone, count(*)::int fn_count FROM pg_proc WHERE proname LIKE '%report%token%' OR proname IN ('report_daily_attendance','report_monthly_attendance','report_weekly_schedules','report_pending_makeups','report_anomalies')");
  check('rollback 移除本次物件', gone.table_gone === true && gone.fn_count === 0, JSON.stringify(gone));
  error = await apply(migration);
  check('rollback 後可重新套用 migration', error === '', error);

  if (!process.env.ACCOUNTANT173_MUTATION_CHILD) {
    for (const mutation of ['ACCOUNTANT173_PUBLIC_ACL', 'ACCOUNTANT173_RAW_TOKEN']) {
      const child = spawnSync(process.execPath, [__filename], {
        encoding: 'utf8', env: { ...process.env, ACCOUNTANT173_MUTATION_CHILD: '1', [mutation]: '1' }
      });
      check(`反向測試可攔截 ${mutation}`, child.status !== 0);
    }
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  await db.close();
  process.exitCode = fail ? 1 : 0;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
