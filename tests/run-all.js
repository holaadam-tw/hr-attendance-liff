#!/usr/bin/env node
// ============================================================
// 測試總入口（npm test）
//
// 依序跑完所有套件，任何一支失敗整體就是失敗。
// 個別套件仍可單獨執行，見 package.json 的 test:* scripts。
//
// 為什麼要有這支：
//   原本 npm test 只跑 smoke-test.js，attendance_overview.html（1300+ 行）
//   與 modules/payroll.js 的加班邏輯完全沒有自動測試——改壞了不會有人知道。
//   新增套件請一併加進下面的 SUITES，否則等於沒接上。
// ============================================================

const { spawnSync } = require('child_process');
const path = require('path');

const SUITES = [
  { name: '冒煙測試', file: 'smoke-test.js', env: { SKIP_EXTERNAL_SMOKE: '1' } },
  { name: '打卡相機／照片重試', file: 'checkin-photo-retry.test.js' },
  { name: '打卡環境自我檢查', file: 'checkin-health-check.test.js' },
  { name: '上班待審仍可下班', file: 'pending-checkout.test.js' },
  { name: '補打卡日期與時間導引', file: 'makeup-punch-guidance.test.js' },
  { name: '時數假與缺時稽核', file: 'leave-time-attendance-audit.test.js' },
  { name: '時數假扣午休／兩位小數天數（170）', file: 'hourly-leave-net-lunch.pglite.test.js' },
  { name: '核准請假順延不計遲到（172，PGlite）', file: 'late-count-leave.pglite.test.js' },
  { name: '核准請假遲到薪資／年終（172）', file: 'late-count-leave-payroll.test.js' },
  { name: '年終獎金全年分頁與競態防護', file: 'year-end-bonus-pagination.test.js' },
  { name: '同時請假警告門檻', file: 'concurrent-leave-advisory.test.js' },
  { name: '請假重疊防呆與天數觸發器', file: 'leave-overlap-guard.test.js' },
  { name: '公司假日與缺工分鐘', file: 'holidays-missing-minutes.test.js' },
  { name: '假日維護與核准身分驗證', file: 'holiday-admin-approve-auth.test.js' },
  { name: '月統計請假小數與喪假', file: 'leave-numeric-bereavement.test.js' },
  { name: '補登不算遲到早退', file: 'makeup-not-late.test.js' },
  { name: '早退判定與月統計次數來源', file: 'early-leave-any-time.test.js' },
  { name: '遲到早退以分為單位', file: 'late-minute-granularity.test.js' },
  { name: 'RLS 階段1 employees 寫入鎖定', file: 'rls-employees-write-lock.test.js' },
  { name: '員工 RPC 補強：公務機／管理員帳號保護（128，PGlite 實跑）', file: 'employee-rpc-guard.pglite.test.js' },
  { name: 'LINE 通知結果回饋', file: 'line-notification-delivery.test.js' },
  { name: 'LIFF 過期重登保留表單＋批次存設定（jsdom 實跑）', file: 'liff-relogin-draft.test.js' },
  { name: '缺時 LINE 通知安全開關', file: 'missing-work-hours-notification-control.test.js' },
  { name: 'LINE 推播減量（125，PGlite 實跑）', file: 'line-push-reduction.pglite.test.js' },
  { name: 'LINE Edge Functions（push／webhook）', file: 'line-edge-functions.test.js' },
  { name: 'LINE token 伺服器端化＋設定／平台管理員寫入收斂（126／127／129，PGlite 實跑）', file: 'line-token-server-side.pglite.test.js' },
  { name: 'companies 寫入鎖＋管理動作改由 LINE 驗證身分（130／131／132，PGlite 實跑）', file: 'phase0-verified-admin.pglite.test.js' },
  { name: '前端管理動作改走 LIFF 驗證（130／131／132）', file: 'phase0-frontend-verified-calls.test.js' },
  { name: 'attendance／schedules 只能經伺服器端函式寫入（133／134／135，PGlite 實跑）', file: 'attendance-schedules-write-lock.pglite.test.js' },
  { name: '前端不直接寫 attendance／schedules、換班審核走 LIFF 驗證（133／135）', file: 'attendance-schedules-frontend.test.js' },
  { name: 'leave_requests 只能經 SECURITY DEFINER RPC 寫入（148，PGlite 實跑）', file: 'rls-leave-requests-write-lock.pglite.test.js' },
  { name: 'leave_requests 公司／本人／同公司重疊／公開今日讀取 RPC（149-A，PGlite 實跑）', file: 'leave-requests-read-rpcs.pglite.test.js' },
  { name: '149-B 管理端請假讀取改走 RPC', file: 'leave-requests-admin-rpc.test.js' },
  { name: '149-C 員工端／公開頁請假讀取改走 RPC', file: 'leave-requests-employee-public-rpc.test.js' },
  { name: '薪酬密碼伺服器端比對（136／137，PGlite 實跑）', file: 'payroll-password-server.pglite.test.js' },
  { name: '薪酬密碼前端改伺服器端比對（jsdom 實跑）', file: 'payroll-password-frontend.test.js' },
  { name: 'P1 Phase 1：caller_line_user_id／line_auth_resolve（138，PGlite 實跑）', file: 'line-auth-phase1.pglite.test.js' },
  { name: 'P1 Phase 1：line-auth Edge Function', file: 'line-auth-edge.test.js' },
  { name: 'P1 Phase 1：前端背景建立 LINE session（jsdom 實跑）', file: 'line-auth-frontend.test.js' },
  { name: 'P1 Phase 1：真 supabase-js 驗證 session 與資料 client 隔離', file: 'line-auth-supabase-js.test.js' },
  { name: 'shift_swap_requests 只能經伺服器端函式寫入（139／140，PGlite 實跑）', file: 'shift-swap-write-lock.pglite.test.js' },
  { name: '前端員工端換班改走 LIFF 驗證（139／140）', file: 'shift-swap-frontend.test.js' },
  { name: '公務機改由 LINE 驗證身分（142／143，PGlite 實跑）', file: 'kiosk-verified.pglite.test.js' },
  { name: '公務機請假／補卡共用規則與 verified RPC（151，PGlite 實跑）', file: 'kiosk-leave-makeup-verified.pglite.test.js' },
  { name: '管理員代員工請假 verified RPC（153，PGlite 實跑）', file: 'admin-proxy-leave-verified.pglite.test.js' },
  { name: '管理員補訂當天便當 verified RPC（154，PGlite 實跑）', file: 'admin-lunch-today-verified.pglite.test.js' },
  { name: '公務機當天便當 verified RPC（155，PGlite 可控時鐘）', file: 'kiosk-lunch-today-verified.pglite.test.js' },
  { name: '員工固定便當 verified RPC（156，PGlite 可控時鐘）', file: 'kiosk-default-lunch-verified.pglite.test.js' },
  { name: 'selfies Storage 只允許新增（157，PGlite 實跑）', file: 'selfies-storage-write-lock.pglite.test.js' },
  { name: '員工欄位明確讀取', file: 'employees-read-columns.test.js' },
  { name: '員工欄位讀取授權（PGlite 實跑）', file: 'employees-column-read-grant.pglite.test.js' },
  { name: '出勤欄位明確讀取', file: 'attendance-read-columns.test.js' },
  { name: '出勤欄位讀取授權（PGlite 實跑）', file: 'attendance-column-read-grant.pglite.test.js' },
  { name: '管理端員工敏感欄位 verified RPC（159，PGlite 實跑）', file: 'admin-employee-sensitive-verified.pglite.test.js' },
  { name: '員工欄位讀取授權第二階段（PGlite 實跑）', file: 'employees-column-read-grant-v2.pglite.test.js' },
  { name: '管理端員工敏感欄位前端', file: 'admin-employee-sensitive-frontend.test.js' },
  { name: 'Plan B Batch 1 verified RPC（161，PGlite 實跑）', file: 'planb-batch1-verified.pglite.test.js' },
  { name: 'Plan B Batch 1 line-push actions（161）', file: 'planb-batch1-edge.test.js' },
  { name: 'Plan B Batch 1 前端 verified calls（161）', file: 'planb-batch1-frontend.test.js' },
  { name: '公務機前端改走 LIFF 驗證（142／143）', file: 'kiosk-frontend.test.js' },
  { name: '公務機請假／補卡前端（jsdom／靜態）', file: 'kiosk-leave-makeup-frontend.test.js' },
  { name: '管理員代員工請假前端（jsdom／靜態）', file: 'admin-proxy-leave-frontend.test.js' },
  { name: '管理員補訂當天便當前端（jsdom／靜態）', file: 'admin-lunch-today-frontend.test.js' },
  { name: '公務機當天便當＋固定便當前端（155／156，jsdom／Chromium 360×640）', file: 'kiosk-lunch-today-frontend.test.js' },
  { name: '打卡總覽', file: 'attendance-overview.test.js' },
  { name: '公開出勤頁請假月曆', file: 'leave-calendar-display.test.js' },
  { name: '薪資頁加班來源', file: 'payroll-overtime.test.js' },
  { name: 'RLS 已鎖定資料表', file: 'rls-locked-tables.test.js' },
  { name: '批次薪資設定', file: 'salary-batch.test.js' },
  { name: '便當頁統計只算本公司', file: 'lunch-summary-company.test.js' },
  { name: 'Plan B Batch 2 verified RPC（162，PGlite）', file: 'planb-batch2-verified.pglite.test.js' },
  { name: 'Plan B Batch 2 line-push admin_rpc（162）', file: 'planb-batch2-edge.test.js' },
  { name: 'Plan B Batch 2 前端 callVerifiedRpc（162）', file: 'planb-batch2-frontend.test.js' },
  { name: 'Plan B Batch 2b 打卡總覽改走 LINE 驗證', file: 'planb-batch2b-overview.test.js' },
  // 2026-11-30 hotfix：attendance_public.html 暫時回到改版前，2c 測試先停用（重新改版時恢復）
  // { name: 'Plan B Batch 2c attendance_public 改走 LINE 驗證', file: 'planb-batch2c-public.test.js' },
  { name: 'Plan B Batch 3 self verified RPC（163，PGlite）', file: 'planb-batch3-self-verified.pglite.test.js' },
  { name: 'Plan B Batch 3 line-push self_rpc（163）', file: 'planb-batch3-edge.test.js' },
  { name: 'Plan B Batch 3 受保護檔與打卡範圍', file: 'planb-batch3-scope.test.js' },
  { name: 'Plan B Batch 3 C0＋C1 員工頁改走 LINE 驗證', file: 'planb-batch3-c0c1.test.js' },
  { name: 'Plan B Batch 3 C2 common／records／index／i18n 改走 LINE 驗證', file: 'planb-batch3-c2.test.js' },
  { name: 'Plan B Batch 4 打卡 verified RPC（164，PGlite）', file: 'planb-batch4-punch-verified.pglite.test.js' },
  { name: 'Plan B Batch 4 line-push 打卡 self_rpc（164）', file: 'planb-batch4-edge.test.js' },
  { name: 'Plan B Batch 4 打卡漸進切換與 fallback', file: 'planb-batch4-frontend.test.js' },
  { name: 'Plan B 長期內容與快取一致性契約', file: 'planb-long-lived-contracts.test.js' },
  { name: '165 打卡試點開關只限管理員（PGlite）', file: 'punch-rollout-admin-only.pglite.test.js' },
  { name: '166 便當訂單寫入改走 LINE 驗證（PGlite）', file: 'lunch-order-self-verified.pglite.test.js' },
  { name: '166 便當訂單寫入改走 LINE 驗證（Edge／前端契約）', file: 'lunch-order-self-contract.test.js' },
  { name: '171 外出／返回資料庫與 ACL（PGlite）', file: 'attendance-outing.pglite.test.js' },
  { name: '171 外出／返回 Edge 白名單', file: 'attendance-outing-edge.test.js' },
  { name: '171 外出／返回前端與 360×640 Chromium', file: 'attendance-outing-frontend.test.js' },
  { name: '會計查看連結（唯讀）migration 173', file: 'accountant-report-access.pglite.test.js' },
  { name: '會計查看連結（唯讀）日報／月報與主管畫面一致（PGlite）', file: 'accountant-report-parity.pglite.test.js' },
  { name: '會計查看連結（唯讀）Edge', file: 'accountant-report-edge.test.js' },
  { name: '會計查看連結（唯讀）frontend', file: 'accountant-report-frontend.test.js' },
];

const results = [];
for (const s of SUITES) {
  const r = spawnSync(process.execPath, [path.join(__dirname, s.file)], {
    stdio: 'inherit',
    env: { ...process.env, ...(s.env || {}) }
  });
  results.push({ name: s.name, code: r.status === null ? 1 : r.status });
}

console.log('\n╔═══════════════════════════════════════╗');
console.log('║  總結                                 ║');
console.log('╚═══════════════════════════════════════╝');
results.forEach(r => console.log(`  ${r.code === 0 ? '✅' : '❌'} ${r.name}`));

const failedSuites = results.filter(r => r.code !== 0);
if (failedSuites.length > 0) {
  console.log(`\n  ❌ ${failedSuites.length} 個套件失敗\n`);
  process.exit(1);
}
console.log(`\n  ✅ ${results.length} 個套件全數通過\n`);
