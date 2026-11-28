// ============================================================
// migration 165：打卡試點開關 punch_verified_rollout 只有管理員能改＋格式／名單檢查 — PGlite 實跑
// 流程：base schema ＋ 125 ＋ 正式庫政策快照 → 126 → 129 → 127（＝正式現況）→ 165，逐情境驗證；最後 rollback 再重套。
// 反向對照：MIGRATION165_FILE 指向 rollback 檔（＝現行定義）→ 主管可改、格式不檢查，測試應失敗。
// ============================================================
const fs = require('fs');
const path = require('path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(f, 'utf8');
const mig = n => read(path.join(root, 'migrations', n));
const m165 = read(process.env.MIGRATION165_FILE || path.join(root, 'migrations', '165_punch_rollout_admin_only.sql'));
const m165rb = mig('165_punch_rollout_admin_only_rollback.sql');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✅ ${name}`); } else { fail++; console.log(`  ❌ ${name}${detail ? '  → ' + detail : ''}`); }
}

const A = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const B = '11111111-2222-3333-4444-555555555555';
const E = {
  admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2',
  e1: '00000000-0000-0000-0000-0000000000e1', gone: '00000000-0000-0000-0000-0000000000e9',
  kiosk: '00000000-0000-0000-0000-0000000000c1', bUser: '00000000-0000-0000-0000-0000000000b2',
};

(async () => {
  console.log('\n=== 165 打卡試點開關只限管理員（PGlite）===');
  const db = new PGlite();
  const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  await db.exec(read(path.join(__dirname, 'fixtures', 'line_push_base_schema.sql')));
  await db.exec(mig('125_line_push_budget_and_digest.sql'));
  await db.exec(read(path.join(__dirname, 'fixtures', 'system_settings_prod_rls.sql')));
  await db.exec(`
    INSERT INTO public.companies (id, name) VALUES ('${A}', '大正科技'), ('${B}', '別家公司');
    INSERT INTO public.employees (id, company_id, employee_number, name, line_user_id, role, is_kiosk, is_active) VALUES
      ('${E.admin}', '${A}', 'A01', '主管甲', 'Uadmin', 'admin', false, true),
      ('${E.mgr}', '${A}', 'A02', '主管乙', 'Umgr', 'manager', false, true),
      ('${E.e1}', '${A}', 'E01', '員工一', 'U1', 'user', false, true),
      ('${E.gone}', '${A}', 'E09', '離職', 'U9', 'user', false, false),
      ('${E.kiosk}', '${A}', 'K01', '公務機', 'Ukiosk', 'manager', true, true),
      ('${E.bUser}', '${B}', 'B02', '別家員工', 'UB1', 'user', false, true);`);
  for (const f of ['126_line_push_server_token.sql', '129_platform_admin_write_lock.sql', '127_system_settings_lock.sql']) await db.exec(mig(f));
  let err = '';
  try { await db.exec(m165); } catch (e) { err = e.message; }
  check('165 可套用（含 ACL 自檢）', err === '', err);

  const save = async (uid, value, company = A) => {
    await db.exec('SET ROLE service_role');
    try {
      return (await db.query(`SELECT public.admin_save_setting($1, $2, 'punch_verified_rollout', $3::jsonb, 'punch rollout') AS r`,
        [company, uid, JSON.stringify(value)])).rows[0].r;
    } finally { await db.exec('RESET ROLE'); }
  };
  const stored = async () => (await one(`SELECT value FROM public.system_settings WHERE company_id = $1 AND key = 'punch_verified_rollout'`, [A]))?.value;

  let r = await save('Umgr', { mode: 'pilot', pilot_employee_ids: [E.e1] });
  check('主管改打卡試點開關：拒絕（限管理員）', r?.error_code === 'admin_only' && (await stored()) === undefined, JSON.stringify(r));
  r = await save('U1', { mode: 'on', pilot_employee_ids: [] });
  check('一般員工：拒絕', r?.error_code === 'access_denied');
  r = await save('Uadmin', { mode: 'pilot', pilot_employee_ids: [E.e1.toUpperCase(), E.e1] });
  let v = await stored();
  check('管理員設試點：成功，名單去重、轉小寫', r?.success === true && v.mode === 'pilot' && v.pilot_employee_ids.length === 1 && v.pilot_employee_ids[0] === E.e1, JSON.stringify(v));
  r = await save('Uadmin', { mode: 'pilot', pilot_employee_ids: [E.e1], extra: 'x' });
  v = await stored();
  check('多餘欄位會被丟掉（只存 mode＋名單）', r?.success === true && Object.keys(v).sort().join(',') === 'mode,pilot_employee_ids');
  for (const [label, val] of [
    ['mode 不合法', { mode: 'all', pilot_employee_ids: [] }],
    ['不是物件', ['pilot']],
    ['名單不是陣列', { mode: 'pilot', pilot_employee_ids: E.e1 }],
    ['名單有非 UUID', { mode: 'pilot', pilot_employee_ids: ['E01'] }],
    ['名單有別家公司員工', { mode: 'pilot', pilot_employee_ids: [E.bUser] }],
    ['名單有離職員工', { mode: 'pilot', pilot_employee_ids: [E.gone] }],
    ['名單有公務機帳號', { mode: 'pilot', pilot_employee_ids: [E.kiosk] }],
    ['名單超過 50 人', { mode: 'pilot', pilot_employee_ids: Array.from({ length: 51 }, () => E.e1) }],
  ]) {
    r = await save('Uadmin', val);
    check(`${label}：拒絕且原設定不變`, r?.error_code === 'invalid_value' && (await stored()).pilot_employee_ids[0] === E.e1, JSON.stringify(r));
  }
  r = await save('Uadmin', { mode: 'off', pilot_employee_ids: [] });
  check('管理員切回 off：成功', r?.success === true && (await stored()).mode === 'off');
  r = await save('Umgr', { mode: 'off', pilot_employee_ids: [] });
  check('主管連切回 off 也不行（避免誤改，管理員處理）', r?.error_code === 'admin_only');
  await db.exec('SET ROLE service_role');
  r = (await db.query(`SELECT public.admin_save_setting($1, 'Umgr', 'late_threshold_minutes', '5'::jsonb, 'x') AS r`, [A])).rows[0].r;
  await db.exec('RESET ROLE');
  check('其他一般設定主管仍可改（行為不變）', r?.success === true);
  const acl = await one(`SELECT has_function_privilege('anon','public.admin_save_setting(uuid,text,text,jsonb,text)','EXECUTE') a,
                                has_function_privilege('service_role','public.admin_save_setting(uuid,text,text,jsonb,text)','EXECUTE') s`);
  check('ACL 不變：anon 不能執行、service_role 可以', acl.a === false && acl.s === true);

  err = '';
  try { await db.exec(m165rb); } catch (e) { err = e.message; }
  r = await save('Umgr', { mode: 'pilot', pilot_employee_ids: [E.e1] });
  check('rollback 後回到現行行為（主管可改）', err === '' && r?.success === true, err || JSON.stringify(r));
  err = '';
  try { await db.exec(m165); await db.exec(m165); } catch (e) { err = e.message; }
  check('165 可重複套用', err === '', err);

  console.log(`\n結果：${pass} 通過、${fail} 失敗`);
  process.exit(fail > 0 ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
