// ============================================================
// modules/leave.js — 審核中心（請假）、人力管理、休假月表、便當管理
// 依賴 common.js 全域: sb, showToast, escapeHTML, friendlyError,
//   fmtDate, getTaiwanDate, writeAuditLog, sendUserNotify,
//   invalidateSettingsCache
// ============================================================

// ===== 審核中心 =====
export function switchApprovalType(type, btn) {
    document.querySelectorAll('.aprContent').forEach(el => el.style.display = 'none');
    document.querySelectorAll('.aprTab').forEach(t => {
        t.style.background = 'transparent'; t.style.color = '#94A3B8'; t.style.boxShadow = 'none';
    });
    if (btn) { btn.style.background = '#fff'; btn.style.color = '#4F46E5'; btn.style.boxShadow = '0 1px 4px rgba(0,0,0,0.08)'; }
    const map = { leave: 'aprLeave', makeup: 'aprMakeup', overtime: 'aprOvertime', swap: 'aprSwap' };
    const target = document.getElementById(map[type]);
    if (target) target.style.display = 'block';
    if (type === 'leave') loadLeaveApprovals('pending');
    if (type === 'makeup') window.loadMakeupApprovals?.('pending');
    if (type === 'overtime') window.loadOtApprovals?.('pending');
    if (type === 'swap') window.loadSwapApprovals?.();
}

// ===== 請假審核 =====
function leavePeriodLabel(period) {
    const map = { full_day: '全日', am: '上午半天', pm: '下午半天', hourly: '小時請假' };
    return map[period || 'full_day'] || '全日';
}

function leaveDurationLabel(request) {
    if (request?.leave_period === 'hourly') {
        const minutes = window.getHourlyLeaveMinutes?.(request) ?? (window.getLeaveHoursForAudit?.(request) || 0) * 60;
        const range = window.formatLeaveTimeRange?.(request);
        return `${range ? `${range} · ` : ''}${window.formatLeaveDuration(minutes)} · ${leavePeriodLabel('hourly')}`;
    }
    return `${request?.days || 1} 天 · ${leavePeriodLabel(request?.leave_period)}`;
}

export function switchLeaveTab(status, btn = null) {
    document.querySelectorAll('#leaveApprovalTabs .tab-btn').forEach(btn => { btn.className = 'tab-btn inactive'; });
    const targetBtn = btn || (typeof event !== 'undefined' ? event.target : null);
    if (targetBtn) targetBtn.className = 'tab-btn active';
    loadLeaveApprovals(status);
}

export async function loadLeaveApprovals(status) {
    const listEl = document.getElementById('leaveApprovalList');
    if (!listEl) return;
    listEl.innerHTML = '<p style="text-align:center;color:#666;">載入中...</p>';
    try {
        let { data, error } = await callVerifiedRpc('get_leave_approval_requests_v2', {
            p_company_id: window.currentCompanyId,
            p_status: status,
            p_line_user_id: liffProfile?.userId || null
        });
        if (error && /get_leave_approval_requests_v2|schema cache|Could not find the function/i.test(error.message || '')) {
            ({ data, error } = await callVerifiedRpc('get_leave_approval_requests', {
                p_company_id: window.currentCompanyId,
                p_status: status,
                p_line_user_id: liffProfile?.userId || null
            }));
        }
        if (error) throw error;
        const typeMap = { 'annual': '特休', 'sick': '病假', 'personal': '事假', 'compensatory': '補休', 'maternity': '產假', 'marriage': '婚假', 'bereavement': '喪假' };
        const statusText = { 'pending': '待審核', 'approved': '已通過', 'rejected': '已拒絕' };
        let html = '';
        (data || []).forEach(request => {
            html += `
                <div class="attendance-item">
                    <div class="date">
                        <span>${escapeHTML(request.employee_name || '未知')} - ${typeMap[request.leave_type] || escapeHTML(request.leave_type || '')}</span>
                        <span style="font-size:12px;color:#999;">${request.created_at?.split('T')[0] || ''}</span>
                    </div>
                    <div class="details">
                        <span>${request.start_date} ~ ${request.end_date}</span>
                        <span>${leaveDurationLabel(request)}</span>
                        <span>${escapeHTML(request.department || '-')}</span>
                    </div>
                    <div style="font-size:12px;color:#666;margin-top:5px;">${escapeHTML(request.reason || '無原因')}</div>
                    ${request.status === 'rejected' && request.rejection_reason ? `
                        <div style="font-size:12px;color:#DC2626;margin-top:6px;padding:8px 10px;background:#FEF2F2;border-radius:8px;">
                            ❌ 拒絕原因：${escapeHTML(request.rejection_reason)}
                        </div>` : ''}
                    ${status === 'pending' ? `
                        <div style="margin-top:8px;display:flex;gap:6px;">
                            <button class="btn-success" onclick="approveLeave('${request.id}', 'approved')" style="flex:1;font-size:12px;padding:8px;border:none;border-radius:8px;cursor:pointer;">✅ 通過</button>
                            <button class="btn-danger" onclick="approveLeave('${request.id}', 'rejected')" style="flex:1;font-size:12px;padding:8px;">❌ 拒絕</button>
                        </div>` : ''}
                </div>`;
        });
        listEl.innerHTML = html || `<p style="text-align:center;color:#999;">無${statusText[status] || ''}的請假申請</p>`;
    } catch (err) {
        console.error(err);
        const msg = String(err?.message || '');
        const needsSql = msg.includes('get_leave_approval_requests') || msg.includes('Could not find the function');
        listEl.innerHTML = `<p style="text-align:center;color:#ef4444;">載入失敗${needsSql ? '，請先執行 086 SQL' : ''}</p>`;
    }
}

// ===== 管理員代員工請假（153） =====
function setAdminProxyLeaveError(message) {
    const el = document.getElementById('adminProxyLeaveError');
    if (el) el.textContent = message || '';
}

function setAdminProxyLeaveBusy(busy) {
    const btn = document.getElementById('adminProxyLeaveSubmit');
    if (!btn) return;
    btn.disabled = busy;
    btn.style.opacity = busy ? '0.55' : '1';
    btn.textContent = busy ? '送出中...' : '送出申請';
}

export async function openAdminProxyLeaveModal() {
    const modal = document.getElementById('adminProxyLeaveModal');
    const select = document.getElementById('adminProxyLeaveEmployee');
    if (!modal || !select) return;
    modal.style.display = 'flex';
    setAdminProxyLeaveError('');
    setAdminProxyLeaveBusy(false);

    const today = getTaiwanDate();
    document.getElementById('adminProxyLeaveStart').value = today;
    document.getElementById('adminProxyLeaveEnd').value = today;
    document.getElementById('adminProxyLeaveType').value = 'annual';
    document.getElementById('adminProxyLeavePeriod').value = 'full_day';
    document.getElementById('adminProxyLeaveStartTime').value = '';
    document.getElementById('adminProxyLeaveEndTime').value = '';
    document.getElementById('adminProxyLeaveReason').value = '';
    toggleAdminProxyLeaveTimes();

    select.disabled = true;
    select.innerHTML = '<option value="">載入中...</option>';
    try {
        const { data, error } = await sb.from('employees')
            .select('id, name, employee_number, department, is_kiosk')
            .eq('company_id', window.currentCompanyId)
            .eq('is_active', true)
            .order('department', { ascending: true })
            .order('name', { ascending: true });
        if (error) throw error;

        const employees = (data || []).filter(emp => emp.is_kiosk !== true);
        select.replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = employees.length ? '請選擇員工' : '目前沒有可代送的在職員工';
        select.appendChild(placeholder);
        employees.forEach(emp => {
            const option = document.createElement('option');
            option.value = emp.id;
            option.textContent = [emp.employee_number, emp.name, emp.department].filter(Boolean).join(' · ');
            select.appendChild(option);
        });
        select.disabled = employees.length === 0;
    } catch (err) {
        console.error(err);
        select.innerHTML = '<option value="">員工清單載入失敗</option>';
        setAdminProxyLeaveError(err?.message || '員工清單載入失敗，請稍後再試');
    }
}

export function closeAdminProxyLeaveModal() {
    const modal = document.getElementById('adminProxyLeaveModal');
    if (modal) modal.style.display = 'none';
    setAdminProxyLeaveError('');
    setAdminProxyLeaveBusy(false);
}

export function toggleAdminProxyLeaveTimes() {
    const period = document.getElementById('adminProxyLeavePeriod')?.value;
    const times = document.getElementById('adminProxyLeaveTimes');
    if (times) times.style.display = period === 'hourly' ? 'block' : 'none';
    if (period !== 'hourly') {
        const startTime = document.getElementById('adminProxyLeaveStartTime');
        const endTime = document.getElementById('adminProxyLeaveEndTime');
        if (startTime) startTime.value = '';
        if (endTime) endTime.value = '';
    }
}

export async function submitAdminProxyLeave() {
    const companyId = window.currentCompanyId;
    const employeeId = document.getElementById('adminProxyLeaveEmployee')?.value || '';
    const leaveType = document.getElementById('adminProxyLeaveType')?.value || '';
    const period = document.getElementById('adminProxyLeavePeriod')?.value || '';
    const start = document.getElementById('adminProxyLeaveStart')?.value || '';
    const end = document.getElementById('adminProxyLeaveEnd')?.value || '';
    const startTime = document.getElementById('adminProxyLeaveStartTime')?.value || '';
    const endTime = document.getElementById('adminProxyLeaveEndTime')?.value || '';
    const reason = (document.getElementById('adminProxyLeaveReason')?.value || '').trim();
    const allowedTypes = ['annual', 'sick', 'personal', 'compensatory', 'bereavement'];
    const allowedPeriods = ['full_day', 'am', 'pm', 'hourly'];

    if (!companyId || !employeeId || !allowedTypes.includes(leaveType) || !allowedPeriods.includes(period)
        || !start || !end || end < start || !reason || reason.length > 1000
        || (period !== 'full_day' && start !== end)
        || (period === 'hourly' && (!startTime || !endTime || endTime <= startTime))) {
        setAdminProxyLeaveError('請完整填寫正確的請假資料');
        return;
    }

    setAdminProxyLeaveError('');
    setAdminProxyLeaveBusy(true);
    try {
        const r = await callVerifiedAction('admin_proxy_leave', {
            company_id: companyId,
            employee_id: employeeId,
            leave_type: leaveType,
            start_date: start,
            end_date: end,
            leave_period: period,
            leave_start_time: period === 'hourly' ? startTime : null,
            leave_end_time: period === 'hourly' ? endTime : null,
            reason
        });
        setAdminProxyLeaveBusy(false);
        if (r.code === 'relogin_redirect') return;
        if (!r.ok || !r.data?.result?.success) {
            setAdminProxyLeaveError(r.message || '代送失敗，請稍後再試');
            return;
        }

        closeAdminProxyLeaveModal();
        showToast('已代送，等待審核');
        document.querySelectorAll('#leaveApprovalTabs .tab-btn').forEach((btn, index) => {
            btn.className = index === 0 ? 'tab-btn active' : 'tab-btn inactive';
        });
        loadLeaveApprovals('pending');
    } catch (err) {
        console.error(err);
        setAdminProxyLeaveBusy(false);
        setAdminProxyLeaveError(err?.message || '代送失敗，請稍後再試');
    }
}

export async function approveLeave(requestId, newStatus) {
    let rejectionReason = null;
    if (newStatus === 'rejected') {
        rejectionReason = prompt('請輸入拒絕原因（選填）：');
        if (rejectionReason === null) return;
    }
    try {
        // 119：核准人由 RPC 依 LINE 身分解析並驗證管理員權限，不再由前端傳 approver_id
        const reviewResult = await callVerifiedAction('leave_review', {
            company_id: window.currentCompanyId,
            request_id: requestId,
            status: newStatus,
            rejection_reason: newStatus === 'rejected' ? (rejectionReason || '不符合規定') : null
        });
        if (!reviewResult.ok) throw new Error(reviewResult.message || '審核失敗');
        const result = reviewResult.data?.result;
        if (!result?.success) throw new Error(result?.error || '審核失敗');

        let notifyResult = null;
        if (result.employee_id) {
            const typeMap = { annual: '特休', sick: '病假', personal: '事假', compensatory: '補休', maternity: '產假', marriage: '婚假', bereavement: '喪假' };
            const typeName = typeMap[result.leave_type] || result.leave_type;
            if (newStatus === 'approved') {
                notifyResult = await sendUserNotify(result.employee_id, `✅ 您的${typeName}申請已通過\n📅 ${result.start_date} ~ ${result.end_date}`, { category: 'leave_result' });
            } else {
                notifyResult = await sendUserNotify(result.employee_id, `❌ 您的${typeName}申請已被拒絕\n📅 ${result.start_date} ~ ${result.end_date}\n原因：${rejectionReason || '不符合規定'}`, { category: 'leave_result' });
            }
        }
        const actionText = newStatus === 'approved' ? '通過' : '拒絕';
        if (notifyResult && !notifyResult.ok) {
            showToast(`⚠️ 請假申請已${actionText}，但員工 LINE 通知失敗：${notifyResult.message || '請直接聯絡員工'}`);
        } else {
            showToast(`✅ 請假申請已${actionText}`);
        }
        writeAuditLog(newStatus === 'approved' ? 'approve' : 'reject', 'leave_requests', requestId, result?.employee_name);
        loadLeaveApprovals('pending');
    } catch (err) {
        console.error(err);
        showToast('❌ 審核失敗: ' + friendlyError(err));
    }
}

// ===== 人力管理 — 頁籤切換 =====
export function switchStaffTab(tab) {
    if (window.smHasUnsavedChanges?.()) {
        if (!confirm('您有未儲存的工時變更，確定離開？')) return;
    }
    document.querySelectorAll('.staffTabContent').forEach(el => el.style.display = 'none');
    document.querySelectorAll('.smTab').forEach(btn => {
        btn.style.background = 'transparent'; btn.style.color = '#94A3B8'; btn.style.boxShadow = 'none';
    });
    const tabMap = { shiftMode: 'tabShiftMode', shift: 'tabShift', shifts: 'tabShifts', leave: 'tabLeave', setting: 'tabSetting' };
    const tabEl = document.getElementById(tabMap[tab]);
    if (tabEl) tabEl.style.display = 'block';
    const btns = document.querySelectorAll('.smTab');
    const idx = { shiftMode: 0, shift: 1, shifts: 2, leave: 3, setting: 4 }[tab];
    if (btns[idx]) { btns[idx].style.background = '#fff'; btns[idx].style.color = '#4F46E5'; btns[idx].style.boxShadow = '0 1px 4px rgba(0,0,0,0.08)'; }
    if (tab === 'shiftMode') window.loadEmployeeShiftModes?.();
    if (tab === 'shift') window.loadShiftMgr?.();
    if (tab === 'shifts') window.loadShiftTypeList?.();
    if (tab === 'leave') loadLeaveCal();
    if (tab === 'setting') { loadMaxLeaveSetting(); loadStaffOverview(); }
}

export function clearLeaveState() {
    maxLeaveValue = 2;
    lunchManagerIds = [];
    const n = new Date(); lcYear = n.getFullYear(); lcMonth = n.getMonth();
}

// ===== 人力設定 =====
let maxLeaveValue = 2;

export function adjustMaxLeave(d) {
    maxLeaveValue = Math.max(1, Math.min(10, maxLeaveValue + d));
    document.getElementById('maxLeaveNum').textContent = maxLeaveValue;
}

export async function loadMaxLeaveSetting() {
    try {
        const { data } = await sb.from('system_settings').select('value').eq('key', 'max_concurrent_leave').eq('company_id', window.currentCompanyId).maybeSingle();
        if (data?.value?.max) maxLeaveValue = data.value.max;
    } catch (e) { }
    document.getElementById('maxLeaveNum').textContent = maxLeaveValue;
}

export async function saveMaxLeave() {
    const statusEl = document.getElementById('maxLeaveSaveStatus');
    try {
        const val = { max: maxLeaveValue };
        await saveSetting('max_concurrent_leave', val, '同時請假警告門檻');
        statusEl.style.display = 'block'; statusEl.style.color = '#059669'; statusEl.textContent = '✅ 已儲存';
        setTimeout(() => { statusEl.style.display = 'none'; }, 2000);
    } catch (e) {
        statusEl.style.display = 'block'; statusEl.style.color = '#DC2626'; statusEl.textContent = '❌ 儲存失敗';
    }
}

// ===== 排班模式設定（已停用 2026-04-14，改用員工個別 shift_mode）=====
// 保留 export 避免 import 報錯，函數為空操作
export async function loadSchedulingMode() { }
export function selectSchedulingMode() { }
export function setFixedPreset() { }
export function applySchedulingModeUI() { }
export function applyShiftTabMode() { }
export async function saveSchedulingMode() { }

// ===== 便當管理員設定 =====
let lunchManagerIds = [];

export async function loadLunchManagers() {
    try {
        const { data } = await sb.from('system_settings').select('value').eq('key', 'lunch_managers').eq('company_id', window.currentCompanyId).maybeSingle();
        lunchManagerIds = data?.value?.employee_ids || [];
    } catch (e) { lunchManagerIds = []; }
    const sel = document.getElementById('lunchMgrSelect');
    if (!sel) return;
    try {
        const { data: emps } = await sb.from('employees').select('id, name, employee_number').eq('company_id', window.currentCompanyId).eq('is_active', true).order('name');
        sel.innerHTML = '<option value="">-- 選擇員工 --</option>';
        (emps || []).forEach(e => {
            if (!lunchManagerIds.includes(e.id)) {
                sel.innerHTML += `<option value="${e.id}">${escapeHTML(e.name)}（${escapeHTML(e.employee_number)}）</option>`;
            }
        });
    } catch (e) { }
    renderLunchManagerList();
}

function renderLunchManagerList() {
    const el = document.getElementById('lunchMgrList');
    if (!el) return;
    if (lunchManagerIds.length === 0) {
        el.innerHTML = '<p style="text-align:center;color:#94A3B8;font-size:12px;">尚未指定便當管理員</p>';
        return;
    }
    sb.from('employees').select('id, name, employee_number')
        .eq('company_id', window.currentCompanyId).in('id', lunchManagerIds).then(({ data }) => {
        if (!data || data.length === 0) { el.innerHTML = '<p style="color:#94A3B8;">無資料</p>'; return; }
        el.innerHTML = data.map(e => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #F1F5F9;">
                <span>🍱 ${escapeHTML(e.name)}（${escapeHTML(e.employee_number)}）</span>
                <button onclick="removeLunchManager('${e.id}')" style="font-size:12px;padding:4px 10px;border:1px solid #FCA5A5;border-radius:8px;background:#FEF2F2;color:#DC2626;cursor:pointer;">移除</button>
            </div>
        `).join('');
    });
}

export async function addLunchManager() {
    const sel = document.getElementById('lunchMgrSelect');
    if (!sel?.value) return showToast('請選擇員工');
    lunchManagerIds.push(sel.value);
    await saveLunchManagers();
    loadLunchManagers();
}

export async function removeLunchManager(empId) {
    lunchManagerIds = lunchManagerIds.filter(id => id !== empId);
    await saveLunchManagers();
    loadLunchManagers();
}

async function saveLunchManagers() {
    try {
        await saveSetting('lunch_managers', { employee_ids: lunchManagerIds }, '便當管理員名單');
        showToast('✅ 便當管理員已更新');
    } catch (e) { showToast('❌ 儲存失敗'); }
}

// ===== 訂餐截止時間設定 =====
export async function saveLunchDeadline() {
    const time = document.getElementById('lunchDeadlineTime').value;
    if (!time) return showToast('請選擇時間');
    try {
        await saveSetting('lunch_deadline', time, '訂餐截止時間');
    } catch (e) {
        return showToast('❌ 儲存失敗：' + (e?.message || ''));
    }
    showToast('✅ 截止時間已儲存：' + time);
}

export async function loadLunchDeadline() {
    const val = getCachedSetting('lunch_deadline');
    if (val) {
        const el = document.getElementById('lunchDeadlineTime');
        if (el) el.value = val;
    }
}

// ===== 考勤設定 =====
export async function saveAttendanceSettings() {
    const weekdayStart = document.getElementById('defaultWeekdayWorkStart').value;
    const weekdayEnd = document.getElementById('defaultWeekdayWorkEnd').value;
    const weekendStart = document.getElementById('defaultWeekendWorkStart').value;
    const weekendEnd = document.getElementById('defaultWeekendWorkEnd').value;
    const earlyThreshold = document.getElementById('earlyLeaveThreshold').value;
    const checkoutLimit = document.getElementById('checkoutTimeLimitHours').value;
    if (!weekdayStart) return showToast('\u8acb\u8a2d\u5b9a\u5e73\u65e5\u9810\u8a2d\u4e0a\u73ed\u6642\u9593');
    if (!weekdayEnd) return showToast('\u8acb\u8a2d\u5b9a\u5e73\u65e5\u9810\u8a2d\u4e0b\u73ed\u6642\u9593');
    if (!weekendStart) return showToast('\u8acb\u8a2d\u5b9a\u516d\u65e5\u9810\u8a2d\u4e0a\u73ed\u6642\u9593');
    if (!weekendEnd) return showToast('\u8acb\u8a2d\u5b9a\u516d\u65e5\u9810\u8a2d\u4e0b\u73ed\u6642\u9593');
    try {
        await saveSettings([
            { key: 'default_work_start', value: weekdayStart, description: '\u9810\u8a2d\u4e0a\u73ed\u6642\u9593\uff08\u5e73\u65e5 fallback\uff09' },
            { key: 'default_work_end', value: weekdayEnd, description: '\u9810\u8a2d\u4e0b\u73ed\u6642\u9593\uff08\u5e73\u65e5 fallback\uff09' },
            { key: 'default_weekday_work_start', value: weekdayStart, description: '\u5e73\u65e5\u9810\u8a2d\u4e0a\u73ed\u6642\u9593' },
            { key: 'default_weekday_work_end', value: weekdayEnd, description: '\u5e73\u65e5\u9810\u8a2d\u4e0b\u73ed\u6642\u9593' },
            { key: 'default_weekend_work_start', value: weekendStart, description: '\u516d\u65e5\u9810\u8a2d\u4e0a\u73ed\u6642\u9593' },
            { key: 'default_weekend_work_end', value: weekendEnd, description: '\u516d\u65e5\u9810\u8a2d\u4e0b\u73ed\u6642\u9593' },
            { key: 'late_threshold_minutes', value: 9999, description: '\u66ab\u4e0d\u6a19\u8a18\u9072\u5230' },
            { key: 'early_leave_threshold_minutes', value: parseInt(earlyThreshold) || 0, description: '\u65e9\u9000\u5bb9\u5fcd\u5206\u9418' },
            { key: 'checkout_time_limit_hours', value: parseFloat(checkoutLimit) || 4, description: '\u4e0b\u73ed\u6253\u5361\u5ef6\u5f8c\u4e0a\u9650\uff08\u5c0f\u6642\uff09' },
        ]);
    } catch (e) {
        return showToast('❌ 考勤設定儲存失敗：' + (e?.message || ''));
    }
    showToast('\u8003\u52e4\u8a2d\u5b9a\u5df2\u5132\u5b58');
}

export async function loadAttendanceSettings() {
    const weekdayStart = getCachedSetting('default_weekday_work_start') || getCachedSetting('default_work_start');
    const weekdayEnd = getCachedSetting('default_weekday_work_end') || getCachedSetting('default_work_end');
    const weekendStart = getCachedSetting('default_weekend_work_start') || weekdayStart;
    const weekendEnd = getCachedSetting('default_weekend_work_end') || weekdayEnd;
    const earlyThreshold = getCachedSetting('early_leave_threshold_minutes');
    const checkoutLimit = getCachedSetting('checkout_time_limit_hours');
    const el1 = document.getElementById('defaultWeekdayWorkStart');
    const el3 = document.getElementById('defaultWeekdayWorkEnd');
    const el4 = document.getElementById('earlyLeaveThreshold');
    const el5 = document.getElementById('defaultWeekendWorkStart');
    const el6 = document.getElementById('defaultWeekendWorkEnd');
    const el7 = document.getElementById('checkoutTimeLimitHours');
    if (weekdayStart && el1) el1.value = weekdayStart;
    if (weekdayEnd && el3) el3.value = weekdayEnd;
    if (earlyThreshold !== null && earlyThreshold !== undefined && el4) el4.value = earlyThreshold;
    if (weekendStart && el5) el5.value = weekendStart;
    if (weekendEnd && el6) el6.value = weekendEnd;
    if (checkoutLimit !== null && checkoutLimit !== undefined && el7) el7.value = checkoutLimit;
}

let adminLunchTodayStatusByEmployee = new Map();

function adminLunchStatusLabel(order) {
    if (!order) return '未選';
    if (order.status === 'cancelled') return '不訂';
    if (order.status === 'ordered') return order.is_vegetarian ? '素' : '葷';
    return '未選';
}

function setAdminLunchTodayError(message) {
    const el = document.getElementById('adminLunchTodayError');
    if (el) el.textContent = message || '';
}

function setAdminLunchTodayBusy(busy) {
    document.querySelectorAll('[data-admin-lunch-choice]').forEach(btn => {
        btn.disabled = busy;
        btn.style.opacity = busy ? '0.55' : '1';
    });
}

export async function loadAdminLunchStats() {
    const el = document.getElementById('adminLunchStats');
    if (!el) return false;
    const todayStr = getTaiwanDate(0);
    try {
        const { data, error } = await sb.from('lunch_orders')
            .select('id, employee_id, is_vegetarian, status, employees!inner(company_id)')
            .eq('employees.company_id', window.currentCompanyId)
            .eq('order_date', todayStr);
        if (error) throw error;
        adminLunchTodayStatusByEmployee = new Map((data || []).map(order => [order.employee_id, adminLunchStatusLabel(order)]));
        const orders = (data || []).filter(o => o.status === 'ordered');
        const veg = orders.filter(o => o.is_vegetarian).length;
        const regular = orders.filter(o => !o.is_vegetarian).length;
        const cancelled = (data || []).filter(o => o.status === 'cancelled').length;
        el.innerHTML = `
            <div style="display:flex;gap:8px;">
                <div style="flex:1;text-align:center;padding:12px;background:#ECFDF5;border-radius:10px;">
                    <div style="font-size:22px;font-weight:900;color:#059669;">${orders.length}</div>
                    <div style="font-size:11px;font-weight:600;color:#059669;">已訂購</div>
                </div>
                <div style="flex:1;text-align:center;padding:12px;background:#EFF6FF;border-radius:10px;">
                    <div style="font-size:22px;font-weight:900;color:#2563EB;">${regular}</div>
                    <div style="font-size:11px;font-weight:600;color:#2563EB;">🍖 葷食</div>
                </div>
                <div style="flex:1;text-align:center;padding:12px;background:#F5F3FF;border-radius:10px;">
                    <div style="font-size:22px;font-weight:900;color:#7C3AED;">${veg}</div>
                    <div style="font-size:11px;font-weight:600;color:#7C3AED;">🥗 素食</div>
                </div>
                <div style="flex:1;text-align:center;padding:12px;background:#FEF2F2;border-radius:10px;">
                    <div style="font-size:22px;font-weight:900;color:#DC2626;">${cancelled}</div>
                    <div style="font-size:11px;font-weight:600;color:#DC2626;">🚫 不訂</div>
                </div>
            </div>`;
        return true;
    } catch (e) {
        console.error(e);
        adminLunchTodayStatusByEmployee = new Map();
        el.innerHTML = '<p style="color:#94A3B8;">載入失敗</p>';
        return false;
    }
}

export async function openAdminLunchTodayModal() {
    const modal = document.getElementById('adminLunchTodayModal');
    const select = document.getElementById('adminLunchTodayEmployee');
    if (!modal || !select) return;
    modal.style.display = 'flex';
    setAdminLunchTodayError('');
    setAdminLunchTodayBusy(false);
    select.disabled = true;
    select.innerHTML = '<option value="">載入中...</option>';

    try {
        if (!window.currentCompanyId) throw new Error('目前沒有公司資料');
        const statsLoaded = await loadAdminLunchStats();
        if (!statsLoaded) throw new Error('今日便當狀態載入失敗');

        const { data, error } = await sb.from('employees')
            .select('id, name, employee_number, department, is_kiosk')
            .eq('company_id', window.currentCompanyId)
            .eq('is_active', true)
            .order('department', { ascending: true })
            .order('name', { ascending: true });
        if (error) throw error;

        const employees = (data || []).filter(emp => emp.is_kiosk !== true);
        select.replaceChildren();
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = employees.length ? '請選擇員工' : '目前沒有可補訂的在職員工';
        select.appendChild(placeholder);
        employees.forEach(emp => {
            const option = document.createElement('option');
            option.value = emp.id;
            option.dataset.employeeName = emp.name || '員工';
            const employeeText = [emp.employee_number, emp.name, emp.department].filter(Boolean).join(' · ');
            option.textContent = `${employeeText}（${adminLunchTodayStatusByEmployee.get(emp.id) || '未選'}）`;
            select.appendChild(option);
        });
        select.disabled = employees.length === 0;
    } catch (err) {
        console.error(err);
        select.innerHTML = '<option value="">員工清單載入失敗</option>';
        setAdminLunchTodayError(err?.message || '員工清單載入失敗，請稍後再試');
    }
}

export function closeAdminLunchTodayModal() {
    const modal = document.getElementById('adminLunchTodayModal');
    if (modal) modal.style.display = 'none';
    setAdminLunchTodayError('');
    setAdminLunchTodayBusy(false);
}

export async function submitAdminLunchToday(choice) {
    const companyId = window.currentCompanyId;
    const select = document.getElementById('adminLunchTodayEmployee');
    const employeeId = select?.value || '';
    const labels = { regular: '葷食', vegetarian: '素食', none: '不訂' };
    if (!companyId || !employeeId) {
        setAdminLunchTodayError('請先選擇員工');
        return;
    }
    if (!Object.prototype.hasOwnProperty.call(labels, choice)) {
        setAdminLunchTodayError('便當選項不正確');
        return;
    }

    const employeeName = select.selectedOptions?.[0]?.dataset.employeeName || '員工';
    setAdminLunchTodayError('');
    setAdminLunchTodayBusy(true);
    try {
        const r = await callVerifiedAction('admin_lunch_today', {
            company_id: companyId,
            employee_id: employeeId,
            choice
        });
        setAdminLunchTodayBusy(false);
        if (r.code === 'relogin_redirect') return;
        if (!r.ok || !r.data?.result?.success) {
            setAdminLunchTodayError(r.message || '補訂失敗，請稍後再試');
            return;
        }

        closeAdminLunchTodayModal();
        showToast(`已幫 ${employeeName} 補訂：${labels[choice]}`);
        await loadAdminLunchStats();
    } catch (err) {
        console.error(err);
        setAdminLunchTodayBusy(false);
        setAdminLunchTodayError(err?.message || '補訂失敗，請稍後再試');
    }
}

export async function loadStaffOverview() {
    const el = document.getElementById('staffOverview');
    if (!el) return;
    try {
        const { data: emps } = await sb.from('employees').select('id, is_active').eq('company_id', window.currentCompanyId).eq('is_active', true);
        const total = emps?.length || 0;
        if (total === 0) {
            el.innerHTML = `
                <div style="text-align:center;padding:12px;">
                    <div style="font-size:14px;font-weight:700;color:#64748B;margin-bottom:8px;">目前沒有在職員工</div>
                    <button onclick="showPage('employeePage')" style="padding:10px 20px;border:none;border-radius:8px;background:#4F46E5;color:#fff;font-weight:700;font-size:13px;cursor:pointer;">👉 前往新增員工</button>
                </div>`;
            return;
        }
        const todayStr = getTaiwanDate();
        const { data: todayLeaves, error: leaveError } = await callVerifiedRpc('get_company_leave_requests', {
            p_line_user_id: window.currentAdminEmployee?.line_user_id || liffProfile?.userId || null,
            p_company_id: window.currentCompanyId,
            p_from: todayStr,
            p_to: todayStr,
            p_statuses: ['approved', 'pending'],
            p_employee_id: null,
            p_limit: 1000
        });
        if (leaveError) throw leaveError;
        const onLeave = todayLeaves?.length || 0;
        el.innerHTML = `
            <div style="display:flex;gap:8px;margin-bottom:8px;">
                <span style="padding:6px 12px;background:#ECFDF5;border-radius:8px;font-weight:700;color:#059669;">👥 在職 ${total} 人</span>
                <span style="padding:6px 12px;background:#FFF7ED;border-radius:8px;font-weight:700;color:#EA580C;">🏖️ 今日請假 ${onLeave} 人</span>
                <span style="padding:6px 12px;background:#EFF6FF;border-radius:8px;font-weight:700;color:#2563EB;">💪 今日可用 ${total - onLeave} 人</span>
            </div>
            <div style="font-size:12px;color:#94A3B8;">目前警告門檻：同時請假超過 <b style="color:#DC2626;">${maxLeaveValue}</b> 人時提醒主管</div>`;
    } catch (e) { el.textContent = '載入失敗'; }
}

// ===== 休假月表 =====
let lcYear, lcMonth;
(function () { const n = new Date(); lcYear = n.getFullYear(); lcMonth = n.getMonth(); })();

export function changeLeaveCal(d) {
    lcMonth += d;
    if (lcMonth < 0) { lcMonth = 11; lcYear--; }
    if (lcMonth > 11) { lcMonth = 0; lcYear++; }
    loadLeaveCal();
}
export function resetLeaveCal() {
    const n = new Date(); lcYear = n.getFullYear(); lcMonth = n.getMonth();
    loadLeaveCal();
}

export async function loadLeaveCal() {
    document.getElementById('lcMonthLabel').textContent = `${lcYear}年 ${lcMonth + 1}月`;
    document.getElementById('lcBody').innerHTML = '<tr><td colspan="32" style="text-align:center;padding:30px;color:#94A3B8;font-size:13px;">⏳ 載入中...</td></tr>';
    document.getElementById('lcHead').innerHTML = '';
    const dim = new Date(lcYear, lcMonth + 1, 0).getDate();
    const ms = `${lcYear}-${String(lcMonth + 1).padStart(2, '0')}-01`;
    const me = `${lcYear}-${String(lcMonth + 1).padStart(2, '0')}-${dim}`;

    let maxC = maxLeaveValue || 2;
    try {
        const { data: s } = await sb.from('system_settings').select('value').eq('key', 'max_concurrent_leave').eq('company_id', window.currentCompanyId).maybeSingle();
        if (s?.value?.max) maxC = s.value.max;
    } catch (e) { }
    document.getElementById('lcMax').textContent = maxC;

    let employees = [], leaves = [];
    try {
        const { data: emps } = await sb.from('employees').select('id, name, department').eq('company_id', window.currentCompanyId).eq('is_active', true).order('department').order('name');
        employees = emps || [];
        const { data: lvs, error: leaveError } = await callVerifiedRpc('get_company_leave_requests', {
            p_line_user_id: window.currentAdminEmployee?.line_user_id || liffProfile?.userId || null,
            p_company_id: window.currentCompanyId,
            p_from: ms,
            p_to: me,
            p_statuses: ['approved', 'pending'],
            p_employee_id: null,
            p_limit: 1000
        });
        if (leaveError) throw leaveError;
        leaves = lvs || [];
    } catch (e) { console.error(e); }

    if (employees.length === 0) {
        document.getElementById('lcHead').innerHTML = '';
        document.getElementById('lcBody').innerHTML = `<tr><td style="text-align:center;padding:40px 20px;">
            <div style="font-size:48px;margin-bottom:12px;">👥</div>
            <div style="font-size:14px;font-weight:800;color:#0F172A;">尚無員工資料</div>
            <div style="font-size:12px;color:#94A3B8;margin-top:6px;">請先到「員工管理」新增員工</div>
        </td></tr>`;
        document.getElementById('lcTotal').textContent = '0';
        document.getElementById('lcAvail').textContent = '0';
        document.getElementById('lcOverWarn').style.display = 'none';
        return;
    }

    const wd = ['日', '一', '二', '三', '四', '五', '六'];
    const dayCount = {};
    for (let d = 1; d <= dim; d++) {
        const ds = `${lcYear}-${String(lcMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        dayCount[ds] = 0;
        leaves.forEach(l => { if (ds >= l.start_date && ds <= (l.end_date || l.start_date)) dayCount[ds]++; });
    }

    let headHtml = '<tr><th style="position:sticky;left:0;background:#fff;z-index:2;padding:6px 8px;min-width:60px;text-align:left;border-bottom:2px solid #E5E7EB;font-size:11px;">姓名</th>';
    for (let d = 1; d <= dim; d++) {
        const dt = new Date(lcYear, lcMonth, d);
        const isW = dt.getDay() === 0 || dt.getDay() === 6;
        const ds = `${lcYear}-${String(lcMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const over = dayCount[ds] > maxC && !isW;
        const bg = over ? '#FEE2E2' : isW ? '#F1F5F9' : '#fff';
        headHtml += `<th style="padding:4px 2px;min-width:28px;text-align:center;border-bottom:2px solid ${over ? '#FCA5A5' : '#E5E7EB'};background:${bg};font-size:10px;">
            <div style="${over ? 'color:#DC2626;font-weight:900;' : ''}">${d}</div><div style="color:#94A3B8;font-size:9px;">${wd[dt.getDay()]}</div>
            ${over ? '<div style="font-size:8px;color:#DC2626;font-weight:900;">警</div>' : ''}
        </th>`;
    }
    headHtml += '</tr>';
    document.getElementById('lcHead').innerHTML = headHtml;

    const typeColor = { annual: '#DBEAFE', sick: '#FEE2E2', personal: '#FEF3C7', compensatory: '#E0E7FF' };
    const typeEmoji = { annual: '🏖', sick: '🤒', personal: '📋', compensatory: '💤' };
    let totalLeaves = 0;
    const todayStr = getTaiwanDate();
    let todayAvail = employees.length;
    let overDays = [];

    let bodyHtml = '';
    employees.forEach(emp => {
        const empLeaves = leaves.filter(l => l.employee_id === emp.id);
        bodyHtml += `<tr><td style="position:sticky;left:0;background:#fff;z-index:1;padding:6px 8px;font-weight:700;font-size:11px;white-space:nowrap;border-bottom:1px solid #F1F5F9;">${emp.name}</td>`;
        for (let d = 1; d <= dim; d++) {
            const ds = `${lcYear}-${String(lcMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const dt = new Date(lcYear, lcMonth, d);
            const isW = dt.getDay() === 0 || dt.getDay() === 6;
            const lv = empLeaves.find(l => ds >= l.start_date && ds <= (l.end_date || l.start_date));
            const over = dayCount[ds] > maxC && !isW;
            if (lv) {
                totalLeaves++;
                if (ds === todayStr) todayAvail--;
                const bg = over ? '#FCA5A5' : (typeColor[lv.leave_type] || '#F1F5F9');
                const emoji = typeEmoji[lv.leave_type] || '📝';
                const pending = lv.status === 'pending' ? 'opacity:0.6;' : '';
                const periodLabel = leavePeriodLabel(lv.leave_period);
                bodyHtml += `<td style="text-align:center;background:${bg};border-bottom:1px solid #F1F5F9;${pending}font-size:10px;cursor:default;" title="${emp.name} ${lv.leave_type} ${periodLabel} ${window.getHourlyLeaveDays?.(lv) ?? (lv.days || 1)}天${lv.status === 'pending' ? ' (待審)' : ''}${over ? ' ⚠超過警告門檻' : ''}">${emoji}${lv.leave_period && lv.leave_period !== 'full_day' ? '<span style="font-size:9px;">半</span>' : ''}</td>`;
            } else if (isW) {
                bodyHtml += `<td style="background:#F8FAFC;border-bottom:1px solid #F1F5F9;"></td>`;
            } else {
                bodyHtml += `<td style="border-bottom:1px solid #F1F5F9;"></td>`;
            }
        }
        bodyHtml += '</tr>';
    });

    bodyHtml += '<tr style="background:#F8FAFC;"><td style="position:sticky;left:0;background:#F8FAFC;z-index:1;padding:6px 8px;font-weight:700;font-size:10px;color:#64748B;">請假數</td>';
    for (let d = 1; d <= dim; d++) {
        const ds = `${lcYear}-${String(lcMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const dt = new Date(lcYear, lcMonth, d);
        const isW = dt.getDay() === 0 || dt.getDay() === 6;
        const cnt = dayCount[ds] || 0;
        const over = cnt > maxC && !isW;
        if (over && !isW) overDays.push(`${lcMonth + 1}/${d}`);
        bodyHtml += `<td style="text-align:center;font-size:10px;font-weight:900;color:${over ? '#DC2626' : cnt > 0 ? '#EA580C' : '#CBD5E1'};border-bottom:1px solid #F1F5F9;background:${over ? '#FEF2F2' : '#F8FAFC'};">${cnt || '-'}</td>`;
    }
    bodyHtml += '</tr>';

    document.getElementById('lcBody').innerHTML = bodyHtml;
    document.getElementById('lcTotal').textContent = totalLeaves;
    document.getElementById('lcAvail').textContent = Math.max(0, todayAvail);

    const warnEl = document.getElementById('lcOverWarn');
    if (overDays.length > 0) {
        warnEl.style.display = 'block';
        warnEl.innerHTML = `⚠️ 以下日期已超過同時請假警告門檻（${maxC}人）：<br><b>${overDays.join('、')}</b><br><span style="font-size:11px;opacity:0.85;">員工仍可送出申請，請主管審核當日人力後決定</span>`;
    } else {
        warnEl.style.display = 'none';
    }
}
