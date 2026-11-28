#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations', '164_planb_batch4_punch_verified.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'migrations', '164_planb_batch4_punch_verified_rollback.sql'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const COMPANY = '10000000-0000-0000-0000-000000000001';
const EMP_A = '20000000-0000-0000-0000-000000000001';
const EMP_B = '20000000-0000-0000-0000-000000000002';

(async () => {
  console.log('\n=== Plan B 第四批 migration 164 PGlite ===');
  check('migration 與 rollback 不含交易控制語句',
    !/^\s*(BEGIN|COMMIT)\s*;/im.test(migration) && !/^\s*(BEGIN|COMMIT)\s*;/im.test(rollback));
  const wrapperNames = [...migration.matchAll(/CREATE OR REPLACE FUNCTION public\.(\w+)_verified\(/g)].map(match => match[1]);
  check('migration 恰有 5 支打卡 wrapper', wrapperNames.length === 5
    && new Set(wrapperNames).size === 5, wrapperNames.join(', '));

  const db = new PGlite();
  const one = async sql => (await db.query(sql)).rows[0];
  async function as(role, sql) {
    try {
      await db.exec(`SET ROLE ${role}`);
      return { rows: (await db.query(sql)).rows };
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

  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;
    CREATE ROLE prod_postgres NOLOGIN;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE, CREATE ON SCHEMA public TO prod_postgres;
    SET ROLE prod_postgres;

    CREATE TABLE public.test_employees(id uuid PRIMARY KEY, line_id text UNIQUE, company_id uuid);
    CREATE TABLE public.test_attendance(employee_id uuid PRIMARY KEY, checked_in boolean DEFAULT false, checked_out boolean DEFAULT false);
    CREATE TABLE public.test_failures(line_id text, code text);
    CREATE TABLE public.test_makeups(id uuid DEFAULT gen_random_uuid(), line_id text, company_id uuid, punch_date date, punch_type text, punch_time time, reason text, note text, status text DEFAULT 'pending', created_at timestamptz DEFAULT now());
    INSERT INTO public.test_employees VALUES
      ('${EMP_A}', 'Ualpha', '${COMPANY}'),
      ('${EMP_B}', 'Ubeta', '${COMPANY}');

    CREATE FUNCTION public.quick_check_in(
      p_line_user_id text, p_latitude double precision, p_longitude double precision,
      p_photo_url text, p_device_id text, p_action text
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
    DECLARE v_id uuid; v_row public.test_attendance%ROWTYPE;
    BEGIN
      SELECT id INTO v_id FROM public.test_employees WHERE line_id=p_line_user_id;
      IF v_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','employee_not_found'); END IF;
      SELECT * INTO v_row FROM public.test_attendance WHERE employee_id=v_id;
      IF p_action='check_in' THEN
        IF v_row.employee_id IS NOT NULL THEN RETURN jsonb_build_object('success',false,'error','already_checked_in_today'); END IF;
        INSERT INTO public.test_attendance(employee_id,checked_in) VALUES(v_id,true);
        RETURN jsonb_build_object('success',true,'type','check_in');
      END IF;
      IF v_row.employee_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','no_open_check_in_record'); END IF;
      IF v_row.checked_out THEN RETURN jsonb_build_object('success',false,'error','already_checked_out_today'); END IF;
      UPDATE public.test_attendance SET checked_out=true WHERE employee_id=v_id;
      RETURN jsonb_build_object('success',true,'type','check_out');
    END $$;

    CREATE FUNCTION public.quick_check_out_after_clock_in_makeup(
      p_line_user_id text, p_latitude double precision, p_longitude double precision,
      p_photo_url text, p_device_id text, p_action text
    ) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public AS $$
      SELECT public.quick_check_in(p_line_user_id,p_latitude,p_longitude,p_photo_url,p_device_id,p_action)
    $$;

    CREATE FUNCTION public.log_checkin_failure(
      p_line_user_id text, p_punch_type text, p_stage text, p_failure_code text,
      p_outcome text, p_detail jsonb, p_company_id uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
    BEGIN
      INSERT INTO public.test_failures VALUES(p_line_user_id,p_failure_code);
      RETURN jsonb_build_object('success',true);
    END $$;

    CREATE FUNCTION public.submit_makeup_punch(
      p_line_user_id text, p_punch_date date, p_punch_type text,
      p_punch_time time without time zone, p_reason text, p_note text, p_company_id uuid
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
    BEGIN
      INSERT INTO public.test_makeups(line_id,company_id,punch_date,punch_type,punch_time,reason,note)
      VALUES(p_line_user_id,p_company_id,p_punch_date,p_punch_type,p_punch_time,p_reason,p_note);
      RETURN jsonb_build_object('success',true);
    END $$;

    CREATE FUNCTION public.get_my_makeup_requests(
      p_line_user_id text, p_limit integer, p_company_id uuid
    ) RETURNS TABLE(
      id uuid, punch_date date, punch_type text, punch_time time without time zone,
      status text, reason text, rejection_reason text, note text, created_at timestamptz
    ) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
      SELECT m.id,m.punch_date,m.punch_type,m.punch_time,m.status,m.reason,NULL::text,m.note,m.created_at
      FROM public.test_makeups m WHERE m.line_id=p_line_user_id AND m.company_id=p_company_id
      ORDER BY m.created_at DESC LIMIT p_limit
    $$;

    GRANT EXECUTE ON FUNCTION public.quick_check_in(text,double precision,double precision,text,text,text) TO PUBLIC,anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION public.quick_check_out_after_clock_in_makeup(text,double precision,double precision,text,text,text) TO PUBLIC,anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION public.log_checkin_failure(text,text,text,text,text,jsonb,uuid) TO PUBLIC,anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION public.submit_makeup_punch(text,date,text,time without time zone,text,text,uuid) TO PUBLIC,anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION public.get_my_makeup_requests(text,integer,uuid) TO PUBLIC,anon,authenticated,service_role;
    RESET ROLE;
  `);

  const oldAclBefore = await one(`SELECT bool_and(has_function_privilege('anon',p.oid,'EXECUTE')
    AND has_function_privilege('authenticated',p.oid,'EXECUTE')) ok FROM pg_proc p
    WHERE p.proname = ANY(ARRAY['quick_check_in','quick_check_out_after_clock_in_makeup','log_checkin_failure','submit_makeup_punch','get_my_makeup_requests'])`);

  let error = await apply(migration);
  check('164 可套用且內建 ACL self-check 通過', error === '', error);

  const photo = 'https://db.test/storage/v1/object/public/selfies/test.jpg';
  const directIn = await as('service_role', `SELECT public.quick_check_in('Ualpha',25,121,'${photo}','test','check_in') value`);
  const verifiedIn = await as('service_role', `SELECT public.quick_check_in_verified('Ubeta',25,121,'${photo}','test','check_in') value`);
  check('quick_check_in verified 與舊版上班結果一致', JSON.stringify(directIn.rows?.[0]?.value) === JSON.stringify(verifiedIn.rows?.[0]?.value));

  const directRepeat = await as('service_role', `SELECT public.quick_check_in('Ualpha',25,121,'${photo}','test','check_in') value`);
  const verifiedRepeat = await as('service_role', `SELECT public.quick_check_in_verified('Ubeta',25,121,'${photo}','test','check_in') value`);
  check('重複上班兩路徑都拒絕且結果一致', JSON.stringify(directRepeat.rows?.[0]?.value) === JSON.stringify(verifiedRepeat.rows?.[0]?.value)
    && directRepeat.rows?.[0]?.value?.error === 'already_checked_in_today');

  const directOut = await as('service_role', `SELECT public.quick_check_in('Ualpha',25,121,'${photo}','test','check_out') value`);
  const verifiedOut = await as('service_role', `SELECT public.quick_check_in_verified('Ubeta',25,121,'${photo}','test','check_out') value`);
  check('quick_check_in verified 與舊版下班結果一致', JSON.stringify(directOut.rows?.[0]?.value) === JSON.stringify(verifiedOut.rows?.[0]?.value));
  check('他人 LINE 只各自寫到本人 attendance', Number((await one('SELECT count(*) n FROM public.test_attendance')).n) === 2
    && Number((await one(`SELECT count(*) n FROM public.test_attendance a JOIN public.test_employees e ON e.id=a.employee_id WHERE a.checked_in AND a.checked_out AND e.line_id IN ('Ualpha','Ubeta')`)).n) === 2);

  await as('service_role', `SELECT public.log_checkin_failure_verified('Ualpha','check_in','rpc','test','blocked','{}','${COMPANY}')`);
  await as('service_role', `SELECT public.submit_makeup_punch_verified('Ubeta','2026-11-28','clock_in','08:00','test',NULL,'${COMPANY}')`);
  const own = await as('service_role', `SELECT * FROM public.get_my_makeup_requests_verified('Ubeta',10,'${COMPANY}')`);
  const other = await as('service_role', `SELECT * FROM public.get_my_makeup_requests_verified('Ualpha',10,'${COMPANY}')`);
  check('log／submit wrapper 委派時保留已驗證 LINE', Number((await one(`SELECT count(*) n FROM public.test_failures WHERE line_id='Ualpha'`)).n) === 1
    && Number((await one(`SELECT count(*) n FROM public.test_makeups WHERE line_id='Ubeta'`)).n) === 1);
  check('get_my_makeup_requests 只回本人資料', own.rows?.length === 1 && other.rows?.length === 0);

  const acl = await one(`SELECT count(*)::int n, bool_and(p.prosecdef
      AND p.proconfig=ARRAY['search_path=public, pg_temp']::text[]
      AND has_function_privilege('service_role',p.oid,'EXECUTE')
      AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')) ok
    FROM pg_proc p WHERE p.proname = ANY(ARRAY['quick_check_in_verified','quick_check_out_after_clock_in_makeup_verified','log_checkin_failure_verified','submit_makeup_punch_verified','get_my_makeup_requests_verified'])`);
  check('5 支 wrapper 僅 service_role 且固定 search_path', acl.n === 5 && acl.ok === true, JSON.stringify(acl));
  const oldAclAfter = await one(`SELECT bool_and(has_function_privilege('anon',p.oid,'EXECUTE')
    AND has_function_privilege('authenticated',p.oid,'EXECUTE')) ok FROM pg_proc p
    WHERE p.proname = ANY(ARRAY['quick_check_in','quick_check_out_after_clock_in_makeup','log_checkin_failure','submit_makeup_punch','get_my_makeup_requests'])`);
  check('164 未修改舊函式 ACL', oldAclBefore.ok === true && oldAclAfter.ok === true);

  error = await apply(rollback);
  check('rollback 可套用', error === '', error);
  check('rollback 後 5 支 wrapper 均不存在', Number((await one(`SELECT count(*) n FROM pg_proc
    WHERE proname = ANY(ARRAY['quick_check_in_verified','quick_check_out_after_clock_in_makeup_verified','log_checkin_failure_verified','submit_makeup_punch_verified','get_my_makeup_requests_verified'])`)).n) === 0);
  error = await apply(migration);
  check('rollback 後可重新套用 164', error === '', error);

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  await db.close();
  process.exitCode = fail ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

