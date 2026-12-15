#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'migrations', '163_planb_batch3_self_verified.sql'), 'utf8');
const rollback = fs.readFileSync(path.join(root, 'migrations', '163_planb_batch3_self_verified_rollback.sql'), 'utf8');
const handler = fs.readFileSync(path.join(root, 'supabase', 'functions', 'line-push', 'handler.ts'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

console.log('\n=== Plan B 第三批長期安全契約 ===');
check('migration 與 rollback 不含交易控制語句',
  !/^\s*(BEGIN|COMMIT)\s*;/im.test(migration) && !/^\s*(BEGIN|COMMIT)\s*;/im.test(rollback));

const deferred = ['log_checkin_failure', 'quick_check_in', 'quick_check_out_after_clock_in_makeup', 'get_my_makeup_requests', 'submit_makeup_punch'];
check('163 未建立任何第四批 wrapper', deferred.every(name => !migration.includes(`public.${name}_verified`)));
const selfSpecSection = handler.slice(handler.indexOf('export const SELF_RPC_SPECS'), handler.indexOf('export function recipientKind'));
check('第四批完成後 self_rpc 白名單精確納入五支函式', deferred.every(name => new RegExp(`\\b${name}\\s*:`).test(selfSpecSection)));
check('171 新增公司外出查詢後 admin_rpc 白名單為 30 支',
  (handler.slice(handler.indexOf('export const ADMIN_RPC_SPECS'), handler.indexOf('const signature')).match(/^\s{2}\w+: \{ params:/gm) || []).length === 30);

console.log(`\n結果：${pass} 通過，${fail} 失敗`);
process.exitCode = fail ? 1 : 0;
