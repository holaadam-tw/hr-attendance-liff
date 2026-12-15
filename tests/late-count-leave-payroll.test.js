// migration 172：薪資／年終前端原文實跑與突變反向對照。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.join(__dirname, '..');
let commonSrc = fs.readFileSync(path.join(root, 'common.js'), 'utf8').replace(/\r\n/g, '\n');
let payrollSrc = fs.readFileSync(path.join(root, 'modules', 'payroll.js'), 'utf8').replace(/\r\n/g, '\n');
let publicSrc = fs.readFileSync(path.join(root, 'attendance_public.html'), 'utf8').replace(/\r\n/g, '\n');
const mutation = process.env.LATE172_MUTATION || '';

function mutate(source, from, to, label) {
  if (!source.includes(from)) throw new Error(`突變目標不存在：${label}`);
  return source.replace(from, to);
}
if (mutation === 'false_to_true') commonSrc = mutate(commonSrc, "if (attendance?.is_late !== true) return false;", "if (attendance?.is_late === null) return false;", mutation);
if (mutation === 'pending_leave') {
  const from = "if (leave?.status !== 'approved') return false;";
  if (!commonSrc.includes(from)) throw new Error(`突變目標不存在：${mutation}`);
  commonSrc = commonSrc.replaceAll(from, "if (leave?.status === 'rejected') return false;");
}
if (mutation === 'threshold') commonSrc = mutate(commonSrc, 'return adjustedMinutes > (Number.isFinite(threshold)', 'return adjustedMinutes >= (Number.isFinite(threshold)', mutation);
if (mutation === 'payroll_raw_flag') payrollSrc = mutate(payrollSrc, 'const lateCount = atts.filter(a => attendanceCountsAsLate(', 'const lateCount = atts.filter(a => a.is_late || attendanceCountsAsLate(', mutation);
if (mutation === 'year_fields') payrollSrc = mutate(payrollSrc, ".select('id, employee_id, date, check_in_time, is_late, employees!inner(company_id)')", ".select('id, employee_id, is_late, employees!inner(company_id)')", mutation);
if (mutation === 'year_schedule') payrollSrc = mutate(payrollSrc, "sb.from('schedules').select('id, employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight)", "sb.from('schedules_broken').select('id, employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight)", mutation);
if (mutation === 'fixed_shift') payrollSrc = mutate(payrollSrc, "employee?.fixed_shift_start || null", "null", mutation);
if (mutation === 'full_attendance') payrollSrc = mutate(payrollSrc, 'const hasFullAtt = (lateCount === 0 && leaveDays === 0);', 'const hasFullAtt = (lateCount > 0 && leaveDays === 0);', mutation);

if (mutation === 'public_raw_flag') publicSrc = mutate(publicSrc, 'is_late: monthIsLateAfterLeave(a, employeeLeaves)', 'is_late: a.is_late', mutation);
if (mutation === 'public_false_to_true') publicSrc = mutate(publicSrc, 'if (attendance?.is_late !== true) return false;', '', mutation);
if (mutation === 'public_no_leave') publicSrc = mutate(publicSrc, 'if (!leaveMovesStart) return true;', '', mutation);
if (mutation === 'public_minutes') publicSrc = mutate(publicSrc, 'const late = monthLeaveAdjustedLateMinutes(', 'const late = a.is_late !== true ? 0 : monthLeaveAdjustedLateMinutes(', mutation);

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${ok ? '' : ` → 得到 ${JSON.stringify(got)}，應為 ${JSON.stringify(want)}`}`);
}
function check(name, ok) {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}`);
}
function grab(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`找不到函式：${name}`);
  let depth = 0, opened = false;
  for (let i = source.indexOf(') {', start); i < source.length; i++) {
    if (source[i] === '{') { depth++; opened = true; }
    if (source[i] === '}' && opened && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`函式括號不完整：${name}`);
}

const settings = { lunch_break_start:'12:00', lunch_break_end:'13:00', late_threshold_minutes:'0' };
const DAY = '2026-12-16';
const EMP = 'employee-1';
const approvedAm = [{ employee_id:EMP, leave_period:'am', start_date:DAY, end_date:DAY, status:'approved' }];
const scheduleMap = { [EMP]: { [DAY]: { shift_types: { start_time:'08:00', end_time:'17:00', is_overnight:false } } } };

const vm = new Function('settings', 'scheduleMap', 'leaves', `
  const getCachedSetting = key => settings[key];
  ${['leaveTimeToMinutes','getLunchBreakMinutes','getTaiwanMinutesFromTimestamp','getLeaveAdjustedLateMinutes','isLateAfterLeave'].map(n => grab(commonSrc,n)).join('\n')}
  const window = { leaveTimeToMinutes, isLateAfterLeave };
  let payrollScheduleMap = scheduleMap;
  let payrollLeavesByEmployee = { '${EMP}': leaves };
  let payrollBrackets = [];
  let payrollAdjustments = {};
  ${['toTaipeiDate','buildTaipeiDateTime','calcLunchOverlapMs','calcLeaveOverlapMs','calcCappedWorkHours','attendanceShiftStartMinutes','attendanceCountsAsLate','prLookupBracket','calcEmployeePayroll'].map(n => grab(payrollSrc,n)).join('\n')}
  return { isLateAfterLeave, attendanceCountsAsLate, calcEmployeePayroll };
`)(settings, scheduleMap, approvedAm);

const attendance = (time, isLate = true) => ({ employee_id:EMP, date:DAY, check_in_time:`${DAY}T${time}+08:00`, check_out_time:`${DAY}T17:00:00+08:00`, total_work_hours:4, is_late:isLate });
const salary = { salary_type:'monthly', base_salary:30000, full_attendance_bonus:1000, tax_rate:5 };
const employee = { id:EMP, name:'測試員工', employee_number:'T001', department:'測試部', status:'approved' };
const payrollSettings = { work_days_per_month:22, late_deduction_per_time:100, overtime_rate:1.34, overtime_rate_2:1.67 };
const calculate = att => vm.calcEmployeePayroll(employee, salary, [att], { total:0, personal:0 }, 0, 2026, 12, payrollSettings, 22);

console.log('\n=== 純函式與月薪資 ===');
eq('上午假 12:56 不算遲到', vm.attendanceCountsAsLate(attendance('12:56:00'), approvedAm, scheduleMap), false);
eq('13:00:57 以分為單位且容忍 0，仍不算遲到', vm.attendanceCountsAsLate(attendance('13:00:57'), approvedAm, scheduleMap), false);
eq('13:03 仍算遲到', vm.attendanceCountsAsLate(attendance('13:03:00'), approvedAm, scheduleMap), true);
eq('pending 上午假不抵遲到', vm.attendanceCountsAsLate(attendance('12:56:00'), [{...approvedAm[0],status:'pending'}], scheduleMap), true);
eq('原 false 永遠不變 true', vm.attendanceCountsAsLate(attendance('13:03:00', false), approvedAm, scheduleMap), false);
eq('common 純函式本身也不把 false 變 true', vm.isLateAfterLeave(attendance('13:03:00', false), approvedAm, 480, 0), false);
eq('缺排班資料時保留原 true', vm.attendanceCountsAsLate(attendance('12:56:00'), approvedAm, {}), true);
eq('固定班資料可在沒有 schedules 時正確扣假', vm.attendanceCountsAsLate(
  attendance('12:56:00'), approvedAm, {}, { fixed_shift_start:'08:00', fixed_shift_end:'17:00' }
), false);

const covered = calculate(attendance('12:56:00'));
eq('calcEmployeePayroll late_count／扣款／全勤連動', {
  late_count: covered.calculation_details.late_count,
  late_deduction: covered.late_deduction,
  full_attendance: covered.calculation_details.full_attendance,
  full_attendance_bonus: covered.full_attendance_bonus
}, { late_count:0, late_deduction:0, full_attendance:true, full_attendance_bonus:1000 });
const late = calculate(attendance('13:03:00'));
eq('超過順延時間仍扣一次且失去全勤', {
  late_count: late.calculation_details.late_count,
  late_deduction: late.late_deduction,
  full_attendance: late.calculation_details.full_attendance,
  full_attendance_bonus: late.full_attendance_bonus
}, { late_count:1, late_deduction:100, full_attendance:false, full_attendance_bonus:0 });

console.log('\n=== 年終頁資料流 ===');
check('年度 attendance 查詢補齊 id／date／check_in_time 並穩定排序', payrollSrc.includes(".select('id, employee_id, date, check_in_time, is_late, employees!inner(company_id)')") && payrollSrc.includes(".order('date').order('id')"));
check('年度同公司 schedules 也使用完整分頁', payrollSrc.includes("fetchAllPages(() => sb.from('schedules').select('id, employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight), employees!schedules_employee_id_fkey!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', `${year}-01-01`).lte('date', `${year}-12-31`).order('date').order('id'))"));
check('年度員工查詢補固定班欄位', payrollSrc.includes('hire_date, shift_mode, fixed_shift_start, fixed_shift_end'));
check('年度以核准假單、排班與員工固定班建 lateMap', payrollSrc.includes('bonusLeavesByEmployee') && payrollSrc.includes('attendanceCountsAsLate(a, bonusLeavesByEmployee[a.employee_id] || [], bonusScheduleMap, bonusEmployeeMap[a.employee_id])'));
const yearRows = [attendance('12:56:00'), attendance('13:03:00'), attendance('13:04:00', false)];
eq('年終 lateMap 行為只計真正遲到', yearRows.filter(a => vm.attendanceCountsAsLate(a, approvedAm, scheduleMap)).length, 1);

console.log('\n=== 會計查看頁 ===');
const pub = new Function(`
  const MONTHLY_LATE_BASELINE_MIN = 480; const monthLateThreshold = 0; const monthLunchRange = { start:720, end:780 };
  ${['taipeiMinutesOfDay','monthLeaveTimeToMinutes','monthLeaveAdjustedLateMinutes','monthIsLateAfterLeave'].map(n => grab(publicSrc,n)).join('\n')}
  return { monthIsLateAfterLeave, monthLeaveAdjustedLateMinutes };
`)();
eq('查看頁：上午假 12:56 不標遲到', pub.monthIsLateAfterLeave(attendance('12:56:00'), approvedAm), false);
eq('查看頁：13:03 仍標遲到', pub.monthIsLateAfterLeave(attendance('13:03:00'), approvedAm), true);
eq('查看頁：未核准照標', pub.monthIsLateAfterLeave(attendance('12:56:00'), [{ ...approvedAm[0], status:'pending' }]), true);
eq('查看頁：原 false 不變 true', pub.monthIsLateAfterLeave(attendance('13:03:00', false), approvedAm), false);
eq('查看頁：沒有假單時完全保留原標記（含 08:00）', pub.monthIsLateAfterLeave(attendance('08:00:30'), []), true);
check('查看頁：展開明細使用扣假後標記', publicSrc.includes('is_late: monthIsLateAfterLeave(a, employeeLeaves)'));
check('查看頁：月遲到分鐘維持原算法，不受 is_late 標記影響', publicSrc.includes('const late = monthLeaveAdjustedLateMinutes('));
for (let m = 475; m <= 840; m++) {
  const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:30`;
  const leaveSets = [[], approvedAm, [{ ...approvedAm[0], leave_period:'hourly', leave_start_time:'08:00', leave_end_time:'10:00' }], [{ ...approvedAm[0], leave_period:'pm' }]];
  if (leaveSets.some(l => pub.monthIsLateAfterLeave(attendance(t), l) !== vm.isLateAfterLeave(attendance(t), l, 480, 0))) { check(`查看頁與 common 一致 ${t}`, false); break; }
  if (m === 840) check('查看頁與 common 07:55–14:00 逐分鐘一致', true);
}

if (!mutation) {
  console.log('\n=== 突變反向對照 ===');
  for (const kind of ['false_to_true','pending_leave','threshold','payroll_raw_flag','year_fields','year_schedule','fixed_shift','full_attendance','public_raw_flag','public_false_to_true','public_no_leave','public_minutes']) {
    const child = spawnSync(process.execPath, [__filename], {
      cwd: root, encoding: 'utf8', env: { ...process.env, LATE172_MUTATION: kind }
    });
    check(`突變 ${kind} 會被測試攔下`, child.status !== 0);
  }
}

console.log(`\n  結果：${pass} 通過，${fail} 失敗`);
if (fail) process.exit(1);
