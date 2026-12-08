// 166：便當訂單寫入改走 LINE 驗證（純本機 PGlite）。
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations', '166_lunch_order_self_verified.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'migrations', '166_lunch_order_self_verified_rollback.sql'), 'utf8');
const privateDir = process.env.LUNCH166_PRIVATE_DIR || 'D:\\04_SoftNet\\ops\\handover-hr\\lunch166';
const lockFile = path.join(privateDir, '167_lunch_orders_write_lock.sql');
const lockRollbackFile = path.join(privateDir, '167_rollback.sql');
const drillFile = path.join(privateDir, 'drill.sql');
const lockSql = fs.existsSync(lockFile) ? fs.readFileSync(lockFile, 'utf8') : null;
const lockRollbackSql = fs.existsSync(lockRollbackFile) ? fs.readFileSync(lockRollbackFile, 'utf8') : null;
const drillSql = fs.existsSync(drillFile) ? fs.readFileSync(drillFile, 'utf8') : null;

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const COMPANY_A = '10000000-0000-0000-0000-000000000001';
const COMPANY_B = '10000000-0000-0000-0000-000000000002';
const EMPLOYEE_A = '20000000-0000-0000-0000-000000000001';
const EMPLOYEE_B = '20000000-0000-0000-0000-000000000002';
const EMPLOYEE_C = '20000000-0000-0000-0000-000000000003';

function taiwanDate(offsetDays = 0) {
  const base = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Taipei' }));
  base.setDate(base.getDate() + offsetDays);
  return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
}

(async () => {
  console.log('\n=== 166 便當訂單寫入改走 LINE 驗證 ===');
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
      try { await db.exec('ROLLBACK'); } catch (_) { /* no open transaction */ }
      return `${error.code || ''} ${error.message}`.trim();
    } finally {
      await db.exec('RESET ROLE');
    }
  };
  const save = async (line, company, date, action, vegetarian, special = null, notes = null) => {
    const result = await as('service_role', `SELECT public.lunch_order_self_save_verified(
      $1::text,$2::uuid,$3::date,$4::text,$5::boolean,$6::text,$7::text
    ) r`, [line, company, date, action, vegetarian, special, notes]);
    return result.error ? result : result.rows[0].r;
  };

  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
    CREATE ROLE prod_postgres NOLOGIN;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE, CREATE ON SCHEMA public TO prod_postgres;
    SET ROLE prod_postgres;
    CREATE TABLE public.test_lunch_deadline (passed boolean NOT NULL);
    INSERT INTO public.test_lunch_deadline VALUES(false);
    CREATE TABLE public.employees (
      id uuid PRIMARY KEY, company_id uuid NOT NULL, line_user_id text,
      employee_number text, is_active boolean NOT NULL DEFAULT true,
      is_kiosk boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.lunch_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id uuid NOT NULL REFERENCES public.employees(id),
      order_date date NOT NULL,
      is_vegetarian boolean NOT NULL DEFAULT false,
      special_requirements text,
      status varchar NOT NULL DEFAULT 'ordered',
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      notes text,
      UNIQUE(employee_id, order_date)
    );
    ALTER TABLE public.lunch_orders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "允許員工操作自己訂單" ON public.lunch_orders
      FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.lunch_orders TO anon, authenticated;
    CREATE FUNCTION public.lunch_deadline_passed(uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public
      AS $$ SELECT passed FROM public.test_lunch_deadline LIMIT 1 $$;
    CREATE FUNCTION public.order_lunch(text,date,boolean,text) RETURNS jsonb
      LANGUAGE sql SECURITY DEFINER SET search_path=public
      AS $$ SELECT jsonb_build_object('success',true) $$;
    GRANT EXECUTE ON FUNCTION public.order_lunch(text,date,boolean,text) TO anon, authenticated;
    INSERT INTO public.employees(id,company_id,line_user_id,employee_number) VALUES
      ('${EMPLOYEE_A}','${COMPANY_A}','U-A','E822'),
      ('${EMPLOYEE_B}','${COMPANY_B}','U-B','E900'),
      ('${EMPLOYEE_C}','${COMPANY_A}','U-C','E823');
    GRANT SELECT ON public.employees, public.lunch_orders TO service_role;
    RESET ROLE;
  `);

  let error = await apply(migration);
  check('166 可套用且 ACL self-check 通過', error === '', error);
  const acl = await one(`SELECT p.prosecdef,
      p.proconfig=ARRAY['search_path=public, pg_temp']::text[] safe_path,
      has_function_privilege('service_role',p.oid,'EXECUTE') service_ok,
      has_function_privilege('anon',p.oid,'EXECUTE') anon_ok,
      has_function_privilege('authenticated',p.oid,'EXECUTE') auth_ok
    FROM pg_proc p WHERE p.oid='public.lunch_order_self_save_verified(text,uuid,date,text,boolean,text,text)'::regprocedure`);
  check('新函式只允許 service_role 且 search_path 固定', acl.prosecdef && acl.safe_path && acl.service_ok && !acl.anon_ok && !acl.auth_ok, JSON.stringify(acl));
  const oldAcl = await one(`SELECT has_function_privilege('anon','public.order_lunch(text,date,boolean,text)'::regprocedure,'EXECUTE') a,
    has_function_privilege('authenticated','public.order_lunch(text,date,boolean,text)'::regprocedure,'EXECUTE') b`);
  check('166 未修改舊函式 ACL', oldAcl.a && oldAcl.b);

  const future = taiwanDate(2);
  let result = await save('U-A', COMPANY_A, future, 'order', false, '少飯', '測試');
  check('本人可預訂未來日期', result.success === true && result.status === 'ordered' && result.is_vegetarian === false, JSON.stringify(result));
  result = await save('U-A', COMPANY_A, future, 'modify', true, null, '改素食');
  let row = await one(`SELECT employee_id::text,status,is_vegetarian,special_requirements,notes FROM public.lunch_orders WHERE order_date=$1`, [future]);
  check('本人可修改且未傳特殊需求時保留原值', result.success === true && row.employee_id === EMPLOYEE_A
    && row.status === 'ordered' && row.is_vegetarian === true && row.special_requirements === '少飯' && row.notes === '改素食', JSON.stringify(row));
  result = await save('U-A', COMPANY_A, future, 'cancel', false, null, '取消訂購');
  row = await one(`SELECT status,is_vegetarian,special_requirements,notes FROM public.lunch_orders WHERE employee_id=$1 AND order_date=$2`, [EMPLOYEE_A, future]);
  check('本人可取消且保留原餐別欄位', result.success === true && row.status === 'cancelled'
    && row.is_vegetarian === true && row.special_requirements === '少飯', JSON.stringify(row));

  const anotherFuture = taiwanDate(3);
  result = await save('U-A', COMPANY_A, anotherFuture, 'cancel', false, null, '今日不訂購');
  check('無既有資料時可保存不訂購選擇', result.success === true && result.status === 'cancelled', JSON.stringify(result));
  result = await save('U-A', COMPANY_B, future, 'order', false, null, '');
  check('跨公司身分被拒絕', result.success === false && result.error_code === 'employee_not_found', JSON.stringify(result));
  check('跨公司拒絕未改到其他員工', Number((await one(`SELECT count(*) n FROM public.lunch_orders WHERE employee_id='${EMPLOYEE_B}'`)).n) === 0);
  result = await save('U-A', COMPANY_A, taiwanDate(-1), 'order', false, null, '');
  check('過去日期被拒絕', result.success === false && result.error_code === 'invalid_order_date', JSON.stringify(result));
  result = await save('U-A', COMPANY_A, taiwanDate(10), 'modify', false, null, '');
  check('修改不存在的本人訂單被拒絕', result.success === false && result.error_code === 'order_not_found', JSON.stringify(result));
  result = await save('U-A', COMPANY_A, taiwanDate(4), 'proxy', false, null, '');
  check('未知操作被拒絕', result.success === false && result.error_code === 'invalid_action', JSON.stringify(result));
  result = await save('U-A', COMPANY_A, taiwanDate(4), 'order', false, null, 'x'.repeat(501));
  check('過長文字被 DB 再次拒絕', result.success === false && result.error_code === 'text_too_long', JSON.stringify(result));

  await apply(`UPDATE public.test_lunch_deadline SET passed=true`);
  result = await save('U-A', COMPANY_A, taiwanDate(), 'order', false, null, '');
  check('台灣今天超過截止時間被拒絕', result.success === false && result.error_code === 'deadline_passed', JSON.stringify(result));
  result = await save('U-A', COMPANY_A, taiwanDate(5), 'order', false, null, '');
  check('截止時間不阻擋未來日期', result.success === true, JSON.stringify(result));

  if (lockSql && lockRollbackSql) {
    error = await apply(lockSql);
    check('私有 167 可套用且 self-check 通過', error === '', error);
    for (const role of ['anon', 'authenticated']) {
      const insert = await as(role, `INSERT INTO public.lunch_orders(employee_id,order_date) VALUES($1,$2)`, [EMPLOYEE_A, taiwanDate(20)]);
      const update = await as(role, `UPDATE public.lunch_orders SET notes='x' WHERE employee_id=$1`, [EMPLOYEE_A]);
      const remove = await as(role, `DELETE FROM public.lunch_orders WHERE employee_id=$1`, [EMPLOYEE_A]);
      check(`${role} 直接 I/U/D 均回 42501`, [insert, update, remove].every(x => x.code === '42501'),
        [insert.code, update.code, remove.code].join(','));
      const select = await as(role, `SELECT count(*)::int n FROM public.lunch_orders`);
      check(`${role} 仍可 SELECT`, !select.error, select.error);
    }
    result = await save('U-A', COMPANY_A, taiwanDate(6), 'order', false, null, 'RPC');
    check('167 後 verified RPC 仍可寫入', result.success === true, JSON.stringify(result));
    error = await apply(lockRollbackSql);
    check('私有 167 rollback 可套用且精確自檢通過', error === '', error);
    const restored = await as('anon', `UPDATE public.lunch_orders SET notes='rollback-ok' WHERE employee_id=$1`, [EMPLOYEE_A]);
    check('rollback 後原寫入能力恢復', !restored.error, restored.error);
  } else {
    console.log(`  ℹ️ 未提供私有 167 測試包，略過本機限定驗證 — ${privateDir}`);
  }

  error = await apply(rollback);
  check('166 rollback 可套用', error === '', error);
  check('166 rollback 後新函式不存在', (await one(`SELECT to_regprocedure('public.lunch_order_self_save_verified(text,uuid,date,text,boolean,text,text)') IS NULL gone`)).gone === true);
  check('166 rollback 未移除舊函式', (await one(`SELECT to_regprocedure('public.order_lunch(text,date,boolean,text)') IS NOT NULL kept`)).kept === true);

  if (drillSql) {
    error = await apply(drillSql);
    check('私有 drill 單檔可完整執行並 ROLLBACK', error === '', error);
    check('drill 後 166 函式未留存', (await one(`SELECT to_regprocedure('public.lunch_order_self_save_verified(text,uuid,date,text,boolean,text,text)') IS NULL gone`)).gone === true);
  } else {
    console.log(`  ℹ️ 未提供私有 drill，略過本機限定驗證 — ${drillFile}`);
  }

  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  await db.close();
  process.exitCode = fail ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
