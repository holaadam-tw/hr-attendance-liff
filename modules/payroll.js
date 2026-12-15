// ============================================================
// modules/payroll.js — 獎金試算 / 薪資發放 / 勞健保級距
// 依賴 common.js 全域: sb, showToast, escapeHTML, friendlyError,
//   writeAuditLog, setBtnLoading, parseMoney, formatNT, toMoneyStr,
//   formatMoneyInput, fmtDate
// ============================================================

// ===== 獎金常數 =====
export const BONUS_MATRIX = {
    S: { A: 2.0, B: 1.8, C: 1.5 },
    A: { A: 1.5, B: 1.3, C: 1.0 },
    B: { A: 1.0, B: 0.8, C: 0.5 }
};
const FULL_ATTENDANCE_BONUS = 3000;
const LATE_PENALTY_PER = 200;
const GRADE_LABELS = { A: '全勤', B: '正常', C: '待加強' };
const PERF_LABELS = { S: '卓越', A: '優良', B: '普通' };
const BENMI_COMPANY_ID = 'fb1f6b5f-dcd5-4262-a7de-e7c357662639';

// ===== 獎金模組狀態 =====
let bonusEmployees = [];
let bonusPerformance = {};
let bonusAdjustments = {};
let bonusLoadRequestId = 0;

// ===== 薪資模組狀態 =====
let payrollEmployees = [];
let payrollAdjustments = {};   // { empId: { amount: 0, note: '' } }
let payrollBrackets = [];
let payrollIsPublished = false;
let payrollScheduleMap = {};
let payrollLeavesByEmployee = {};   // 已核准假單，計薪工時扣除中途請假用

// 161：薪資／薪資設定一律經 Edge 驗證 LIFF 身分，再由 service_role 呼叫 verified wrapper。
// 保留 Supabase RPC 的 { data, error } 外形，避免改動既有畫面錯誤與解鎖流程。
async function callPayrollVerified(action, payload, fallbackMessage) {
    const result = await callVerifiedAction(action, payload);
    if (!result.ok) {
        const error = new Error(result.message || fallbackMessage);
        error.code = result.code;
        return { data: null, error };
    }
    return { data: result.data?.result ?? null, error: null };
}

function calcLeaveOverlapDays(leave, rangeStart, rangeEnd) {
    const ls = new Date((leave.start_date || rangeStart) + 'T00:00:00+08:00');
    const le = new Date((leave.end_date || leave.start_date || rangeEnd) + 'T00:00:00+08:00');
    const rs = new Date(rangeStart + 'T00:00:00+08:00');
    const re = new Date(rangeEnd + 'T00:00:00+08:00');
    const overlapStart = ls > rs ? ls : rs;
    const overlapEnd = le < re ? le : re;
    if (overlapEnd < overlapStart) return 0;
    const overlapDays = Math.max(0, (overlapEnd - overlapStart) / 86400000 + 1);
    const originalDays = Math.max(1, (le - ls) / 86400000 + 1);
    // 時數假由起訖分鐘精算：舊資料 days 只有一位小數（2 小時存成 0.3 天），直接用會多扣事假
    const hourlyDays = typeof window !== 'undefined' ? window.getHourlyLeaveDays?.(leave) : null;
    if (Number.isFinite(hourlyDays)) return hourlyDays;
    const storedDays = Number(leave.days);
    if (Number.isFinite(storedDays) && storedDays > 0) {
        return storedDays * (overlapDays / originalDays);
    }
    return overlapDays;
}

export function clearPayrollState() {
    bonusLoadRequestId++;
    bonusEmployees = [];
    bonusPerformance = {};
    bonusAdjustments = {};
    payrollEmployees = [];
    payrollAdjustments = {};
    payrollBrackets = [];
    payrollIsPublished = false;
    payrollScheduleMap = {};
    payrollLeavesByEmployee = {};
}

const MAX_QUERY_PAGES = 10000;

export async function fetchAllPages(buildQuery, pageSize = 1000) {
    const rows = [];
    let offset = 0;
    for (let page = 0; page < MAX_QUERY_PAGES; page++) {
        const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
        if (error) return { data: null, error };
        const pageRows = data || [];
        if (pageRows.length === 0) return { data: rows, error: null };
        rows.push(...pageRows);
        offset += pageRows.length;
    }
    return { data: null, error: new Error(`分頁查詢超過安全上限 ${MAX_QUERY_PAGES} 頁`) };
}

// ===== Tab 切換 =====
export function switchPayTab(tab, btn) {
    // 隱藏所有 tab 內容
    document.querySelectorAll('.payTabContent').forEach(el => el.style.display = 'none');
    // 重設所有按鈕樣式
    document.querySelectorAll('.payTab').forEach(b => {
        b.style.background = 'transparent';
        b.style.color = '#94A3B8';
        b.style.boxShadow = 'none';
    });
    // 顯示選中的 tab
    document.getElementById(`payTab${tab.charAt(0).toUpperCase() + tab.slice(1)}`).style.display = 'block';
    // 高亮按鈕
    if (btn) {
        btn.style.background = '#fff';
        btn.style.color = '#4F46E5';
        btn.style.boxShadow = '0 1px 4px rgba(0,0,0,0.08)';
    }
    // 載入對應資料
    if (tab === 'payroll') initPayrollPage();
    if (tab === 'calc' && typeof window.adminCalcSalary === 'function') window.adminCalcSalary();
    if (tab === 'bonus') loadHybridBonusData();
    if (tab === 'setting') { loadInsuranceBrackets(); if (typeof window.loadSettingTabSalary === 'function') window.loadSettingTabSalary(); }
    if (tab === 'audit') initAuditPage();
}

// ===== 📋 遲到 / 缺勤核對 =====
// 目的：讓業主逐人核對遲到次數與缺勤，對照薪資扣款是否正確。
// 遲到判定沿用 DB 已存的 is_late（打卡當下依上班時間+寬限判定），扣款＝次數×每次金額。
export function initAuditPage() {
    const yEl = document.getElementById('auditYear');
    const mEl = document.getElementById('auditMonth');
    if (!yEl || !mEl) return;
    if (yEl.options.length === 0) {
        const now = new Date();
        const cy = now.getFullYear();
        for (let y = cy; y >= cy - 2; y--) yEl.innerHTML += `<option value="${y}">${y} 年</option>`;
        for (let m = 1; m <= 12; m++) mEl.innerHTML += `<option value="${m}">${m} 月</option>`;
        const prev = new Date(cy, now.getMonth() - 1, 1);
        yEl.value = prev.getFullYear();
        mEl.value = prev.getMonth() + 1;
    }
}

// 未排班時的預設上班基準；核准上午半天假會由共用函式調整為 13:00。
const AUDIT_SHIFT_START_MIN = 8 * 60;

// 台北時間的「當日分鐘數」（0~1439），用於算遲到分鐘
function taipeiMinutes(iso) {
    const hm = new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' });
    return parseInt(hm.slice(0, 2), 10) * 60 + parseInt(hm.slice(3, 5), 10);
}

// 整日假直接使用 DB 已排除休假日的 days；時數假優先使用實際起訖，舊資料才回退 leave_hours。
function leaveHoursInMonth(leave) {
    return window.getLeaveHoursForAudit?.(leave) || 0;
}

// 時數格式：8 → "8hr"，9.87 → "9hr52m"
function fmtHours(h) {
    if (!h || h <= 0) return '-';
    let hh = Math.floor(h + 1e-9);
    let mm = Math.round((h - hh) * 60);
    if (mm >= 60) { hh += 1; mm -= 60; }
    return mm > 0 ? `${hh}hr${mm}m` : `${hh}hr`;
}

export async function loadAuditData() {
    const year = parseInt(document.getElementById('auditYear').value);
    const month = parseInt(document.getElementById('auditMonth').value);
    const loadEl = document.getElementById('auditLoading');
    const contentEl = document.getElementById('auditContent');
    const sumEl = document.getElementById('auditSummary');
    const btn = document.getElementById('calcAuditBtn');
    if (!contentEl) return;

    const mm = String(month).padStart(2, '0');
    const startDate = `${year}-${mm}-01`;
    const lastDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;

    if (sumEl) sumEl.style.display = 'none';
    contentEl.innerHTML = '';
    if (loadEl) loadEl.style.display = 'block';
    const origText = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 計算中...'; }

    try {
        const [empRes, salaryRes, attRes, leaveRes, otRes, schedRes, auditHolidaySet] = await Promise.all([
            sb.from('employees').select('id, name, employee_number, department, status, salary_type, resigned_date').eq('company_id', window.currentCompanyId).eq('no_checkin', false).in('status', ['approved', 'resigned']),
            callPayrollVerified('payroll_salaries_get', { company_id: window.currentCompanyId }, '薪資資料載入失敗'),
            sb.from('attendance').select('employee_id, date, check_in_time, is_manual, employees!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', startDate).lte('date', endDate),
            callVerifiedRpc('get_company_leave_requests_for_audit', {
                p_company_id: window.currentCompanyId,
                p_line_user_id: window.currentAdminEmployee?.line_user_id || liffProfile?.userId || null,
                p_from: startDate,
                p_to: endDate,
                p_include_pending: false
            }),
            // overtime_requests 改走 RPC（migration 109；110 收 RLS 後直接查表會查不到）
            callVerifiedRpc('get_company_overtime_requests', {
                p_company_id: window.currentCompanyId,
                p_line_user_id: window.currentAdminEmployee?.line_user_id || null,
                p_from: startDate, p_to: endDate, p_status: 'approved', p_limit: 1000
            }).then(r => r).catch(() => ({ data: [] })),
            sb.from('schedules').select('employee_id, date, is_off_day, employees!schedules_employee_id_fkey!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', startDate).lte('date', endDate).then(r => r).catch(() => ({ data: [] })),
            loadCompanyHolidaySet(startDate, endDate)   // 118
        ]);
        if (empRes.error) throw empRes.error;
        if (leaveRes.error) throw leaveRes.error;

        const salaryMap = {};
        (salaryRes.data || []).forEach(s => { salaryMap[s.employee_id] = s; });

        const attMap = {};
        (attRes.data || []).forEach(a => { (attMap[a.employee_id] = attMap[a.employee_id] || []).push(a); });

        // 請假：分成特休（annual）時數 與 其他假時數
        const leaveMap = {};
        const approvedLeavesByEmployee = {};
        (leaveRes.data || []).forEach(l => {
            const h = leaveHoursInMonth(l);
            const m = leaveMap[l.employee_id] = leaveMap[l.employee_id] || { annualH: 0, otherH: 0 };
            if (l.leave_type === 'annual') m.annualH += h; else m.otherH += h;
            (approvedLeavesByEmployee[l.employee_id] = approvedLeavesByEmployee[l.employee_id] || []).push(l);
        });

        // 加班：核准時數。不分 source_type——late_close_auto 現在是主管在打卡總覽
        // 逐筆確認的結果（migration 108 confirm_daily_overtime），與員工自送的申請
        // 一樣經過人為把關，業主 2026-08-05 指示一併計入。查詢已 filter
        // status='approved'，未確認與否決的不會進來。這裡是本頁加班時數的唯一來源
        // （calcEmployeePayroll 沒有另一條從 attendance 推估的路），不會重複計算。
        const otMap = {};
        (otRes.data || []).forEach(o => {
            const h = o.final_hours ?? o.approved_hours ?? o.actual_hours ?? o.planned_hours ?? o.hours ?? 0;
            otMap[o.employee_id] = (otMap[o.employee_id] || 0) + Number(h || 0);
        });

        const schedMap = {};
        (schedRes.data || []).forEach(s => {
            if (!schedMap[s.employee_id]) schedMap[s.employee_id] = {};
            schedMap[s.employee_id][s.date] = s;
        });

        const skipAutoAbsence = isBenmiPayrollCompany();
        const rows = (empRes.data || []).map(emp => {
            if (emp.status === 'resigned' && emp.resigned_date && emp.resigned_date < startDate) return null;
            const atts = attMap[emp.id] || [];
            // 遲到分鐘會扣除核准假：上午半天以 13:00 起算；時數假只在連續銜接上班起點時延後基準。
            const lateList = [];
            let lateMin = 0, afternoonCnt = 0;
            atts.filter(a => a.check_in_time).forEach(a => {
                const cm = taipeiMinutes(a.check_in_time);
                const late = window.getLeaveAdjustedLateMinutes?.(
                    cm, String(a.date).slice(0, 10), approvedLeavesByEmployee[emp.id] || [], AUDIT_SHIFT_START_MIN
                ) ?? Math.max(0, cm - AUDIT_SHIFT_START_MIN);
                if (late > 0) {
                    lateMin += late;
                    const afternoon = cm >= 12 * 60;
                    if (afternoon) afternoonCnt++;
                    const hm = new Date(a.check_in_time).toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit' });
                    lateList.push({ date: a.date.slice(5), hm, min: late, afternoon, manual: !!a.is_manual });
                }
            });
            lateList.sort((x, y) => x.date.localeCompare(y.date));

            const distinctDates = new Set(atts.filter(a => a.check_in_time).map(a => a.date));
            const actualDays = distinctDates.size;
            const lv = leaveMap[emp.id] || { annualH: 0, otherH: 0 };
            const annualDays = Math.round(lv.annualH / 8 * 10) / 10;
            const leaveHours = lv.otherH;
            const otHours = Math.round((otMap[emp.id] || 0) * 10) / 10;
            const leaveDaysTotal = (lv.annualH + lv.otherH) / 8;

            let effEnd = endDate;
            if (emp.status === 'resigned' && emp.resigned_date && emp.resigned_date < endDate) effEnd = emp.resigned_date;
            const expected = computeEmployeeExpectedDays(emp.id, startDate, effEnd, schedMap, auditHolidaySet);
            const salaryType = (salaryMap[emp.id]?.salary_type) || emp.salary_type || 'monthly';
            const monthly = salaryType === 'monthly';
            const absent = (monthly && !skipAutoAbsence) ? Math.max(0, Math.round((expected - actualDays - leaveDaysTotal) * 10) / 10) : null;

            return {
                no: emp.employee_number, name: emp.name, dept: emp.department || '', monthly,
                lateMin, afternoonCnt, annualDays, leaveHours, otHours,
                actualDays, expected, absent, lateList
            };
        }).filter(Boolean).sort((a, b) => a.no.localeCompare(b.no));

        renderAuditView(rows, { year, month });
        if (loadEl) loadEl.style.display = 'none';
    } catch (e) {
        if (loadEl) loadEl.style.display = 'none';
        contentEl.innerHTML = `<p style="text-align:center;color:#DC2626;padding:20px;">❌ 計算失敗：${e.message}</p>`;
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = origText; }
    }
}

function renderAuditView(rows, meta) {
    const contentEl = document.getElementById('auditContent');
    const sumEl = document.getElementById('auditSummary');
    const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    const tot = {
        people: rows.length,
        lateMin: rows.reduce((s, r) => s + r.lateMin, 0),
        afternoon: rows.reduce((s, r) => s + r.afternoonCnt, 0),
        otHours: Math.round(rows.reduce((s, r) => s + r.otHours, 0) * 10) / 10
    };

    if (sumEl) {
        sumEl.style.display = 'grid';
        sumEl.innerHTML = `
            <div style="text-align:center;"><div style="font-size:11px;opacity:.85;">核對人數</div><div style="font-size:22px;font-weight:900;">${tot.people}</div></div>
            <div style="text-align:center;"><div style="font-size:11px;opacity:.85;">遲到總分鐘</div><div style="font-size:22px;font-weight:900;">${tot.lateMin}</div></div>
            <div style="text-align:center;"><div style="font-size:11px;opacity:.85;">下午打卡(需剔除)</div><div style="font-size:22px;font-weight:900;">${tot.afternoon} 筆</div></div>
            <div style="text-align:center;"><div style="font-size:11px;opacity:.85;">加班總時數</div><div style="font-size:22px;font-weight:900;">${tot.otHours}</div></div>`;
    }

    const cell = 'padding:9px 8px;border-bottom:1px solid #EEF2F6;white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums;';
    const cellL = cell.replace('text-align:right', 'text-align:left');
    const zero = 'color:#B6BEC8;';
    let html = `<div style="overflow-x:auto;-webkit-overflow-scrolling:touch;"><table style="border-collapse:collapse;width:100%;min-width:640px;font-size:13px;">
        <thead><tr style="background:#F1F5F9;color:#64748B;font-size:11px;">
            <th style="${cellL}text-align:left;">員工</th>
            <th style="${cell}">遲到(分)</th><th style="${cell}">特休</th>
            <th style="${cell}">請假</th><th style="${cell}">加班</th>
            <th style="${cell}">出勤</th><th style="${cell}">缺勤</th>
        </tr></thead><tbody>`;
    rows.forEach(r => {
        const lateColor = r.lateMin >= 120 ? '#DC2626' : r.lateMin >= 30 ? '#B45309' : '#0F172A';
        const lateTxt = r.lateMin > 0
            ? `<span style="font-weight:800;color:${lateColor};">${r.lateMin}</span>${r.afternoonCnt > 0 ? `<span style="color:#B45309;font-weight:800;" title="含 ${r.afternoonCnt} 筆下午打卡，分鐘灌大">＊</span>` : ''}`
            : `<span style="${zero}">0</span>`;
        const annualTxt = r.annualDays > 0 ? `${r.annualDays}天` : `<span style="${zero}">-</span>`;
        const leaveTxt = r.leaveHours > 0 ? fmtHours(r.leaveHours) : `<span style="${zero}">-</span>`;
        const otTxt = r.otHours > 0 ? `${r.otHours}hr` : `<span style="${zero}">-</span>`;
        const absTxt = r.monthly ? (r.absent > 0 ? `<span style="color:#DC2626;">${r.absent}天</span>` : `<span style="${zero}">0</span>`) : `<span style="${zero}">—</span>`;
        html += `<tr>
            <td style="${cellL}"><div style="font-weight:700;color:#0F172A;">${esc(r.name)}</div><div style="font-size:10px;color:#94A3B8;">${esc(r.no)}${r.dept ? ' · ' + esc(r.dept) : ''}${r.monthly ? ' · 月薪' : ''}</div></td>
            <td style="${cell}">${lateTxt}</td><td style="${cell}">${annualTxt}</td>
            <td style="${cell}">${leaveTxt}</td><td style="${cell}">${otTxt}</td>
            <td style="${cell}">${r.actualDays}</td><td style="${cell}">${absTxt}</td>
        </tr>`;
    });
    html += `<tr style="background:#F8FAFC;font-weight:800;">
        <td style="${cellL}">合計（${tot.people} 人）</td>
        <td style="${cell}">${tot.lateMin}</td>
        <td style="${cell}" colspan="5"></td></tr>`;
    html += `</tbody></table></div>`;

    // 遲到明細（每筆打卡時刻 + 分鐘）
    const lateRows = rows.filter(r => r.lateMin > 0);
    if (lateRows.length) {
        html += `<div style="margin-top:18px;font-weight:800;font-size:14px;color:#0F172A;">遲到打卡明細</div>
            <div style="font-size:11px;color:#94A3B8;margin-bottom:8px;">每筆＝當日打卡時刻與距 08:00 的分鐘；<span style="color:#B45309;">橘色</span>＝中午後才打卡（多為漏打上班卡，分鐘會灌很大，請人工剔除）；補＝補打卡</div>`;
        lateRows.forEach(r => {
            const chips = r.lateList.map(p => {
                const susp = p.afternoon ? 'background:#FEF3C7;color:#B45309;' : 'background:#F1F5F9;color:#475569;';
                const dash = p.manual ? 'border:1px dashed #CBD5E1;' : 'border:1px solid transparent;';
                return `<span style="display:inline-block;font-size:11.5px;padding:3px 7px;border-radius:6px;${susp}${dash}font-variant-numeric:tabular-nums;margin:2px;"><span style="opacity:.6;">${p.date}</span> ${p.hm} <b>+${p.min}分</b>${p.manual ? '<sup style="font-size:8px;">補</sup>' : ''}</span>`;
            }).join('');
            html += `<div style="padding:8px 0;border-bottom:1px solid #F1F5F9;">
                <div style="font-size:12px;font-weight:700;color:#0F172A;">${esc(r.name)} <span style="color:#94A3B8;font-weight:400;">${esc(r.no)}</span> <span style="color:#DC2626;">· 合計 ${r.lateMin} 分</span></div>
                <div style="margin-top:4px;">${chips}</div></div>`;
        });
    }

    // 注意事項
    html += `<div style="margin-top:18px;background:#FFFBEB;border:1px solid #FDE68A;border-radius:12px;padding:14px;font-size:12px;color:#78350F;line-height:1.7;">
        <div style="font-weight:800;margin-bottom:4px;">核對前必看</div>
        1. <b>遲到＝每筆打卡時間 − 08:00 的分鐘總和</b>，一律從 08:00 起算、不扣寬限（全員上班基準 08:00）。<br>
        2. 標「＊/橘色」＝中午後才打卡（多為漏打上班卡），分鐘會灌成幾百分，<b>請人工剔除</b>再核對。<br>
        3. <b>特休以天、請假以時數</b>（整天＝8hr、半天＝4hr、時假用實際時數）。App 請假多為整天登記，沒有分鐘級細節。<br>
        4. <b>加班需員工在系統線上送單</b>核准後才有；目前查無核准加班時多顯示「-」，實際加班請對照現場紀錄。<br>
        5. 缺勤僅<b>月薪制</b>自動計（應出勤−出勤−請假）；時薪制顯示「—」，薪水以工時計。</div>`;

    contentEl.innerHTML = html;
}

// ===== 保險模組狀態 =====
let insBrackets = [];

// ===== 混合精算獎金系統 =====
export async function loadHybridBonusData() {
    const requestId = ++bonusLoadRequestId;
    const yearEl = document.getElementById('bonusYear');
    const listEl = document.getElementById('bonusList');
    const loadingEl = document.getElementById('bonusLoading');
    const summaryEl = document.getElementById('bonusSummary');
    const actionsEl = document.getElementById('bonusActions');
    const matrixRefEl = document.getElementById('matrixRef');
    if (!yearEl || !listEl) return;
    const year = parseInt(yearEl.value);

    if (loadingEl) loadingEl.style.display = 'block';
    if (summaryEl) summaryEl.style.display = 'none';
    if (actionsEl) actionsEl.style.display = 'none';
    if (matrixRefEl) matrixRefEl.style.display = 'none';
    listEl.innerHTML = '';

    try {
        const [empRes, salaryRes, attRes, leaveRes, schedRes] = await Promise.all([
            sb.from('employees').select('id, name, employee_number, department, hire_date, shift_mode, fixed_shift_start, fixed_shift_end').eq('company_id', window.currentCompanyId).eq('is_active', true).order('department').order('name'),
            callPayrollVerified('payroll_salaries_get', { company_id: window.currentCompanyId }, '薪資資料載入失敗'),
            fetchAllPages(() => sb.from('attendance').select('id, employee_id, date, check_in_time, is_late, employees!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', `${year}-01-01`).lte('date', `${year}-12-31`).order('date').order('id')),
            callVerifiedRpc('get_company_leave_requests', {
                p_line_user_id: window.currentAdminEmployee?.line_user_id || null,
                p_company_id: window.currentCompanyId,
                p_from: `${year}-01-01`, p_to: `${year}-12-31`,
                p_statuses: ['approved'], p_employee_id: null, p_limit: 1000
            }),
            fetchAllPages(() => sb.from('schedules').select('id, employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight), employees!schedules_employee_id_fkey!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', `${year}-01-01`).lte('date', `${year}-12-31`).order('date').order('id'))
        ]);
        if (requestId !== bonusLoadRequestId) return;
        if (empRes.error) throw empRes.error;
        if (leaveRes.error) throw leaveRes.error;
        if (attRes.error) throw attRes.error;
        if (schedRes.error) throw schedRes.error;
        if (salaryRes.error) showToast('⚠️ 薪資設定載入失敗，獎金計算可能不準確', 'error');

        const salaryMap = {};
        (salaryRes.data || []).forEach(s => { salaryMap[s.employee_id] = s.base_salary; });
        const bonusEmployeeMap = {};
        (empRes.data || []).forEach(e => { bonusEmployeeMap[e.id] = e; });
        const bonusLeavesByEmployee = {};
        (leaveRes.data || []).forEach(l => {
            (bonusLeavesByEmployee[l.employee_id] = bonusLeavesByEmployee[l.employee_id] || []).push(l);
        });
        const bonusScheduleMap = {};
        (schedRes.data || []).forEach(s => {
            if (!bonusScheduleMap[s.employee_id]) bonusScheduleMap[s.employee_id] = {};
            bonusScheduleMap[s.employee_id][s.date] = s;
        });
        const lateMap = {};
        (attRes.data || []).forEach(a => {
            if (!lateMap[a.employee_id]) lateMap[a.employee_id] = 0;
            if (attendanceCountsAsLate(a, bonusLeavesByEmployee[a.employee_id] || [], bonusScheduleMap, bonusEmployeeMap[a.employee_id])) lateMap[a.employee_id]++;
        });
        const leaveMap = {};
        (leaveRes.data || []).forEach(l => {
            if (!leaveMap[l.employee_id]) leaveMap[l.employee_id] = 0;
            leaveMap[l.employee_id] += calcLeaveOverlapDays(l, `${year}-01-01`, `${year}-12-31`);
        });

        const yearEnd = new Date(year, 11, 31);
        const today = new Date();
        const cutoffDate = yearEnd < today ? yearEnd : today;
        const noSalaryNames = [];
        bonusEmployees = (empRes.data || []).map(emp => {
            const baseSalary = salaryMap[emp.id] || 0;
            if (!salaryMap[emp.id]) noSalaryNames.push(emp.name);
            const lateCount = lateMap[emp.id] || 0;
            const leaveDays = leaveMap[emp.id] || 0;
            let tenureRatio = 1.0;
            if (emp.hire_date) {
                const hireDate = new Date(emp.hire_date);
                const days = Math.max(0, (cutoffDate - hireDate) / 86400000);
                tenureRatio = Math.min(days / 365, 1.0);
            }
            let attendanceGrade = 'B';
            if (lateCount === 0 && leaveDays === 0) attendanceGrade = 'A';
            else if (lateCount >= 3 || leaveDays >= 3) attendanceGrade = 'C';

            return { id: emp.id, name: emp.name, employeeNumber: emp.employee_number, department: emp.department, hireDate: emp.hire_date, baseSalary, lateCount, leaveDays, tenureRatio, attendanceGrade, perfRating: bonusPerformance[emp.id] || 'A' };
        });
        if (noSalaryNames.length > 0) {
            showToast(`⚠️ ${noSalaryNames.join('、')}尚未設定底薪，獎金以 $0 計算`, 'error');
        }

        populateBonusEmpDropdown();
        renderSelectedBonusCard();
        updateBonusSummary();
        renderMatrixRefTable();
        if (loadingEl) loadingEl.style.display = 'none';
        if (summaryEl) summaryEl.style.display = 'block';
        if (actionsEl) actionsEl.style.display = 'block';
        if (matrixRefEl) matrixRefEl.style.display = 'block';
        document.getElementById('bonusEmpSelect').style.display = 'block';
    } catch (err) {
        if (requestId !== bonusLoadRequestId) return;
        console.error('Bonus load failed:', err);
        if (loadingEl) loadingEl.style.display = 'none';
        listEl.innerHTML = '<p style="text-align:center;color:#ef4444;">載入失敗: ' + escapeHTML(friendlyError(err)) + '</p>';
    }
}

function calculateBonus(emp) {
    const perfRating = bonusPerformance[emp.id] || emp.perfRating || 'A';
    const manualAdj = bonusAdjustments[emp.id] || 0;
    const multiplier = BONUS_MATRIX[perfRating]?.[emp.attendanceGrade] ?? 1.0;
    const baseAmount = Math.round(emp.baseSalary * emp.tenureRatio * multiplier);
    const fullAtt = emp.attendanceGrade === 'A' ? FULL_ATTENDANCE_BONUS : 0;
    const latePen = emp.lateCount * LATE_PENALTY_PER;
    const finalAmount = Math.max(0, baseAmount + fullAtt - latePen + manualAdj);
    return { perfRating, multiplier, baseAmount, fullAtt, latePen, manualAdj, finalAmount };
}

function populateBonusEmpDropdown() {
    const sel = document.getElementById('bonusEmpDropdown');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = '<option value="_all">📋 全部員工總覽</option>';
    bonusEmployees.forEach(emp => {
        const c = calculateBonus(emp);
        sel.innerHTML += `<option value="${emp.id}">${escapeHTML(emp.name)}（${escapeHTML(emp.department || '-')}）— $${c.finalAmount.toLocaleString()}</option>`;
    });
    if (prev && sel.querySelector(`option[value="${prev}"]`)) sel.value = prev;
}

export function renderSelectedBonusCard() {
    const listEl = document.getElementById('bonusList');
    const sel = document.getElementById('bonusEmpDropdown');
    if (!listEl || !sel) return;
    if (bonusEmployees.length === 0) { listEl.innerHTML = '<p style="text-align:center;color:#999;">無員工資料</p>'; return; }

    const selectedId = sel.value;
    if (selectedId === '_all') { renderAllBonusSummaryTable(); return; }

    const emp = bonusEmployees.find(e => e.id === selectedId);
    if (!emp) { listEl.innerHTML = ''; return; }
    const c = calculateBonus(emp);

    listEl.innerHTML = `
    <div class="bonus-card grade-${emp.attendanceGrade}">
        <div class="bonus-card-header">
            <div><span class="bonus-card-name">${escapeHTML(emp.name)}</span><span class="bonus-card-dept">${escapeHTML(emp.department || '-')} (${escapeHTML(emp.employeeNumber)})</span></div>
            <span class="bonus-grade-badge bonus-grade-${emp.attendanceGrade}">出勤 ${emp.attendanceGrade} (${GRADE_LABELS[emp.attendanceGrade]})</span>
        </div>
        <div class="bonus-data-grid">
            <div><span class="label">遲到</span></div><div><span class="value">${emp.lateCount} 次</span></div>
            <div><span class="label">請假</span></div><div><span class="value">${emp.leaveDays} 天</span></div>
            <div><span class="label">底薪</span></div><div><span class="value">$${(emp.baseSalary || 0).toLocaleString()}</span></div>
            <div><span class="label">年資比例</span></div><div><span class="value">${(emp.tenureRatio * 100).toFixed(0)}%</span></div>
        </div>
        <div class="bonus-controls" style="margin-bottom:10px;">
            <label style="font-size:12px;font-weight:700;color:#4b5563;white-space:nowrap;">績效評等</label>
            <select onchange="updatePerformance('${emp.id}', this.value)">
                ${['S','A','B'].map(r => '<option value="' + r + '"' + (c.perfRating === r ? ' selected' : '') + '>' + r + ' (' + PERF_LABELS[r] + ')</option>').join('')}
            </select>
            <span style="font-size:13px;font-weight:800;color:#4F46E5;white-space:nowrap;">x${c.multiplier}</span>
        </div>
        <div class="bonus-breakdown">
            <div class="row" style="font-size:11px;color:#94A3B8;padding-bottom:6px;">
                <span><a href="salary.html" style="color:#4F46E5;text-decoration:underline;">底薪$${(emp.baseSalary||0).toLocaleString()}</a> x <a onclick="showPage('employeePage')" style="color:#4F46E5;text-decoration:underline;cursor:pointer;">年資${(emp.tenureRatio*100).toFixed(0)}%</a> x 倍率${c.multiplier}</span>
                <span>$${c.baseAmount.toLocaleString()}</span>
            </div>
            ${c.fullAtt > 0 ? '<div class="row"><span class="plus">+ 全勤獎金</span><span class="plus">+$' + c.fullAtt.toLocaleString() + '</span></div>' : ''}
            ${c.latePen > 0 ? '<div class="row"><span class="minus">- 遲到扣款 (' + emp.lateCount + 'x$' + LATE_PENALTY_PER + ')</span><span class="minus">-$' + c.latePen.toLocaleString() + '</span></div>' : ''}
            ${c.manualAdj !== 0 ? '<div class="row"><span>' + (c.manualAdj > 0 ? '+' : '') + ' 手動調整</span><span>' + (c.manualAdj > 0 ? '+' : '') + '$' + c.manualAdj.toLocaleString() + '</span></div>' : ''}
            <div class="row total"><span>最終金額</span><span>$${c.finalAmount.toLocaleString()}</span></div>
        </div>
        <div class="bonus-controls">
            <label style="font-size:12px;font-weight:700;color:#4b5563;white-space:nowrap;">手動調整</label>
            <input type="text" inputmode="numeric" placeholder="±金額" value="${c.manualAdj ? c.manualAdj.toLocaleString() : ''}" onchange="updateAdjustment('${emp.id}', this.value)">
        </div>
    </div>`;
}

function renderAllBonusSummaryTable() {
    const listEl = document.getElementById('bonusList');
    if (!listEl) return;
    let html = '<div style="overflow-x:auto;"><table class="matrix-table"><thead><tr><th style="text-align:left;">姓名</th><th>出勤</th><th>績效</th><th>倍率</th><th style="text-align:right;">獎金</th></tr></thead><tbody>';
    bonusEmployees.forEach(emp => {
        const c = calculateBonus(emp);
        html += `<tr style="cursor:pointer;" onclick="document.getElementById('bonusEmpDropdown').value='${emp.id}';renderSelectedBonusCard();">
            <td style="text-align:left;font-weight:700;">${escapeHTML(emp.name)}</td>
            <td><span class="bonus-grade-badge bonus-grade-${emp.attendanceGrade}" style="font-size:10px;padding:2px 6px;">${emp.attendanceGrade}</span></td>
            <td>${c.perfRating}</td>
            <td>x${c.multiplier}</td>
            <td style="text-align:right;font-weight:700;">$${c.finalAmount.toLocaleString()}</td>
        </tr>`;
    });
    html += '</tbody></table></div>';
    listEl.innerHTML = html;
}

export function updatePerformance(empId, rating) {
    bonusPerformance[empId] = rating;
    populateBonusEmpDropdown();
    renderSelectedBonusCard();
    updateBonusSummary();
}

export function updateAdjustment(empId, value) {
    const val = parseMoney(value);
    if (val < -500000) {
        showToast('調整金額不可低於 -$500,000', 'error');
        return;
    }
    if (val > 5000000) {
        showToast('調整金額不可超過 $5,000,000', 'error');
        return;
    }
    bonusAdjustments[empId] = val;
    populateBonusEmpDropdown();
    renderSelectedBonusCard();
    updateBonusSummary();
}

function updateBonusSummary() {
    let total = 0, count = 0;
    bonusEmployees.forEach(emp => { const c = calculateBonus(emp); if (c.finalAmount > 0) { count++; total += c.finalAmount; } });
    document.getElementById('eligibleCount').textContent = count;
    document.getElementById('totalBudget').textContent = `$${total.toLocaleString()}`;
    document.getElementById('avgBonus').textContent = count > 0 ? `$${Math.round(total / count).toLocaleString()}` : '$0';
}

export function toggleMatrixRef() {
    const body = document.getElementById('matrixRefBody');
    const arrow = document.getElementById('matrixRefArrow');
    if (body.style.display === 'none') { body.style.display = 'block'; arrow.textContent = '▲'; }
    else { body.style.display = 'none'; arrow.textContent = '▼'; }
}

function renderMatrixRefTable() {
    const el = document.getElementById('matrixRefBody');
    if (!el) return;
    let html = '<table class="matrix-table"><thead><tr><th>績效＼出勤</th>';
    ['A','B','C'].forEach(g => { html += `<th>${g} (${GRADE_LABELS[g]})</th>`; });
    html += '</tr></thead><tbody>';
    ['S','A','B'].forEach(p => {
        html += `<tr><th>${p} (${PERF_LABELS[p]})</th>`;
        ['A','B','C'].forEach(g => { html += `<td>${BONUS_MATRIX[p][g]}x</td>`; });
        html += '</tr>';
    });
    html += '</tbody></table><div style="font-size:11px;color:#94A3B8;">公式: 底薪 x 年資比 x 矩陣倍率 + 全勤$3,000(A級) - 遲到$200/次 + 手動調整</div>';
    el.innerHTML = html;
}

export async function saveAllBonuses() {
    const yearEl = document.getElementById('bonusYear');
    if (!yearEl) return;
    const year = parseInt(yearEl.value);
    const btn = document.getElementById('saveAllBonusBtn');
    if (!confirm(`確定要儲存 ${year} 年全部員工的獎金資料？`)) return;
    setBtnLoading(btn, true);
    try {
        const records = bonusEmployees.map(emp => {
            const c = calculateBonus(emp);
            return {
                employee_id: emp.id, year,
                calculated_bonus: c.baseAmount,
                adjusted_bonus: c.finalAmount,
                final_bonus: c.finalAmount,
                manager_adjustment: c.manualAdj,
                months_worked: Math.round(emp.tenureRatio * 12 * 10) / 10,
                is_approved: true,
                status: 'approved',
                ai_recommendation: JSON.stringify({ attendance_grade: emp.attendanceGrade, performance_rating: c.perfRating, matrix_multiplier: c.multiplier, full_attendance_bonus: c.fullAtt, late_penalty: c.latePen, base_salary: emp.baseSalary, tenure_ratio: emp.tenureRatio }),
                updated_at: new Date().toISOString()
            };
        });
        const { error } = await sb.from('annual_bonus').upsert(records, { onConflict: 'employee_id,year' });
        if (error) throw error;
        writeAuditLog('save_bonus', 'annual_bonus', null, `${year}年獎金`, { count: records.length, total: records.reduce((s, r) => s + r.final_bonus, 0) });
        showToast(`✅ 已儲存 ${records.length} 筆獎金資料`);
    } catch (err) {
        console.error('Save bonus failed:', err);
        showToast('❌ 儲存失敗: ' + friendlyError(err));
    } finally {
        setBtnLoading(btn, false, '💾 儲存全部獎金');
    }
}

export function exportBonusCSV() {
    const yearEl = document.getElementById('bonusYear');
    if (!yearEl) return;
    const year = parseInt(yearEl.value);
    const rows = [['工號','姓名','部門','底薪','年資比','出勤等級','績效評等','矩陣倍數','基本獎金','全勤獎金','遲到扣款','手動調整','最終獎金']];
    bonusEmployees.forEach(emp => {
        const c = calculateBonus(emp);
        rows.push([emp.employeeNumber, emp.name, emp.department || '-', emp.baseSalary, (emp.tenureRatio * 100).toFixed(0) + '%', emp.attendanceGrade + '(' + GRADE_LABELS[emp.attendanceGrade] + ')', c.perfRating + '(' + PERF_LABELS[c.perfRating] + ')', c.multiplier, c.baseAmount, c.fullAtt, c.latePen, c.manualAdj, c.finalAmount]);
    });
    const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = `獎金試算_${year}.csv`;
    a.click();
    showToast(`✅ 獎金試算_${year}.csv（${rows.length - 1} 筆）`);
}

// ===== 薪資計算參數設定 =====
export async function loadPayrollConfig() {
    const el = (id) => document.getElementById(id);
    const v = (key, def) => getCachedSetting(key) ?? def;
    if (el('cfgLateDeduction')) el('cfgLateDeduction').value = v('late_deduction_per_time', 100);
    if (el('cfgOtRate1')) el('cfgOtRate1').value = v('overtime_rate', 1.34);
    if (el('cfgOtRate2')) el('cfgOtRate2').value = v('overtime_rate_2', 1.67);
    if (el('cfgWorkDays')) el('cfgWorkDays').value = v('work_days_per_month', 22);
}

export async function savePayrollConfig() {
    try {
        await saveSettings([
            { key: 'late_deduction_per_time', value: parseInt(document.getElementById('cfgLateDeduction')?.value) || 100, description: '遲到每次扣款金額' },
            { key: 'overtime_rate', value: parseFloat(document.getElementById('cfgOtRate1')?.value) || 1.34, description: '加班費倍率（前2h）' },
            { key: 'overtime_rate_2', value: parseFloat(document.getElementById('cfgOtRate2')?.value) || 1.67, description: '加班費倍率（2h後）' },
            { key: 'work_days_per_month', value: parseInt(document.getElementById('cfgWorkDays')?.value) || 22, description: '每月工作天數' },
        ]);
        showToast('✅ 薪資計算參數已儲存');
    } catch(e) { showToast('❌ 儲存失敗'); console.error(e); }
}

// ===== 薪資發放 =====
export function initPayrollPage() {
    const yEl = document.getElementById('payrollYear');
    const mEl = document.getElementById('payrollMonth');
    if (yEl.options.length > 0) return;
    const now = new Date();
    const cy = now.getFullYear();
    for (let y = cy; y >= cy - 2; y--) yEl.innerHTML += `<option value="${y}">${y} 年</option>`;
    for (let m = 1; m <= 12; m++) mEl.innerHTML += `<option value="${m}">${m} 月</option>`;
    const prev = new Date(cy, now.getMonth() - 1, 1);
    yEl.value = prev.getFullYear();
    mEl.value = prev.getMonth() + 1;
    loadSalarySettingList();
    loadPayrollConfig();
}

export function toggleSalarySettingPanel() {
    const panel = document.getElementById('salarySettingPanel');
    const arrow = document.getElementById('salaryPanelArrow');
    if (panel.style.display === 'none') {
        panel.style.display = 'block'; arrow.textContent = '▲';
    } else {
        panel.style.display = 'none'; arrow.textContent = '▼';
    }
}

// 批次頁載入時的原始值快照：empId -> { type, base, meal, pos, fab, pension, hadSetting }
// 用途有二：
//   1. 儲存時只寫「真的有改」的那幾筆，不再每次都幫 22 個人各長一筆版本歷史
//   2. 把津貼原值帶回 RPC。這頁只有制度與金額兩個欄位，先前送出時其他津貼
//      一律變 0，等於無聲清掉伙食／職務／全勤／勞退自提
let salarySettingSnapshot = {};

export async function loadSalarySettingList() {
    const listEl = document.getElementById('salarySettingList');
    salarySettingSnapshot = {};
    try {
        const [empRes, ssRes] = await Promise.all([
            sb.from('employees').select('id, name, employee_number, department').eq('company_id', window.currentCompanyId).eq('is_active', true).order('department'),
            callPayrollVerified('payroll_salaries_get', { company_id: window.currentCompanyId }, '薪資資料載入失敗')
        ]);
        const ssMap = {};
        (ssRes.data || []).forEach(s => { ssMap[s.employee_id] = s; });
        const emps = empRes.data || [];
        if (emps.length === 0) { listEl.innerHTML = '<p style="text-align:center;color:#94A3B8;">無員工</p>'; return; }

        const calcHourlyDisplay = (type, base) => {
            if (type === 'hourly') return `NT$${base}/h`;
            if (type === 'daily') return `NT$${Math.round(base / 8)}/h`;
            if (type === 'monthly') return `NT$${Math.round(base / 30 / 8)}/h`;
            return '-';
        };

        let html = '<div style="display:grid;grid-template-columns:minmax(0,1fr) auto 84px auto;gap:10px 8px;align-items:center;font-size:12px;">';
        html += '<div style="font-weight:700;color:#64748B;">員工</div><div style="font-weight:700;color:#64748B;">制度</div><div style="font-weight:700;color:#64748B;text-align:right;">金額</div><div style="font-weight:700;color:#64748B;">時薪換算</div>';
        emps.forEach(emp => {
            const ss = ssMap[emp.id];
            const curType = ss?.salary_type || 'hourly';
            const curBase = ss?.base_salary || (curType === 'hourly' ? 196 : '');
            salarySettingSnapshot[emp.id] = {
                name: emp.name,
                hadSetting: !!ss,
                // 沒有設定的人，畫面上顯示的是「時薪 196」這個預設值而非真實設定，
                // 所以快照要記 null，儲存時才分得出「沒改」與「本來就沒有」
                type: ss ? ss.salary_type : null,
                base: ss ? Number(ss.base_salary) : null,
                meal: Number(ss?.meal_allowance || 0),
                pos: Number(ss?.position_allowance || 0),
                fab: Number(ss?.full_attendance_bonus || 0),
                pension: Number(ss?.pension_self_rate || 0)
            };
            html += `<div style="min-width:0;">
                <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHTML(emp.name)}</div>
                <div style="color:#94A3B8;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHTML(emp.department || '-')}</div>
            </div>`;
            html += `<select data-emp-id="${emp.id}" data-field="type" onchange="onBatchSalaryTypeChange(this)" style="padding:6px;border:1px solid #E2E8F0;border-radius:6px;font-size:12px;font-weight:600;">
                <option value="hourly"${curType === 'hourly' ? ' selected' : ''}>時薪</option>
                <option value="monthly"${curType === 'monthly' ? ' selected' : ''}>月薪</option>
                <option value="daily"${curType === 'daily' ? ' selected' : ''}>日薪</option>
            </select>`;
            html += `<input type="number" data-emp-id="${emp.id}" data-field="base" value="${curBase}" style="width:100%;box-sizing:border-box;padding:6px;border:1px solid #E2E8F0;border-radius:6px;font-size:12px;font-weight:700;text-align:right;" oninput="onBatchSalaryBaseChange(this)">`;
            html += `<span data-emp-id="${emp.id}" data-field="hourly-display" style="font-size:11px;color:#475569;white-space:nowrap;">${curBase ? calcHourlyDisplay(curType, curBase) : '-'}</span>`;
        });
        html += '</div>';
        html += `<button onclick="saveAllSalarySettings()" style="margin-top:12px;width:100%;padding:10px;border:none;border-radius:10px;background:linear-gradient(135deg,#059669,#10B981);color:#fff;font-weight:700;font-size:13px;cursor:pointer;">💾 全部儲存</button>`;
        listEl.innerHTML = html;
    } catch(e) { listEl.innerHTML = '<p style="color:#EF4444;text-align:center;">載入失敗</p>'; console.error(e); }
}

// 標記「這一列被人動過」。沒有設定的員工，畫面上的時薪 196 是預設佔位值不是
// 真實設定，沒被動過就不該因為按了儲存而變成正式資料
function markSalaryRowTouched(empId) {
    document.querySelectorAll(`[data-emp-id="${empId}"]`).forEach(el => { el.dataset.touched = '1'; });
}

export function onBatchSalaryTypeChange(sel) {
    const empId = sel.dataset.empId;
    markSalaryRowTouched(empId);
    const baseInput = document.querySelector(`input[data-emp-id="${empId}"][data-field="base"]`);
    if (sel.value === 'hourly') { baseInput.value = 196; }
    else { baseInput.value = ''; }
    onBatchSalaryBaseChange(baseInput);
}

export function onBatchSalaryBaseChange(input) {
    const empId = input.dataset.empId;
    markSalaryRowTouched(empId);
    const typeSel = document.querySelector(`select[data-emp-id="${empId}"][data-field="type"]`);
    const display = document.querySelector(`span[data-emp-id="${empId}"][data-field="hourly-display"]`);
    const base = parseFloat(input.value) || 0;
    const type = typeSel.value;
    if (!base) { display.textContent = '-'; return; }
    if (type === 'hourly') display.textContent = `NT$${base}/h`;
    else if (type === 'daily') display.textContent = `NT$${Math.round(base / 8)}/h`;
    else display.textContent = `NT$${Math.round(base / 30 / 8)}/h`;
}

const SALARY_TYPE_LABEL = { hourly: '時薪', monthly: '月薪', daily: '日薪' };
const fmtSalary = (type, base) => `${SALARY_TYPE_LABEL[type] || type} ${Number(base).toLocaleString('en-US')}`;

// 比對畫面上的值與載入時的快照，只挑出真的有變動的那幾筆
function collectSalarySettingChanges() {
    const changes = [];
    const invalid = [];
    document.querySelectorAll('select[data-field="type"]').forEach(sel => {
        const empId = sel.dataset.empId;
        const snap = salarySettingSnapshot[empId];
        if (!snap) return;
        const baseInput = document.querySelector(`input[data-emp-id="${empId}"][data-field="base"]`);
        const salaryType = sel.value;
        const baseSalary = parseFloat(baseInput?.value) || 0;

        // 本來就沒有設定、金額也留空 → 使用者沒打算設定他，不算失敗也不寫入
        if (!baseSalary) {
            if (snap.hadSetting) invalid.push(snap.name);
            return;
        }
        if (snap.hadSetting && snap.type === salaryType && snap.base === baseSalary) return;   // 沒改
        // 本來沒有設定、這一列又沒被動過 → 畫面上的時薪 196 只是預設佔位值，
        // 不可因為按了儲存就替他建立一筆正式薪資設定
        const touched = sel.dataset.touched === '1' || baseInput?.dataset.touched === '1';
        if (!snap.hadSetting && !touched) return;

        changes.push({
            empId, name: snap.name, salaryType, baseSalary,
            before: snap.hadSetting ? fmtSalary(snap.type, snap.base) : '（無設定）',
            after: fmtSalary(salaryType, baseSalary),
            // 津貼原值帶回去，否則 RPC 會把這四欄寫成 0
            meal: snap.meal, pos: snap.pos, fab: snap.fab, pension: snap.pension
        });
    });
    return { changes, invalid };
}

export async function saveAllSalarySettings() {
    const typeEls = document.querySelectorAll('select[data-field="type"]');
    if (typeEls.length === 0) return;

    const { changes, invalid } = collectSalarySettingChanges();

    if (invalid.length > 0) {
        showToast(`❌ 這些人的金額是空的，請填寫或改回原值：${invalid.slice(0, 3).join('、')}${invalid.length > 3 ? ` 等 ${invalid.length} 人` : ''}`);
        return;
    }
    if (changes.length === 0) { showToast('沒有任何變更'); return; }

    // 存檔前把「誰、從什麼變成什麼」攤出來。這頁以前是一按就把全部人重寫一次，
    // 使用者無從得知自己動到了誰
    const MAX_LIST = 10;
    const lines = changes.slice(0, MAX_LIST).map(c => `• ${c.name}　${c.before} → ${c.after}`);
    if (changes.length > MAX_LIST) lines.push(`…另 ${changes.length - MAX_LIST} 人`);
    const msg = `確定儲存薪資設定？\n\n共 ${changes.length} 人變更：\n${lines.join('\n')}\n\n`
        + `未變更的 ${typeEls.length - changes.length} 人不會寫入。\n`
        + `伙食／職務／全勤／勞退自提維持原值不變。`;
    if (!confirm(msg)) return;

    const btn = document.querySelector('#salarySettingList button');
    const origText = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ 儲存中...';
    let ok = 0, fail = 0;
    try {
        for (const c of changes) {
            // 改走 RPC（migration 111）：舊版失效＋新版寫入＋同步 employees 的
            // salary_type/hourly_rate 都在同一個交易裡完成。原本是三個獨立語句，
            // 中間失敗會讓該員工變成「沒有任何生效中的薪資設定」。
            const { data: res, error } = await callPayrollVerified('salary_setting_upsert', {
                company_id: window.currentCompanyId,
                employee_id: c.empId,
                salary_type: c.salaryType,
                base_salary: c.baseSalary,
                meal_allowance: c.meal,
                position_allowance: c.pos,
                full_attendance_bonus: c.fab,
                pension_self_rate: c.pension,
                sync_employee_rate: true
            });
            if (error || !res || !res.success) { fail++; console.error(error || res); continue; }
            ok++;
        }
        showToast(fail ? `✅ ${ok} 筆儲存，❌ ${fail} 筆失敗` : `✅ ${ok} 筆薪資設定已儲存`);
        if (ok > 0) loadSalarySettingList();   // 重載以更新快照，避免再按一次又被視為變更
    } catch(e) { showToast('❌ 儲存失敗：' + e.message); console.error(e); }
    finally { btn.disabled = false; btn.textContent = origText; }
}

export async function loadPayrollData() {
    const year = parseInt(document.getElementById('payrollYear').value);
    const month = parseInt(document.getElementById('payrollMonth').value);
    const startDate = `${year}-${String(month).padStart(2,'0')}-01`;
    const endDay = new Date(year, month, 0).getDate();
    const endDate = `${year}-${String(month).padStart(2,'0')}-${String(endDay).padStart(2,'0')}`;

    const loadEl = document.getElementById('payrollLoading');
    const sumEl = document.getElementById('payrollSummary');
    const selEl = document.getElementById('payrollEmpSelector');
    const actEl = document.getElementById('payrollActions');
    const contentEl = document.getElementById('payrollContent');
    const warnEl = document.getElementById('payrollPublishedWarn');
    loadEl.style.display = 'block';
    sumEl.style.display = 'none';
    selEl.style.display = 'none';
    actEl.style.display = 'none';
    contentEl.innerHTML = '';
    warnEl.style.display = 'none';
    payrollAdjustments = {};

    const btn = document.getElementById('calcPayrollBtn');
    const origText = btn.textContent;
    btn.disabled = true; btn.textContent = '⏳ 計算中...';

    try {
        const [empRes, salaryRes, attRes, leaveRes, otRes, existRes, bracketRes, schedRes, payrollHolidaySet] = await Promise.all([
            sb.from('employees').select('id, name, employee_number, department, is_active, status, resigned_date, shift_mode, fixed_shift_start, fixed_shift_end').eq('company_id', window.currentCompanyId).eq('no_checkin', false).in('status', ['approved', 'resigned']),
            callPayrollVerified('payroll_salaries_get', { company_id: window.currentCompanyId }, '薪資資料載入失敗'),
            sb.from('attendance').select('employee_id, date, is_late, total_work_hours, overtime_hours, check_in_time, check_out_time, employees!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', startDate).lte('date', endDate),
            callVerifiedRpc('get_company_leave_requests', {
                p_line_user_id: window.currentAdminEmployee?.line_user_id || null,
                p_company_id: window.currentCompanyId,
                p_from: startDate, p_to: endDate,
                p_statuses: ['approved'], p_employee_id: null, p_limit: 1000
            }),
            // 同上：改走 RPC（migration 109）
            callVerifiedRpc('get_company_overtime_requests', {
                p_company_id: window.currentCompanyId,
                p_line_user_id: window.currentAdminEmployee?.line_user_id || null,
                p_from: startDate, p_to: endDate, p_status: 'approved', p_limit: 1000
            }).then(r => r).catch(() => ({ data: [] })),
            callPayrollVerified('payroll_company_get', { company_id: window.currentCompanyId, year, month }, '薪資資料載入失敗'),
            sb.from('insurance_brackets').select('*').eq('is_active', true).order('salary_min').then(r => r).catch(() => ({ data: [] })),
            sb.from('schedules').select('employee_id, date, is_off_day, shift_types(start_time,end_time,is_overnight), employees!schedules_employee_id_fkey!inner(company_id)').eq('employees.company_id', window.currentCompanyId).gte('date', startDate).lte('date', endDate).then(r => r).catch(() => ({ data: [] })),
            loadCompanyHolidaySet(startDate, endDate)   // 118
        ]);

        if (empRes.error) throw empRes.error;
        if (leaveRes.error) throw leaveRes.error;
        const payrollQueryErrors = [];
        if (salaryRes.error) payrollQueryErrors.push('薪資設定');
        if (attRes.error) payrollQueryErrors.push('出勤紀錄');
        if (existRes.error) payrollQueryErrors.push('已發薪資');
        if (payrollQueryErrors.length > 0) {
            showToast(`⚠️ ${payrollQueryErrors.join('、')}載入失敗，薪資計算可能不準確`, 'error');
        }

        payrollBrackets = bracketRes.data || [];

        // 讀取薪資計算設定（遲到扣款、加班倍率）
        const payrollSettings = {
            late_deduction_per_time: parseInt(getCachedSetting('late_deduction_per_time')) || 100,
            overtime_rate: parseFloat(getCachedSetting('overtime_rate')) || 1.34,
            overtime_rate_2: parseFloat(getCachedSetting('overtime_rate_2')) || 1.67,
            work_days_per_month: parseInt(getCachedSetting('work_days_per_month')) || 22
        };

        const salaryMap = {};
        (salaryRes.data || []).forEach(s => { salaryMap[s.employee_id] = s; });

        const attMap = {};
        (attRes.data || []).forEach(a => {
            if (!attMap[a.employee_id]) attMap[a.employee_id] = [];
            attMap[a.employee_id].push(a);
        });

        payrollLeavesByEmployee = {};
        (leaveRes.data || []).forEach(l => {
            (payrollLeavesByEmployee[l.employee_id] = payrollLeavesByEmployee[l.employee_id] || []).push(l);
        });

        const leaveMap = {};
        (leaveRes.data || []).forEach(l => {
            if (!leaveMap[l.employee_id]) leaveMap[l.employee_id] = { total: 0, personal: 0 };
            const overlapDays = calcLeaveOverlapDays(l, startDate, endDate);
            leaveMap[l.employee_id].total += overlapDays;
            if (l.leave_type === 'personal') leaveMap[l.employee_id].personal += overlapDays;
        });

        // 同上：不分 source_type，主管確認過的加班（late_close_auto + approved）一併計入
        const otMap = {};
        (otRes.data || []).forEach(o => {
            const approvedOtHours = o.final_hours ?? o.approved_hours ?? o.actual_hours ?? o.planned_hours ?? o.hours ?? 0;
            otMap[o.employee_id] = (otMap[o.employee_id] || 0) + approvedOtHours;
        });

        const existMap = {};
        (existRes.data || []).forEach(p => {
            existMap[p.employee_id] = p;
            if (p.manual_adjustment) {
                payrollAdjustments[p.employee_id] = { amount: p.manual_adjustment || 0, note: p.adjustment_note || '' };
            }
        });

        // schedMap: 按員工+日期分組，供 expected_days 計算（對齊 get_company_monthly_attendance RPC）
        const schedMap = {};
        (schedRes.data || []).forEach(s => {
            if (!schedMap[s.employee_id]) schedMap[s.employee_id] = {};
            schedMap[s.employee_id][s.date] = s;
        });
        payrollScheduleMap = schedMap;

        payrollIsPublished = (existRes.data || []).some(p => p.is_published);
        if (payrollIsPublished) warnEl.style.display = 'block';

        const noSalaryPayroll = [];
        const skipAutoAbsence = isBenmiPayrollCompany();
        payrollEmployees = (empRes.data || []).map(emp => {
            const ss = salaryMap[emp.id];
            if (!ss) { noSalaryPayroll.push(emp.name); return null; }
            // 已離職且離職日在該月份之前 → 跳過
            if (emp.status === 'resigned' && emp.resigned_date) {
                const resignMonth = new Date(emp.resigned_date + 'T00:00:00+08:00');
                if (resignMonth.getFullYear() < year || (resignMonth.getFullYear() === year && resignMonth.getMonth() + 1 < month)) return null;
            }
            const atts = attMap[emp.id] || [];
            const leaves = leaveMap[emp.id] || { total: 0, personal: 0 };
            const otHours = otMap[emp.id] || 0;
            // 月中離職：expected_days 只算到離職日
            let effectiveEndDate = endDate;
            if (emp.status === 'resigned' && emp.resigned_date && emp.resigned_date < endDate) {
                effectiveEndDate = emp.resigned_date;
            }
            const expectedDays = skipAutoAbsence ? null : computeEmployeeExpectedDays(emp.id, startDate, effectiveEndDate, schedMap, payrollHolidaySet);
            return calcEmployeePayroll(emp, ss, atts, leaves, otHours, year, month, payrollSettings, expectedDays, { skipAutoAbsence });
        }).filter(Boolean);
        if (noSalaryPayroll.length > 0) {
            showToast(`⚠️ ${noSalaryPayroll.join('、')}尚未設定底薪，已從薪資計算中排除`, 'error');
        }

        populatePayrollDropdown();
        renderPayrollSummary();
        renderPayrollView();

        loadEl.style.display = 'none';
        sumEl.style.display = 'block';
        selEl.style.display = 'block';
        actEl.style.display = 'flex';
    } catch(e) {
        loadEl.style.display = 'none';
        contentEl.innerHTML = `<p style="text-align:center;color:#DC2626;padding:20px;">❌ 計算失敗：${e.message}</p>`;
    } finally {
        btn.disabled = false; btn.textContent = origText;
    }
}

function prLookupBracket(salary) {
    if (payrollBrackets.length === 0) return null;
    const b = payrollBrackets.find(r => salary >= r.salary_min && salary <= r.salary_max);
    return b || payrollBrackets[payrollBrackets.length - 1];
}

function isBenmiPayrollCompany() {
    return window.currentCompanyId === BENMI_COMPANY_ID;
}

// 複製 get_company_monthly_attendance RPC 的 expected_days 邏輯 (migrations/059:156-172)
// 差異: 不截到今天 → 月中 preview 可看到整月 expected_days
// 對齊邏輯: 有排班且非休假日 → 應到; 無排班且非週末 → 應到
// 118：holidaySet（Set<'yyyy-mm-dd'>）＝公司假日；無排班的假日不列應出勤，有排班則排班優先（對齊 migration 118）
function computeEmployeeExpectedDays(empId, startStr, endStr, schedMap, holidaySet) {
    const start = new Date(startStr + 'T00:00:00+08:00');
    const end = new Date(endStr + 'T00:00:00+08:00');
    const empSched = schedMap[empId] || {};
    const holidays = holidaySet instanceof Set ? holidaySet : new Set();
    let count = 0;
    const d = new Date(start);
    while (d <= end) {
        const ds = d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
        const sch = empSched[ds];
        if (sch) {
            if (!sch.is_off_day) count++;
        } else {
            // 星期由台北日期字串本身推算，不受瀏覽器時區影響
            const dow = new Date(ds + 'T00:00:00Z').getUTCDay();
            if (dow !== 0 && dow !== 6 && !holidays.has(ds)) count++;
        }
        d.setDate(d.getDate() + 1);
    }
    return count;
}

// 118：讀公司假日 → Set；RPC 失敗回空 Set（應出勤退回舊行為，不擋頁面）
async function loadCompanyHolidaySet(startDate, endDate) {
    try {
        const { data, error } = await callVerifiedRpc('get_company_holidays', {
            p_company_id: window.currentCompanyId,
            p_line_user_id: window.currentAdminEmployee?.line_user_id || liffProfile?.userId || null,
            p_from: startDate,
            p_to: endDate
        });
        if (error) { console.warn('假日載入失敗：', error.message); return new Set(); }
        return new Set((data || []).map(h => h.holiday_date).filter(Boolean));
    } catch (e) {
        return new Set();
    }
}

function toTaipeiDate(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}

function buildTaipeiDateTime(dateStr, timeStr, addDay = false) {
    if (!dateStr || !timeStr) return null;
    const t = String(timeStr).slice(0, 5);
    const d = new Date(`${dateStr}T${t}:00+08:00`);
    if (Number.isNaN(d.getTime())) return null;
    if (addDay) d.setDate(d.getDate() + 1);
    return d;
}

// 午休重疊毫秒數：公司有設定 lunch_break_start/end 才扣（096 規則，與 DB trigger 一致）。
// 檢查當日與翌日（跨日班）兩個午休視窗，只扣與工作區間重疊的部分。
function calcLunchOverlapMs(effectiveStart, effectiveEnd, workDate) {
    const lunchStart = getCachedSetting('lunch_break_start');
    const lunchEnd = getCachedSetting('lunch_break_end');
    if (!lunchStart || !lunchEnd) return 0;

    let overlapMs = 0;
    for (const addDay of [false, true]) {
        const winStart = buildTaipeiDateTime(workDate, lunchStart, addDay);
        const winEnd = buildTaipeiDateTime(workDate, lunchEnd, addDay);
        if (!winStart || !winEnd || winEnd <= winStart) continue;
        const s = Math.max(effectiveStart.getTime(), winStart.getTime());
        const e = Math.min(effectiveEnd.getTime(), winEnd.getTime());
        if (e > s) overlapMs += e - s;
    }
    return overlapMs;
}

// 已核准時數假與工作區間重疊的毫秒數；午休已另外扣除，這裡不重複扣
function calcLeaveOverlapMs(effectiveStart, effectiveEnd, workDate, leaves) {
    return (leaves || []).reduce((sum, leave) => {
        if (leave.leave_period !== 'hourly' || String(leave.start_date || '').slice(0, 10) !== workDate) return sum;
        const ls = buildTaipeiDateTime(workDate, leave.leave_start_time);
        const le = buildTaipeiDateTime(workDate, leave.leave_end_time);
        if (!ls || !le) return sum;
        const s = ls > effectiveStart ? ls : effectiveStart;
        const e = le < effectiveEnd ? le : effectiveEnd;
        return e > s ? sum + (e - s) - calcLunchOverlapMs(s, e, workDate) : sum;
    }, 0);
}

function calcCappedWorkHours(attendance, schedMap, leaves = []) {
    const rawHours = Number(attendance?.total_work_hours || 0);
    if (!attendance?.check_in_time || !attendance?.check_out_time) return rawHours;

    const checkIn = toTaipeiDate(attendance.check_in_time);
    const checkOut = toTaipeiDate(attendance.check_out_time);
    if (!checkIn || !checkOut) return rawHours;

    const workDate = attendance.date || checkIn.toLocaleDateString('sv-SE', { timeZone: 'Asia/Taipei' });
    const schedule = schedMap?.[attendance.employee_id]?.[workDate];
    const shift = schedule?.shift_types;
    const shiftStart = shift?.start_time || null;
    const shiftEnd = shift?.end_time || '21:30';
    const isOvernight = Boolean(shift?.is_overnight) || (!!shiftStart && shiftEnd < shiftStart);

    const payableStart = shiftStart ? buildTaipeiDateTime(workDate, shiftStart) : checkIn;
    const payableEnd = buildTaipeiDateTime(workDate, shiftEnd, isOvernight);
    if (!payableStart || !payableEnd) return rawHours;

    const effectiveStart = checkIn > payableStart ? checkIn : payableStart;
    const effectiveEnd = checkOut < payableEnd ? checkOut : payableEnd;
    if (effectiveEnd <= effectiveStart) return 0;

    const lunchMs = calcLunchOverlapMs(effectiveStart, effectiveEnd, workDate);
    const leaveMs = calcLeaveOverlapMs(effectiveStart, effectiveEnd, workDate, leaves);
    const cappedHours = (effectiveEnd.getTime() - effectiveStart.getTime() - lunchMs - leaveMs) / 3600000;
    return Math.max(0, Math.round(cappedHours * 100) / 100);
}

function attendanceShiftStartMinutes(attendance, schedMap, employee) {
    const workDate = String(attendance?.date || '').slice(0, 10);
    if (!workDate) return null;

    const schedule = schedMap?.[attendance?.employee_id]?.[workDate];
    if (schedule?.is_off_day) return null;
    if (schedule?.shift_types?.is_overnight) return null;

    const day = new Date(`${workDate}T12:00:00+08:00`).getDay();
    const isWeekend = day === 0 || day === 6;
    const weekendStart = getCachedSetting('default_weekend_work_start');
    const weekendEnd = getCachedSetting('default_weekend_work_end');
    if (!schedule && isWeekend && !weekendStart && !weekendEnd) return null;

    let startValue = schedule?.shift_types?.start_time || employee?.fixed_shift_start || null;
    let endValue = schedule?.shift_types?.end_time || employee?.fixed_shift_end || null;
    if (!schedule && isWeekend) {
        startValue = weekendStart || startValue;
        endValue = weekendEnd || endValue;
    }
    startValue = startValue || getCachedSetting(isWeekend ? 'default_weekend_work_start' : 'default_weekday_work_start') || getCachedSetting('default_work_start');
    endValue = endValue || getCachedSetting(isWeekend ? 'default_weekend_work_end' : 'default_weekday_work_end') || getCachedSetting('default_work_end');

    const start = window.leaveTimeToMinutes?.(startValue);
    const end = window.leaveTimeToMinutes?.(endValue);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    if (end <= start) return null;
    return start;
}

function attendanceCountsAsLate(attendance, leaves, schedMap, employee) {
    if (attendance?.is_late !== true) return false;
    const shiftStart = attendanceShiftStartMinutes(attendance, schedMap, employee);
    if (!Number.isFinite(shiftStart) || typeof window.isLateAfterLeave !== 'function') return true;
    const threshold = Number(getCachedSetting('late_threshold_minutes'));
    return window.isLateAfterLeave(
        attendance,
        leaves,
        shiftStart,
        Number.isFinite(threshold) ? threshold : 5
    );
}

function calcEmployeePayroll(emp, ss, atts, leaves, otHours, year, month, payrollSettings, expectedDaysOverride, options = {}) {
    const _ps = payrollSettings || {};
    const skipAutoAbsence = options.skipAutoAbsence === true;
    const salaryType = ss.salary_type || 'monthly';
    const baseSalary = ss.base_salary || 0;
    const mealAllowance = ss.meal_allowance || 0;
    const posAllowance = ss.position_allowance || 0;
    const fullAttBonus = ss.full_attendance_bonus || 0;
    const pensionRate = ss.pension_self_rate || 0;
    const taxRate = ss.tax_rate || 5;

    const actualDays = atts.filter(a => a.check_in_time).length;
    const lateCount = atts.filter(a => attendanceCountsAsLate(
        a,
        payrollLeavesByEmployee[emp.id] || [],
        payrollScheduleMap,
        emp
    )).length;
    const totalWorkHours = atts.reduce((s, a) => s + calcCappedWorkHours(a, payrollScheduleMap, payrollLeavesByEmployee[emp.id]), 0);
    const leaveDays = Math.round(leaves.total * 100) / 100;
    const personalLeaveDays = Math.round(leaves.personal * 100) / 100;
    const expectedDays = (!skipAutoAbsence && expectedDaysOverride !== undefined && expectedDaysOverride !== null) ? expectedDaysOverride : (_ps.work_days_per_month || 22);
    const displayExpectedDays = skipAutoAbsence ? null : expectedDays;

    let monthSalary, dailyRate, hourlyRate;
    if (salaryType === 'monthly') {
        monthSalary = baseSalary;
        dailyRate = Math.round(baseSalary / expectedDays);
        hourlyRate = Math.round(dailyRate / 8);
    } else if (salaryType === 'daily') {
        dailyRate = baseSalary;
        hourlyRate = Math.round(dailyRate / 8);
        monthSalary = dailyRate * actualDays;
    } else {
        hourlyRate = baseSalary;
        dailyRate = hourlyRate * 8;
        monthSalary = Math.round(hourlyRate * totalWorkHours);
    }

    // 缺勤扣款：本米排班制不自動扣；一般公司月薪制依應出勤自動計算。
    const autoAbsenceEnabled = !skipAutoAbsence && salaryType === 'monthly';
    const absentDays = autoAbsenceEnabled ? Math.max(0, expectedDays - actualDays - leaveDays) : null;
    const absenceDed = autoAbsenceEnabled ? Math.round(dailyRate * absentDays) : 0;

    const mealAmount = mealAllowance;
    const posAmount = posAllowance;
    const hasFullAtt = (lateCount === 0 && leaveDays === 0);
    const fullAttAmount = hasFullAtt ? fullAttBonus : 0;

    let otPay = 0;
    if (otHours > 0) {
        const otRate1 = _ps.overtime_rate || 1.34;
        const otRate2 = _ps.overtime_rate_2 || 1.67;
        const h1 = Math.min(otHours, 2);
        const h2 = Math.max(Math.min(otHours - 2, 2), 0);
        otPay = Math.round(hourlyRate * otRate1 * h1) + Math.round(hourlyRate * otRate2 * h2);
    }

    const gross = monthSalary + otPay + fullAttAmount + mealAmount + posAmount;

    const bracket = prLookupBracket(salaryType === 'monthly' ? baseSalary : monthSalary);
    let laborIns = 0, healthIns = 0;
    if (bracket) {
        laborIns = Math.round(bracket.insured_amount * (bracket.labor_rate || 0.125) * (bracket.labor_employee_share || 0.2));
        healthIns = Math.round(bracket.insured_amount * (bracket.health_rate || 0.0517) * (bracket.health_employee_share || 0.3));
    } else {
        laborIns = Math.round(monthSalary * 0.125 * 0.2);
        healthIns = Math.round(monthSalary * 0.0517 * 0.3);
    }

    const pensionSelf = Math.round(monthSalary * pensionRate / 100);
    const incomeTax = Math.round(gross * taxRate / 100);
    const lateDeductPerTime = _ps.late_deduction_per_time || 100;
    const lateDed = lateCount * lateDeductPerTime;
    const personalLeaveDed = Math.round(dailyRate * personalLeaveDays);
    const adj = payrollAdjustments[emp.id]?.amount || 0;
    const totalDeduct = laborIns + healthIns + pensionSelf + incomeTax + lateDed + personalLeaveDed + absenceDed - adj;
    const net = gross - totalDeduct;

    return {
        employee_id: emp.id, name: emp.name, employee_number: emp.employee_number,
        department: emp.department || '', year, month, is_resigned: emp.status === 'resigned',
        salary_type: salaryType, base_salary: monthSalary,
        overtime_pay: otPay, full_attendance_bonus: fullAttAmount,
        meal_allowance: mealAmount, position_allowance: posAmount, night_allowance: 0,
        late_deduction: lateDed, absence_deduction: absenceDed, personal_leave_deduction: personalLeaveDed,
        labor_insurance: laborIns, health_insurance: healthIns,
        pension_self: pensionSelf, income_tax: incomeTax,
        manual_adjustment: adj, adjustment_note: payrollAdjustments[emp.id]?.note || '',
        total_deduction: totalDeduct, gross_salary: gross, net_salary: net,
        calculation_details: {
            salary_type: salaryType, original_base: baseSalary,
            expected_days: displayExpectedDays, actual_days: actualDays, absent_days: absentDays,
            late_count: lateCount,
            leave_days: leaveDays, personal_leave_days: personalLeaveDays,
            overtime_hours: otHours, total_work_hours: Math.round(totalWorkHours * 10) / 10,
            daily_rate: dailyRate, hourly_rate: hourlyRate,
            pension_self_rate: pensionRate, tax_rate: taxRate, full_attendance: hasFullAtt,
            auto_absence_enabled: autoAbsenceEnabled
        }
    };
}

function populatePayrollDropdown() {
    const sel = document.getElementById('payrollEmpDropdown');
    const prev = sel.value;
    sel.innerHTML = '<option value="_all">📋 全部員工總覽</option>';
    payrollEmployees.forEach(emp => {
        sel.innerHTML += `<option value="${emp.employee_id}">${emp.employee_number} ${emp.name}（${emp.department}）— ${formatNT(emp.net_salary)}</option>`;
    });
    if (prev) sel.value = prev;
}

function renderPayrollSummary() {
    const total = payrollEmployees.reduce((s, e) => s + e.net_salary, 0);
    const avg = payrollEmployees.length > 0 ? Math.round(total / payrollEmployees.length) : 0;
    document.getElementById('prEmpCount').textContent = payrollEmployees.length;
    document.getElementById('prTotalNet').textContent = formatNT(total);
    document.getElementById('prAvgNet').textContent = formatNT(avg);
    document.getElementById('prStatus').textContent = payrollIsPublished ? '✅ 已發布' : '📝 草稿';
}

export function renderPayrollView() {
    const sel = document.getElementById('payrollEmpDropdown').value;
    if (sel === '_all') {
        renderAllPayrollTable();
    } else {
        renderPayrollCard(sel);
    }
}

function renderAllPayrollTable() {
    const el = document.getElementById('payrollContent');
    if (payrollEmployees.length === 0) {
        el.innerHTML = '<p style="text-align:center;color:#94A3B8;padding:20px;">無資料（請確認員工已設定薪資）</p>';
        return;
    }
    const typeLabel = { monthly: '月薪', daily: '日薪', hourly: '時薪' };
    const thStyle = 'padding:10px 6px;font-weight:800;color:#475569;white-space:nowrap;';
    let html = '<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:12px;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.08);">';
    html += '<thead><tr style="background:#F1F5F9;">';
    html += `<th style="${thStyle}text-align:left;">姓名</th>`;
    html += `<th style="${thStyle}text-align:center;">制度</th>`;
    html += `<th style="${thStyle}text-align:right;">底薪</th>`;
    html += `<th style="${thStyle}text-align:right;">津貼</th>`;
    html += `<th style="${thStyle}text-align:right;">應發</th>`;
    html += `<th style="${thStyle}text-align:right;color:#DC2626;">扣款</th>`;
    html += `<th style="${thStyle}text-align:right;color:#059669;">實發</th>`;
    html += '</tr></thead><tbody>';

    let sumGross = 0, sumAllowance = 0, sumDeduct = 0, sumNet = 0;
    payrollEmployees.forEach(emp => {
        const cd = emp.calculation_details || {};
        const st = cd.salary_type || emp.salary_type || 'monthly';
        let baseDesc;
        if (st === 'hourly') baseDesc = `${formatNT(cd.original_base || 0)}/h × ${cd.total_work_hours || 0}h`;
        else if (st === 'daily') baseDesc = `${formatNT(cd.original_base || 0)}/日 × ${cd.actual_days || 0}天`;
        else baseDesc = cd.expected_days === null || cd.expected_days === undefined
            ? `固定 ${formatNT(emp.base_salary)}`
            : `固定 ${formatNT(emp.base_salary)} / 應出勤${cd.expected_days}天`;

        const allowance = (emp.meal_allowance || 0) + (emp.position_allowance || 0) + (emp.full_attendance_bonus || 0) + (emp.overtime_pay || 0) + (emp.night_allowance || 0);
        sumGross += emp.gross_salary; sumAllowance += allowance; sumDeduct += emp.total_deduction; sumNet += emp.net_salary;

        // 津貼明細 tooltip
        const allowParts = [];
        if (emp.meal_allowance > 0) allowParts.push('伙食 ' + Math.round(emp.meal_allowance).toLocaleString());
        if (emp.position_allowance > 0) allowParts.push('職務 ' + Math.round(emp.position_allowance).toLocaleString());
        if (emp.full_attendance_bonus > 0) allowParts.push('全勤 ' + Math.round(emp.full_attendance_bonus).toLocaleString());
        if (emp.overtime_pay > 0) allowParts.push('加班 ' + Math.round(emp.overtime_pay).toLocaleString());
        const allowTip = allowParts.length > 0 ? allowParts.join(' + ') : '無';

        html += `<tr onclick="document.getElementById('payrollEmpDropdown').value='${emp.employee_id}';renderPayrollView();" style="cursor:pointer;border-bottom:1px solid #F1F5F9;transition:background 0.15s;" onmouseover="this.style.background='#F8FAFC'" onmouseout="this.style.background=''">`;
        html += `<td style="padding:10px 6px;"><div style="font-weight:700;color:#0F172A;">${emp.name}${emp.is_resigned ? ' <span style="font-size:10px;color:#94A3B8;">（已離職）</span>' : ''}</div><div style="font-size:11px;color:#94A3B8;">${emp.employee_number} · ${emp.department}</div></td>`;
        html += `<td style="padding:10px 4px;text-align:center;"><span style="background:${st === 'hourly' ? '#DBEAFE' : st === 'monthly' ? '#D1FAE5' : '#FEF3C7'};color:${st === 'hourly' ? '#1D4ED8' : st === 'monthly' ? '#059669' : '#92400E'};padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700;">${typeLabel[st] || st}</span></td>`;
        html += `<td style="padding:10px 4px;text-align:right;color:#334155;"><div>${Math.round(emp.base_salary).toLocaleString()}</div><div style="font-size:10px;color:#94A3B8;">${baseDesc}</div></td>`;
        html += `<td style="padding:10px 4px;text-align:right;color:#0369A1;" title="${escapeHTML(allowTip)}">${allowance > 0 ? '+' + Math.round(allowance).toLocaleString() : '-'}</td>`;
        html += `<td style="padding:10px 4px;text-align:right;font-weight:700;color:#334155;">${Math.round(emp.gross_salary).toLocaleString()}</td>`;
        html += `<td style="padding:10px 4px;text-align:right;color:#DC2626;">-${Math.round(emp.total_deduction).toLocaleString()}</td>`;
        html += `<td style="padding:10px 6px;text-align:right;font-weight:900;color:#059669;">${Math.round(emp.net_salary).toLocaleString()}</td>`;
        html += '</tr>';
    });

    html += `<tr style="background:#F8FAFC;border-top:2px solid #E2E8F0;">`;
    html += `<td colspan="2" style="padding:10px 6px;font-weight:800;color:#0F172A;">合計（${payrollEmployees.length} 人）</td>`;
    html += `<td style="padding:10px 4px;text-align:right;font-weight:800;color:#334155;"></td>`;
    html += `<td style="padding:10px 4px;text-align:right;font-weight:800;color:#0369A1;">${sumAllowance > 0 ? '+' + Math.round(sumAllowance).toLocaleString() : '-'}</td>`;
    html += `<td style="padding:10px 4px;text-align:right;font-weight:800;color:#334155;">${Math.round(sumGross).toLocaleString()}</td>`;
    html += `<td style="padding:10px 4px;text-align:right;font-weight:800;color:#DC2626;">-${Math.round(sumDeduct).toLocaleString()}</td>`;
    html += `<td style="padding:10px 6px;text-align:right;font-weight:900;color:#059669;font-size:14px;">${Math.round(sumNet).toLocaleString()}</td>`;
    html += '</tr>';

    html += '</tbody></table></div>';
    el.innerHTML = html;
}

function renderPayrollCard(empId) {
    const el = document.getElementById('payrollContent');
    const emp = payrollEmployees.find(e => e.employee_id === empId);
    if (!emp) { el.innerHTML = '<p style="text-align:center;color:#94A3B8;">找不到此員工</p>'; return; }

    const cd = emp.calculation_details || {};
    const typeLabel = { monthly: '月薪制', daily: '日薪制', hourly: '時薪制' };

    const incomeItems = [
        { label: '基本薪資', value: emp.base_salary, desc: cd.salary_type === 'monthly' ? (cd.expected_days === null || cd.expected_days === undefined ? '固定月薪（排班制）' : `固定月薪（應出勤 ${cd.expected_days}天）`) : cd.salary_type === 'daily' ? `日薪 ${cd.original_base?.toLocaleString()} × ${cd.actual_days}天` : `時薪 ${cd.original_base?.toLocaleString()} × ${cd.total_work_hours}h` },
        { label: '加班費', value: emp.overtime_pay, desc: cd.overtime_hours > 0 ? `${cd.overtime_hours}小時` : '' },
        { label: '全勤獎金', value: emp.full_attendance_bonus, desc: cd.full_attendance ? '✅ 達成' : '❌ 未達成' },
        { label: '伙食津貼', value: emp.meal_allowance, desc: '每月固定' },
        { label: '職務加給', value: emp.position_allowance, desc: '每月固定' },
    ].filter(i => i.value > 0);

    const deductItems = [
        { label: '缺勤扣款', value: emp.absence_deduction, desc: cd.absent_days > 0 ? `${cd.absent_days}天 × 日薪 ${cd.daily_rate?.toLocaleString()}` : (cd.auto_absence_enabled ? '無缺勤' : '排班制暫不自動計算') },
        { label: '勞保自付', value: emp.labor_insurance, desc: '投保級距×12.5%×20%' },
        { label: '健保自付', value: emp.health_insurance, desc: '投保級距×5.17%×30%' },
        { label: '勞退自提', value: emp.pension_self, desc: cd.pension_self_rate > 0 ? `月薪×${cd.pension_self_rate}%` : '' },
        { label: '所得稅', value: emp.income_tax, desc: `總收入×${cd.tax_rate}%` },
        { label: '遲到扣款', value: emp.late_deduction, desc: cd.late_count > 0 ? `${cd.late_count}次×$100` : '' },
        { label: '事假扣款', value: emp.personal_leave_deduction, desc: cd.personal_leave_days > 0 ? `日薪×${cd.personal_leave_days}天` : '' },
    ].filter(i => i.value > 0);

    const totalIncome = incomeItems.reduce((s, i) => s + i.value, 0);
    const totalDeduct = deductItems.reduce((s, i) => s + i.value, 0);

    let html = `<div style="background:#fff;border-radius:16px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,0.08);">`;

    html += `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">`;
    html += `<div><div style="font-size:18px;font-weight:900;color:#0F172A;">${emp.name}</div><div style="font-size:12px;color:#94A3B8;">${emp.employee_number} · ${emp.department} · ${typeLabel[emp.salary_type] || emp.salary_type}</div></div>`;
    html += `<div style="text-align:right;"><div style="font-size:11px;color:#94A3B8;">實發薪資</div><div style="font-size:22px;font-weight:900;color:#059669;">${formatNT(emp.net_salary)}</div></div>`;
    html += `</div>`;

    const expectedDaysText = cd.expected_days === null || cd.expected_days === undefined ? '--' : `${cd.expected_days}天`;
    const absentDaysText = cd.absent_days === null || cd.absent_days === undefined ? '--' : `${cd.absent_days}天`;
    const absentColor = (cd.absent_days || 0) > 0 ? '#DC2626' : '#059669';

    html += `<div style="display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-bottom:16px;">`;
    html += `<div style="text-align:center;background:#F8FAFC;border-radius:10px;padding:8px 4px;"><div style="font-size:10px;color:#94A3B8;">應出勤</div><div style="font-size:15px;font-weight:800;color:#64748B;">${expectedDaysText}</div></div>`;
    html += `<div style="text-align:center;background:#F8FAFC;border-radius:10px;padding:8px 4px;"><div style="font-size:10px;color:#94A3B8;">實到</div><div style="font-size:15px;font-weight:800;color:#059669;">${cd.actual_days}天</div></div>`;
    html += `<div style="text-align:center;background:#F8FAFC;border-radius:10px;padding:8px 4px;"><div style="font-size:10px;color:#94A3B8;">缺勤</div><div style="font-size:15px;font-weight:800;color:${absentColor};">${absentDaysText}</div></div>`;
    html += `<div style="text-align:center;background:#F8FAFC;border-radius:10px;padding:8px 4px;"><div style="font-size:10px;color:#94A3B8;">遲到</div><div style="font-size:15px;font-weight:800;color:${cd.late_count > 0 ? '#DC2626' : '#059669'};">${cd.late_count}次</div></div>`;
    html += `<div style="text-align:center;background:#F8FAFC;border-radius:10px;padding:10px;"><div style="font-size:11px;color:#94A3B8;">請假</div><div style="font-size:16px;font-weight:800;color:#0F172A;">${cd.leave_days}天</div></div>`;
    html += `<div style="text-align:center;background:#F8FAFC;border-radius:10px;padding:10px;"><div style="font-size:11px;color:#94A3B8;">加班</div><div style="font-size:16px;font-weight:800;color:#0369A1;">${cd.overtime_hours}h</div></div>`;
    html += `</div>`;

    html += `<div style="font-size:13px;font-weight:800;color:#059669;margin-bottom:8px;">📈 收入明細</div>`;
    incomeItems.forEach(i => {
        html += `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #F1F5F9;font-size:13px;">`;
        html += `<div><span style="color:#334155;">${i.label}</span><span style="color:#94A3B8;font-size:11px;margin-left:6px;">${i.desc}</span></div>`;
        html += `<div style="font-weight:700;color:#059669;">+${Math.round(i.value).toLocaleString()}</div>`;
        html += `</div>`;
    });
    html += `<div style="display:flex;justify-content:space-between;padding:8px 0;font-size:14px;font-weight:800;color:#059669;border-top:2px solid #059669;margin-top:4px;">`;
    html += `<div>收入小計</div><div>${formatNT(totalIncome)}</div></div>`;

    html += `<div style="font-size:13px;font-weight:800;color:#DC2626;margin:16px 0 8px;">📉 扣款明細</div>`;
    deductItems.forEach(i => {
        html += `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #F1F5F9;font-size:13px;">`;
        html += `<div><span style="color:#334155;">${i.label}</span><span style="color:#94A3B8;font-size:11px;margin-left:6px;">${i.desc}</span></div>`;
        html += `<div style="font-weight:700;color:#DC2626;">-${Math.round(i.value).toLocaleString()}</div>`;
        html += `</div>`;
    });
    html += `<div style="display:flex;justify-content:space-between;padding:8px 0;font-size:14px;font-weight:800;color:#DC2626;border-top:2px solid #DC2626;margin-top:4px;">`;
    html += `<div>扣款小計</div><div>-${formatNT(totalDeduct)}</div></div>`;

    html += `<div style="font-size:13px;font-weight:800;color:#7C3AED;margin:16px 0 8px;">✏️ 手動調整</div>`;
    html += `<div style="display:flex;gap:8px;align-items:center;">`;
    html += `<input id="prAdj_${emp.employee_id}" type="text" inputmode="numeric" value="${(emp.manual_adjustment || 0) !== 0 ? emp.manual_adjustment.toLocaleString() : ''}" placeholder="正數=加給，負數=扣款" style="flex:1;padding:10px;border:1px solid #E5E7EB;border-radius:10px;font-size:13px;" onchange="updatePayrollAdjustment('${emp.employee_id}')">`;
    html += `<input id="prAdjNote_${emp.employee_id}" type="text" value="${emp.adjustment_note || ''}" placeholder="備註" style="width:120px;padding:10px;border:1px solid #E5E7EB;border-radius:10px;font-size:13px;" onchange="updatePayrollAdjustment('${emp.employee_id}')">`;
    html += `</div>`;

    html += `</div>`;
    el.innerHTML = html;

    const adjEl = document.getElementById(`prAdj_${emp.employee_id}`);
    if (adjEl) {
        adjEl.addEventListener('input', function() {
            const neg = this.value.startsWith('-');
            const raw = this.value.replace(/[^\d]/g, '');
            this.value = raw ? (neg ? '-' : '') + parseInt(raw, 10).toLocaleString() : '';
        });
    }
}

export function updatePayrollAdjustment(empId) {
    const amtEl = document.getElementById(`prAdj_${empId}`);
    const noteEl = document.getElementById(`prAdjNote_${empId}`);
    const neg = amtEl.value.startsWith('-');
    const raw = parseInt(amtEl.value.replace(/[^\d]/g, ''), 10) || 0;
    const amount = neg ? -raw : raw;
    payrollAdjustments[empId] = { amount, note: noteEl.value || '' };

    const idx = payrollEmployees.findIndex(e => e.employee_id === empId);
    if (idx >= 0) {
        const old = payrollEmployees[idx];
        const adjDiff = amount - (old.manual_adjustment || 0);
        old.manual_adjustment = amount;
        old.adjustment_note = noteEl.value || '';
        old.total_deduction = old.total_deduction - adjDiff;
        old.net_salary = old.gross_salary - old.total_deduction;
        payrollEmployees[idx] = old;
    }

    renderPayrollSummary();
    populatePayrollDropdown();
    document.getElementById('payrollEmpDropdown').value = empId;
}

export async function saveAllPayroll() {
    if (payrollEmployees.length === 0) { showToast('⚠️ 無資料可儲存'); return; }
    const year = parseInt(document.getElementById('payrollYear').value);
    const month = parseInt(document.getElementById('payrollMonth').value);

    if (!confirm(`確定儲存 ${year}年${month}月 共 ${payrollEmployees.length} 人薪資（草稿）？`)) return;

    const btn = document.getElementById('savePayrollBtn');
    btn.disabled = true; btn.textContent = '⏳ 儲存中...';

    try {
        const records = payrollEmployees.map(emp => ({
            employee_id: emp.employee_id, year: emp.year, month: emp.month,
            salary_type: emp.salary_type, base_salary: emp.base_salary,
            overtime_pay: emp.overtime_pay, bonus: 0,
            full_attendance_bonus: emp.full_attendance_bonus,
            meal_allowance: emp.meal_allowance, position_allowance: emp.position_allowance,
            night_allowance: emp.night_allowance,
            late_deduction: emp.late_deduction, absence_deduction: emp.absence_deduction,
            personal_leave_deduction: emp.personal_leave_deduction,
            labor_insurance: emp.labor_insurance, health_insurance: emp.health_insurance,
            pension_self: emp.pension_self, income_tax: emp.income_tax,
            manual_adjustment: emp.manual_adjustment, adjustment_note: emp.adjustment_note,
            total_deduction: emp.total_deduction, gross_salary: emp.gross_salary,
            net_salary: emp.net_salary, calculation_details: emp.calculation_details,
            is_published: false, updated_at: new Date().toISOString()
        }));

        // 改走 RPC（migration 111）：伺服器端驗管理員身分，並逐筆確認每位員工
        // 都屬於本公司——原本是把整包 records 直接 upsert，被竄改的 client
        // 可以寫進別家公司員工的薪資。
        const { data: saveRes, error } = await callPayrollVerified('payroll_save', {
            company_id: window.currentCompanyId,
            year, month,
            records, is_published: false
        }, '儲存失敗');
        if (error) throw error;
        if (!saveRes || !saveRes.success) throw new Error(saveRes?.error || '儲存失敗');

        writeAuditLog('save_payroll', 'payroll', null, `${year}年${month}月薪資草稿`, {
            count: records.length, total: records.reduce((s, r) => s + r.net_salary, 0)
        });

        payrollIsPublished = false;
        renderPayrollSummary();
        showToast(`✅ 已儲存 ${records.length} 筆薪資（草稿）`);
    } catch(e) {
        showToast('❌ 儲存失敗：' + friendlyError(e));
    } finally {
        btn.disabled = false; btn.textContent = '💾 儲存全部（草稿）';
    }
}

export async function publishPayroll() {
    if (payrollEmployees.length === 0) { showToast('⚠️ 請先計算並儲存薪資'); return; }
    const year = parseInt(document.getElementById('payrollYear').value);
    const month = parseInt(document.getElementById('payrollMonth').value);

    if (!confirm(`⚠️ 確定發布 ${year}年${month}月 薪資？\n\n發布後員工將在薪資頁面看到明細。`)) return;

    const btn = document.getElementById('publishPayrollBtn');
    btn.disabled = true; btn.textContent = '⏳ 發布中...';

    try {
        const records = payrollEmployees.map(emp => ({
            employee_id: emp.employee_id, year: emp.year, month: emp.month,
            salary_type: emp.salary_type, base_salary: emp.base_salary,
            overtime_pay: emp.overtime_pay, bonus: 0,
            full_attendance_bonus: emp.full_attendance_bonus,
            meal_allowance: emp.meal_allowance, position_allowance: emp.position_allowance,
            night_allowance: emp.night_allowance,
            late_deduction: emp.late_deduction, absence_deduction: emp.absence_deduction,
            personal_leave_deduction: emp.personal_leave_deduction,
            labor_insurance: emp.labor_insurance, health_insurance: emp.health_insurance,
            pension_self: emp.pension_self, income_tax: emp.income_tax,
            manual_adjustment: emp.manual_adjustment, adjustment_note: emp.adjustment_note,
            total_deduction: emp.total_deduction, gross_salary: emp.gross_salary,
            net_salary: emp.net_salary, calculation_details: emp.calculation_details,
            is_published: true, updated_at: new Date().toISOString()
        }));

        // 同上：改走 RPC（migration 111），p_is_published=true
        const { data: pubRes, error } = await callPayrollVerified('payroll_save', {
            company_id: window.currentCompanyId,
            year, month,
            records, is_published: true
        }, '發布失敗');
        if (error) throw error;
        if (!pubRes || !pubRes.success) throw new Error(pubRes?.error || '發布失敗');

        writeAuditLog('publish_payroll', 'payroll', null, `${year}年${month}月薪資發布`, {
            count: records.length, total: records.reduce((s, r) => s + r.net_salary, 0)
        });

        payrollIsPublished = true;
        renderPayrollSummary();
        document.getElementById('payrollPublishedWarn').style.display = 'block';
        showToast(`✅ ${year}年${month}月 薪資已發布（${records.length} 人）`);
    } catch(e) {
        showToast('❌ 發布失敗：' + friendlyError(e));
    } finally {
        btn.disabled = false; btn.textContent = '📢 發布薪資（員工可見）';
    }
}

export function exportPayrollExcel() {
    if (payrollEmployees.length === 0) { showToast('⚠️ 請先計算薪資'); return; }
    if (typeof XLSX === 'undefined') { showToast('❌ SheetJS 載入失敗'); return; }
    const year = parseInt(document.getElementById('payrollYear').value);
    const month = parseInt(document.getElementById('payrollMonth').value);
    const typeMap = { monthly: '月薪', daily: '日薪', hourly: '時薪' };

    // Sheet 1: 薪資總表
    const summaryHeader = ['工號','姓名','部門','制度','工時','底薪','加班費','全勤獎金','伙食津貼','職務加給','勞保','健保','勞退','所得稅','遲到扣款','事假扣款','手動調整','應發合計','扣款合計','實發金額'];
    const summaryRows = payrollEmployees.map(emp => {
        const cd = emp.calculation_details || {};
        return [
            emp.employee_number, emp.name, emp.department,
            typeMap[emp.salary_type] || emp.salary_type,
            Math.round((cd.total_work_hours || 0) * 10) / 10,
            Math.round(emp.base_salary), Math.round(emp.overtime_pay), Math.round(emp.full_attendance_bonus),
            Math.round(emp.meal_allowance), Math.round(emp.position_allowance),
            Math.round(emp.labor_insurance), Math.round(emp.health_insurance), Math.round(emp.pension_self), Math.round(emp.income_tax),
            Math.round(emp.late_deduction), Math.round(emp.personal_leave_deduction || 0),
            Math.round(emp.manual_adjustment),
            Math.round(emp.gross_salary), Math.round(emp.total_deduction), Math.round(emp.net_salary)
        ];
    });
    // 合計列
    const sumRow = ['','','合計','','',
        summaryRows.reduce((s,r) => s + r[5], 0), summaryRows.reduce((s,r) => s + r[6], 0),
        summaryRows.reduce((s,r) => s + r[7], 0), summaryRows.reduce((s,r) => s + r[8], 0),
        summaryRows.reduce((s,r) => s + r[9], 0), summaryRows.reduce((s,r) => s + r[10], 0),
        summaryRows.reduce((s,r) => s + r[11], 0), summaryRows.reduce((s,r) => s + r[12], 0),
        summaryRows.reduce((s,r) => s + r[13], 0), summaryRows.reduce((s,r) => s + r[14], 0),
        summaryRows.reduce((s,r) => s + r[15], 0), summaryRows.reduce((s,r) => s + r[16], 0),
        summaryRows.reduce((s,r) => s + r[17], 0), summaryRows.reduce((s,r) => s + r[18], 0),
        summaryRows.reduce((s,r) => s + r[19], 0)
    ];
    const ws1Data = [summaryHeader, ...summaryRows, sumRow];
    const ws1 = XLSX.utils.aoa_to_sheet(ws1Data);
    // 自動欄寬
    ws1['!cols'] = summaryHeader.map((h, i) => ({ wch: Math.max(h.length * 2, ...ws1Data.map(r => String(r[i] ?? '').length + 2), 8) }));

    // Sheet 2: 計算明細
    const detailHeader = ['工號','姓名','制度','原始底薪/時薪','實際出勤天','遲到次數','請假天數','事假天數','加班時數','總工時','日薪率','時薪率','勞退自提%','稅率%','全勤'];
    const detailRows = payrollEmployees.map(emp => {
        const cd = emp.calculation_details || {};
        return [
            emp.employee_number, emp.name,
            typeMap[cd.salary_type] || cd.salary_type,
            cd.original_base, cd.actual_days, cd.late_count,
            cd.leave_days, cd.personal_leave_days, cd.overtime_hours,
            cd.total_work_hours, cd.daily_rate, cd.hourly_rate,
            cd.pension_self_rate, cd.tax_rate,
            cd.full_attendance ? '是' : '否'
        ];
    });
    const ws2Data = [detailHeader, ...detailRows];
    const ws2 = XLSX.utils.aoa_to_sheet(ws2Data);
    ws2['!cols'] = detailHeader.map((h, i) => ({ wch: Math.max(h.length * 2, ...ws2Data.map(r => String(r[i] ?? '').length + 2), 8) }));

    // 建立 Workbook
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws1, '薪資總表');
    XLSX.utils.book_append_sheet(wb, ws2, '計算明細');

    const fileName = `薪資報表_${year}年${month}月.xlsx`;
    XLSX.writeFile(wb, fileName);

    writeAuditLog('export', 'payroll', null, fileName, { rows: summaryRows.length });
    showToast(`✅ ${fileName}（${summaryRows.length} 筆）`);
}

export function exportPayrollCSV() {
    if (payrollEmployees.length === 0) { showToast('⚠️ 請先計算薪資'); return; }
    const year = parseInt(document.getElementById('payrollYear').value);
    const month = parseInt(document.getElementById('payrollMonth').value);
    const typeMap = { monthly: '月薪', daily: '日薪', hourly: '時薪' };

    const rows = [['工號','姓名','部門','薪資類型','底薪','加班費','全勤獎金','伙食津貼','職務加給','勞保','健保','勞退','所得稅','遲到扣','請假扣','手動調整','調整備註','總收入','總扣款','實發']];

    payrollEmployees.forEach(emp => {
        rows.push([
            emp.employee_number, emp.name, emp.department,
            typeMap[emp.salary_type] || emp.salary_type,
            emp.base_salary, emp.overtime_pay, emp.full_attendance_bonus,
            emp.meal_allowance, emp.position_allowance,
            emp.labor_insurance, emp.health_insurance, emp.pension_self, emp.income_tax,
            emp.late_deduction, emp.personal_leave_deduction,
            emp.manual_adjustment, emp.adjustment_note,
            emp.gross_salary, emp.total_deduction, emp.net_salary
        ]);
    });

    const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = `薪資明細_${year}年${month}月.csv`;
    a.click();

    writeAuditLog('export', 'payroll', null, `薪資明細_${year}年${month}月.csv`, { rows: rows.length - 1 });
    showToast(`✅ 薪資明細_${year}年${month}月.csv（${rows.length - 1} 筆）`);
}

// ===== 勞健保級距管理 =====
export async function loadInsuranceBrackets() {
    try {
        const { data, error } = await sb.from('insurance_brackets')
            .select('*').eq('is_active', true).order('salary_min');
        if (error) throw error;
        insBrackets = data || [];
        renderInsTable();

        if (insBrackets.length > 0) {
            const b = insBrackets[0];
            document.getElementById('insLaborRate').value = ((b.labor_rate || 0.125) * 100).toFixed(2);
            document.getElementById('insLaborShare').value = ((b.labor_employee_share || 0.2) * 100).toFixed(2);
            document.getElementById('insHealthRate').value = ((b.health_rate || 0.0517) * 100).toFixed(2);
            document.getElementById('insHealthShare').value = ((b.health_employee_share || 0.3) * 100).toFixed(2);
        }
    } catch(e) { showToast('❌ 載入級距失敗'); console.error(e); }
}

function renderInsTable() {
    document.getElementById('insCount').textContent = insBrackets.length;
    const tbody = document.getElementById('insTableBody');
    if (insBrackets.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" style="padding:20px;text-align:center;color:#94A3B8;">尚無級距資料</td></tr>';
        return;
    }
    tbody.innerHTML = insBrackets.map(b => `
        <tr style="border-bottom:1px solid #F1F5F9;">
            <td style="padding:6px;text-align:right;">${Number(b.salary_min).toLocaleString()}</td>
            <td style="padding:6px;text-align:right;">${Number(b.salary_max).toLocaleString()}</td>
            <td style="padding:6px;text-align:right;font-weight:600;">${Number(b.insured_amount).toLocaleString()}</td>
            <td style="padding:6px;text-align:center;">
                <span onclick="editInsBracket('${b.id}')" style="cursor:pointer;margin-right:6px;">✏️</span>
                <span onclick="deleteInsBracket('${b.id}')" style="cursor:pointer;">🗑️</span>
            </td>
        </tr>
    `).join('');
}

export function showInsModal(editData) {
    document.getElementById('insEditId').value = editData ? editData.id : '';
    document.getElementById('insModalTitle').textContent = editData ? '編輯級距' : '新增級距';
    document.getElementById('insSalaryMin').value = editData ? editData.salary_min : '';
    document.getElementById('insSalaryMax').value = editData ? editData.salary_max : '';
    document.getElementById('insAmount').value = editData ? editData.insured_amount : '';
    document.getElementById('insModal').style.display = 'block';
}

export function closeInsModal() { document.getElementById('insModal').style.display = 'none'; }

export function editInsBracket(id) {
    const b = insBrackets.find(x => x.id === id);
    if (b) showInsModal(b);
}

export async function saveInsBracket() {
    const id = document.getElementById('insEditId').value;
    const salaryMin = parseFloat(document.getElementById('insSalaryMin').value);
    const salaryMax = parseFloat(document.getElementById('insSalaryMax').value);
    const insuredAmount = parseFloat(document.getElementById('insAmount').value);

    if (isNaN(salaryMin) || isNaN(salaryMax) || isNaN(insuredAmount)) {
        showToast('⚠️ 請填寫完整'); return;
    }

    const laborRate = parseFloat(document.getElementById('insLaborRate').value) / 100;
    const laborShare = parseFloat(document.getElementById('insLaborShare').value) / 100;
    const healthRate = parseFloat(document.getElementById('insHealthRate').value) / 100;
    const healthShare = parseFloat(document.getElementById('insHealthShare').value) / 100;

    const row = {
        salary_min: salaryMin, salary_max: salaryMax, insured_amount: insuredAmount,
        labor_rate: laborRate, labor_employee_share: laborShare,
        health_rate: healthRate, health_employee_share: healthShare, is_active: true
    };

    try {
        if (id) {
            const { error } = await sb.from('insurance_brackets').update(row).eq('id', id);
            if (error) throw error;
            writeAuditLog('update', 'insurance_brackets', id, `投保 ${insuredAmount}`);
        } else {
            const { error } = await sb.from('insurance_brackets').insert(row);
            if (error) throw error;
            writeAuditLog('create', 'insurance_brackets', null, `投保 ${insuredAmount}`);
        }
        closeInsModal();
        showToast('✅ 已儲存');
        loadInsuranceBrackets();
    } catch(e) { showToast('❌ 儲存失敗'); console.error(e); }
}

export async function deleteInsBracket(id) {
    if (!confirm('確定刪除此級距？')) return;
    try {
        const { error } = await sb.from('insurance_brackets').update({ is_active: false }).eq('id', id);
        if (error) throw error;
        writeAuditLog('delete', 'insurance_brackets', id);
        showToast('✅ 已刪除');
        loadInsuranceBrackets();
    } catch(e) { showToast('❌ 刪除失敗'); console.error(e); }
}

export async function updateAllInsRates() {
    if (!confirm('確定將費率套用到所有級距？')) return;
    const laborRate = parseFloat(document.getElementById('insLaborRate').value) / 100;
    const laborShare = parseFloat(document.getElementById('insLaborShare').value) / 100;
    const healthRate = parseFloat(document.getElementById('insHealthRate').value) / 100;
    const healthShare = parseFloat(document.getElementById('insHealthShare').value) / 100;

    if (isNaN(laborRate) || isNaN(laborShare) || isNaN(healthRate) || isNaN(healthShare)) {
        showToast('⚠️ 費率格式錯誤'); return;
    }

    try {
        const { error } = await sb.from('insurance_brackets').update({
            labor_rate: laborRate, labor_employee_share: laborShare,
            health_rate: healthRate, health_employee_share: healthShare
        }).eq('is_active', true);
        if (error) throw error;
        writeAuditLog('update', 'insurance_brackets', null, `費率更新：勞保${(laborRate*100).toFixed(2)}%/${(laborShare*100).toFixed(2)}% 健保${(healthRate*100).toFixed(2)}%/${(healthShare*100).toFixed(2)}%`);
        showToast('✅ 費率已更新');
        loadInsuranceBrackets();
    } catch(e) { showToast('❌ 更新失敗'); console.error(e); }
}
