// ============================================================
// modules/settings.js — 功能管理、公告、客戶、外勤審核、公司、業務目標
// 依賴 common.js 全域: sb, showToast, escapeHTML, friendlyError,
//   writeAuditLog, sendAdminNotify, getGPS, getTaiwanDate,
//   invalidateSettingsCache, fmtDate, saveLineMessagingConfig, callVerifiedAction, saveSettings
// ============================================================

// 產業別模板（common.js getFeatureVisibility 使用）
export const INDUSTRY_TEMPLATES = {
    general:       { label: '一般公司', features: { leave: true, attendance: true, schedule: true, salary: true, lunch: false, fieldwork: false, sales_target: false, store_ordering: false, qr_order: false, kds: false, booking: false, booking_service: false, member: false, requests: true } },
    manufacturing: { label: '製造業',   features: { leave: true, attendance: true, schedule: true, salary: true, lunch: true, fieldwork: true, sales_target: true, store_ordering: false, qr_order: false, kds: false, booking: false, booking_service: false, member: false, requests: true } },
    restaurant:    { label: '餐飲業',   features: { leave: true, attendance: true, schedule: true, salary: false, lunch: true, fieldwork: false, sales_target: false, store_ordering: true, qr_order: true, kds: true, booking: true, booking_service: false, member: true, requests: true } },
    service:       { label: '服務業',   features: { leave: true, attendance: true, schedule: true, salary: true, lunch: false, fieldwork: false, sales_target: false, store_ordering: false, qr_order: false, kds: false, booking: false, booking_service: true, member: true, requests: true } },
    clinic:        { label: '診所/醫療', features: { leave: true, attendance: true, schedule: true, salary: true, lunch: false, fieldwork: false, sales_target: false, store_ordering: false, qr_order: false, kds: false, booking: false, booking_service: true, member: false, requests: true } },
    retail:        { label: '零售業',   features: { leave: true, attendance: true, schedule: true, salary: true, lunch: false, fieldwork: false, sales_target: false, store_ordering: true, qr_order: true, kds: false, booking: false, booking_service: false, member: true, requests: true } }
};

// ===== Tab 切換 =====
export function switchSysTab(tab, btn) {
    // 隱藏所有 tab 內容
    document.querySelectorAll('.sysTabContent').forEach(el => el.style.display = 'none');
    // 重設所有按鈕樣式
    document.querySelectorAll('.sysTab').forEach(b => {
        b.style.background = 'transparent';
        b.style.color = '#94A3B8';
        b.style.boxShadow = 'none';
    });
    // 顯示選中的 tab
    document.getElementById(`sysTab${tab.charAt(0).toUpperCase() + tab.slice(1)}`).style.display = 'block';
    // 高亮按鈕
    if (btn) {
        btn.style.background = '#fff';
        btn.style.color = '#4F46E5';
        btn.style.boxShadow = '0 1px 4px rgba(0,0,0,0.08)';
    }
    // 載入對應資料
    if (tab === 'setting') { loadNotifyToken(); loadLinePushPolicy(); loadReportTokens(); }
    if (tab === 'audit') loadAuditLogs();
}

// ===== LINE Messaging API 推播設定 =====
// 126／127：token 不再回到瀏覽器。設定頁只顯示「已設定（末 4 碼）」與群組 ID；
// 儲存時 token 欄位留空 = 沿用目前的 token（只改群組 ID）。
export async function loadNotifyToken() {
    const tokenEl = document.getElementById('lineChannelToken');
    const groupEl = document.getElementById('lineGroupId');
    if (tokenEl) { tokenEl.value = ''; tokenEl.placeholder = '貼上 Channel Access Token'; }
    const companyId = window.currentCompanyId;
    if (!companyId) return;
    try {
        // 經 Edge Function 驗 LIFF 身分後讀（get_line_messaging_config 只給 service role）
        const result = await callVerifiedAction('get_line_config', { company_id: companyId });
        if (!result.ok) return;
        const data = result.data;
        if (tokenEl) {
            tokenEl.dataset.configured = data.has_token ? '1' : '';
            tokenEl.placeholder = data.has_token
                ? `已設定（${data.token_hint || '已設定'}）— 留空＝沿用，貼上新值＝更換`
                : '貼上 Channel Access Token';
        }
        if (groupEl && data.group_id) groupEl.value = data.group_id;
    } catch (e) { /* 讀不到就顯示空白表單 */ }
}

export async function saveNotifyToken() {
    const tokenEl = document.getElementById('lineChannelToken');
    const token = tokenEl?.value?.trim() || '';
    const groupId = document.getElementById('lineGroupId')?.value?.trim();
    if (!token && tokenEl?.dataset?.configured !== '1') return showToast('❌ 請輸入 Channel Access Token');
    if (!groupId) return showToast('❌ 請輸入 Group ID');
    const status = document.getElementById('notifyStatus');
    const result = await saveLineMessagingConfig(token, groupId);
    if (!result.ok) {
        showToast('❌ 儲存失敗：' + (result.message || ''));
        if (status) { status.style.display = 'block'; status.style.color = '#DC2626'; status.textContent = '❌ ' + (result.message || '儲存失敗'); }
        return;
    }
    if (tokenEl) tokenEl.value = '';
    showToast('✅ 設定已儲存');
    if (status) { status.style.display = 'block'; status.style.color = '#059669'; status.textContent = '✅ 已儲存'; }
    await loadNotifyToken();
}

export async function testNotify() {
    const status = document.getElementById('notifyStatus');
    if (status) { status.style.display = 'block'; status.style.color = '#6D28D9'; status.textContent = '⏳ 發送測試...'; }
    try {
        const result = await sendAdminNotify('🔔 HR 系統推播測試\n如果您收到此訊息，表示 LINE Messaging API 設定成功！', { category: 'test', priority: 'high' });
        if (!result?.ok) {
            const message = result?.message || 'LINE 推播未送達，請檢查設定';
            showToast('❌ 推播失敗：' + message);
            if (status) { status.style.color = '#DC2626'; status.textContent = '❌ ' + message; }
            return;
        }
        showToast('✅ 測試推播已發送');
        if (status) { status.style.color = '#059669'; status.textContent = '✅ 推播成功！請查看 LINE 群組'; }
    } catch(e) {
        showToast('❌ 推播失敗：LINE 通知發生未預期錯誤');
        if (status) { status.style.color = '#DC2626'; status.textContent = '❌ LINE 通知發生未預期錯誤，請稍後重試'; }
    }
}


// ===== LINE 推播省額度設定（migration 125；免費方案 200 則/月，群組推播按人數計費）=====
const LINE_ROUTE_CATEGORIES = ['leave', 'makeup', 'gps_review', 'overtime', 'shift_swap', 'request'];

export async function loadLinePushPolicy() {
    const box = document.getElementById('linePushPolicy');
    if (!box) return;
    const routes = getCachedSetting('line_admin_notify_routes') || {};
    const firstRoute = LINE_ROUTE_CATEGORIES.map(c => routes[c]).find(Boolean) || 'digest';
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setVal('lineAdminRoute', firstRoute);
    setVal('lineSummaryTarget', getCachedSetting('line_daily_summary_target') || 'group');
    setVal('lineGroupMembers', getCachedSetting('line_admin_group_member_count') ?? 4);
    setVal('lineMonthlyBudget', getCachedSetting('line_monthly_budget') ?? 180);

    const sel = document.getElementById('lineApproverId');
    if (!sel || !window.currentCompanyId) return;
    try {
        const { data, error } = await sb.from('employees')
            .select('id, name, role')
            .eq('company_id', window.currentCompanyId)
            .eq('is_active', true)
            .in('role', ['admin', 'manager'])
            .order('name');
        if (error) throw error;
        const current = getCachedSetting('line_admin_approver_employee_id') || '';
        sel.innerHTML = '<option value="">（未指定）</option>' + (data || []).map(e =>
            `<option value="${escapeHTML(e.id)}"${e.id === current ? ' selected' : ''}>${escapeHTML(e.name)}</option>`).join('');
    } catch (e) {
        sel.innerHTML = '<option value="">（讀取主管名單失敗）</option>';
    }
}

export async function saveLinePushPolicy() {
    const route = document.getElementById('lineAdminRoute')?.value || 'digest';
    const target = document.getElementById('lineSummaryTarget')?.value || 'group';
    const approver = document.getElementById('lineApproverId')?.value || '';
    const members = parseInt(document.getElementById('lineGroupMembers')?.value, 10);
    const budget = parseInt(document.getElementById('lineMonthlyBudget')?.value, 10);
    if ((route === 'approver' || target === 'approver') && !approver) {
        return showToast('❌ 選了「私訊審核人」請先指定審核人');
    }
    if (!Number.isFinite(members) || members < 1 || members > 500) return showToast('❌ 群組人數請填 1–500');
    if (!Number.isFinite(budget) || budget < 0 || budget > 100000) return showToast('❌ 月預算請填 0 以上的整數');
    try {
        const routes = {};
        LINE_ROUTE_CATEGORIES.forEach(c => { routes[c] = route; });
        await saveSettings([
            { key: 'line_admin_notify_routes', value: routes, description: 'LINE 主管逐筆通知路由（digest/approver/group/off）' },
            { key: 'line_daily_summary_target', value: target, description: 'LINE 每日主管彙總收件（group/approver/off）' },
            { key: 'line_admin_approver_employee_id', value: approver || null, description: 'LINE 指定審核人 employees.id' },
            { key: 'line_admin_group_member_count', value: members, description: 'LINE 主管群組人數（群組推播按人數計費）' },
            { key: 'line_monthly_budget', value: budget, description: 'LINE 一般訊息月預算（估計則數）' },
        ]);
        // saveSetting 不回報寫入錯誤（例如權限被擋）；存完重讀快取確認真的寫進去
        const saved = getCachedSetting('line_admin_notify_routes') || {};
        if (saved.leave !== route || (getCachedSetting('line_daily_summary_target') || 'group') !== target
            || Number(getCachedSetting('line_monthly_budget')) !== budget) {
            return showToast('❌ 儲存後讀回的值不一致，可能沒有權限；請重新整理再試');
        }
        showToast('✅ LINE 省額度設定已儲存');
    } catch (e) {
        showToast('❌ 儲存失敗');
    }
}

// ===== 會計查看連結（migration 173；唯讀、明文 token 只顯示一次） =====
function canManageReportTokens() {
    return !!window.isPlatformAdmin || window.currentAdminEmployee?.role === 'admin';
}

function reportDateTime(value) {
    if (!value) return '尚未使用';
    return new Date(value).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
    });
}

export async function loadReportTokens() {
    const section = document.getElementById('reportAccessSection');
    const list = document.getElementById('reportAccessList');
    if (!section || !list) return;
    if (!canManageReportTokens() || !window.currentCompanyId) {
        section.style.display = 'none';
        return;
    }
    section.style.display = 'block';
    list.textContent = '載入中...';
    const result = await callVerifiedAction('report_token_list', { company_id: window.currentCompanyId });
    if (!result.ok) {
        list.innerHTML = '<span style="color:#DC2626;">載入失敗：' + escapeHTML(result.message || '服務暫時無法使用') + '</span>';
        return;
    }
    const rows = Array.isArray(result.data?.result) ? result.data.result : [];
    if (rows.length === 0) {
        list.innerHTML = '<div style="padding:12px;text-align:center;background:#F8FAFC;border-radius:10px;">尚未建立查看連結</div>';
        return;
    }
    list.innerHTML = rows.map(row => {
        const active = row.is_active === true;
        const state = row.revoked_at ? '已撤銷' : (active ? '使用中' : '已到期');
        const color = active ? '#059669' : '#94A3B8';
        return '<div style="padding:12px 0;border-top:1px solid #E2E8F0;display:flex;justify-content:space-between;gap:10px;align-items:flex-start;">' +
            '<div><div style="font-weight:800;color:#0F172A;">' + escapeHTML(row.label || '') +
            ' <span style="font-size:10px;color:' + color + ';">' + state + '</span></div>' +
            '<div style="margin-top:4px;line-height:1.65;">到期：' + escapeHTML(reportDateTime(row.expires_at)) +
            '<br>最後使用：' + escapeHTML(reportDateTime(row.last_used_at)) + '｜使用 ' + Number(row.use_count || 0) + ' 次</div></div>' +
            (active ? '<button class="btn btn-secondary" onclick="revokeReportToken(\'' + escapeHTML(row.id) + '\',\'' + escapeHTML(row.label || '') + '\')" style="width:auto;color:#DC2626;white-space:nowrap;">撤銷</button>' : '') +
            '</div>';
    }).join('');
}

export async function createReportToken() {
    const label = document.getElementById('reportAccessLabel')?.value?.trim() || '';
    const expiresDays = Number(document.getElementById('reportAccessDays')?.value);
    if (!label) return showToast('❌ 請填寫連結名稱');
    if (!Number.isInteger(expiresDays) || expiresDays < 7 || expiresDays > 365) return showToast('❌ 有效天數請填 7–365');
    const button = document.getElementById('reportAccessCreateBtn');
    if (button) { button.disabled = true; button.textContent = '產生中...'; }
    try {
        const result = await callVerifiedAction('report_token_create', {
            company_id: window.currentCompanyId, label, expires_days: expiresDays
        });
        const token = result.data?.result?.report_token;
        if (!result.ok || !token) throw new Error(result.message || '產生失敗');
        const url = new URL('attendance_public.html', window.location.href);
        url.search = '';
        url.searchParams.set('rt', token);
        const box = document.getElementById('reportAccessCreated');
        const input = document.getElementById('reportAccessCreatedUrl');
        if (input) input.value = url.toString();
        if (box) box.style.display = 'block';
        document.getElementById('reportAccessLabel').value = '';
        showToast('✅ 查看連結已產生，請立即複製');
        await loadReportTokens();
    } catch (e) {
        showToast('❌ ' + (e.message || '產生失敗'));
    } finally {
        if (button) { button.disabled = false; button.textContent = '＋ 產生查看連結'; }
    }
}

export async function revokeReportToken(id, label) {
    if (!confirm('確定撤銷「' + label + '」？撤銷後該網址會立即失效。')) return;
    const result = await callVerifiedAction('report_token_revoke', {
        company_id: window.currentCompanyId, token_id: id
    });
    if (!result.ok) return showToast('❌ 撤銷失敗：' + (result.message || ''));
    showToast('✅ 查看連結已撤銷');
    await loadReportTokens();
}

export async function copyReportLink() {
    const input = document.getElementById('reportAccessCreatedUrl');
    if (!input?.value) return;
    try {
        await navigator.clipboard.writeText(input.value);
        showToast('✅ 已複製查看連結');
    } catch (_) {
        input.focus();
        input.setSelectionRange(0, input.value.length);
        document.execCommand('copy');
        showToast('✅ 已複製查看連結');
    }
}

// ===== 公告管理 =====
export function toggleAnnCheck(id) {
    const cb = document.getElementById(id);
    if (!cb) return;
    cb.checked = !cb.checked;
    const card = document.getElementById(id + 'Card');
    const box = document.getElementById(id + 'Box');
    if (cb.checked) {
        card.style.borderColor = '#4F46E5';
        card.style.background = '#F5F3FF';
        box.style.background = '#4F46E5';
        box.style.borderColor = '#4F46E5';
        box.innerHTML = '✓';
    } else {
        card.style.borderColor = '#E5E7EB';
        card.style.background = '#F8FAFC';
        box.style.background = '#fff';
        box.style.borderColor = '#CBD5E1';
        box.innerHTML = '';
    }
}

export async function publishAnnouncement() {
    const title = document.getElementById('annTitle')?.value?.trim();
    const content = document.getElementById('annContent')?.value?.trim();
    const type = document.getElementById('annType')?.value || 'info';
    const expire = document.getElementById('annExpire')?.value;
    const isPopup = document.getElementById('annIsPopup')?.checked || false;

    if (!title) return showToast('❌ 請輸入標題');
    if (expire && new Date(expire + 'T23:59:59') < new Date()) {
        if (!confirm('到期日已過，公告發布後將不會顯示。確定繼續？')) return;
    }

    try {
        const row = {
            company_id: window.currentCompanyId || null,
            title,
            content: content || null,
            type,
            is_popup: isPopup,
            is_active: true,
            expire_at: expire ? new Date(expire + 'T23:59:59').toISOString() : null,
            created_by: window.currentEmployee?.id || null
        };

        const { error } = await sb.from('announcements').insert(row);
        if (error) throw error;

        showToast('📢 公告已發布');
        document.getElementById('annTitle').value = '';
        document.getElementById('annContent').value = '';
        document.getElementById('annExpire').value = '';
        if (document.getElementById('annIsPopup')) document.getElementById('annIsPopup').checked = false;

        // 緊急公告推播 LINE 群組
        if (type === 'urgent') {
            sendAdminNotify('🚨 緊急公告\n' + title + (content ? '\n' + content : ''), { category: 'urgent_announcement', priority: 'high' });
        }

        loadAnnouncementList();
    } catch(e) { showToast('❌ 發布失敗：' + (e.message || e)); }
}

export async function loadAnnouncementList() {
    const el = document.getElementById('announcementList');
    if (!el) return;

    try {
        var query = sb.from('announcements')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(30);
        if (window.currentCompanyId) query = query.eq('company_id', window.currentCompanyId);

        const { data, error } = await query;
        if (error) throw error;

        const items = data || [];
        if (items.length === 0) { el.innerHTML = '<p style="text-align:center;color:#999;">尚無公告</p>'; return; }

        const typeIcon = { info:'📢', important:'🟡', urgent:'🚨' };
        const typeColor = { info:'#2563EB', important:'#EA580C', urgent:'#DC2626' };
        const typeBg = { info:'#EFF6FF', important:'#FFF7ED', urgent:'#FEF2F2' };

        el.innerHTML = items.map(a => {
            var expireStr = a.expire_at ? '到期：' + new Date(a.expire_at).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }) : '永久';
            var activeLabel = a.is_active ? '' : ' <span style="color:#EF4444;">（已停用）</span>';
            var popupLabel = a.is_popup ? '🔔 彈窗 · ' : '';
            return '<div style="background:' + (typeBg[a.type] || '#F1F5F9') + ';border-radius:12px;padding:14px;margin-bottom:10px;' + (!a.is_active ? 'opacity:.5;' : '') + '">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
                '<span style="font-weight:800;color:' + (typeColor[a.type] || '#64748B') + ';">' + (typeIcon[a.type] || '📌') + ' ' + escapeHTML(a.title) + activeLabel + '</span>' +
                '<div style="display:flex;gap:4px;">' +
                '<button onclick="toggleAnnouncement(\'' + a.id + '\',' + (a.is_active ? 'false' : 'true') + ')" style="background:none;border:none;font-size:14px;cursor:pointer;padding:4px;">' + (a.is_active ? '⏸️' : '▶️') + '</button>' +
                '<button onclick="deleteAnnouncement(\'' + a.id + '\')" style="background:none;border:none;font-size:14px;cursor:pointer;padding:4px;">🗑️</button>' +
                '</div></div>' +
                (a.content ? '<div style="font-size:12px;color:#64748B;margin-bottom:4px;">' + escapeHTML(a.content) + '</div>' : '') +
                '<div style="font-size:10px;color:#94A3B8;">' + popupLabel + expireStr + ' · ' + (a.created_at ? new Date(a.created_at).toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }) : '') + '</div>' +
            '</div>';
        }).join('');
    } catch(e) { el.innerHTML = '<p style="text-align:center;color:#ef4444;">載入失敗</p>'; }
}

export async function toggleAnnouncement(id, active) {
    try {
        let query = sb.from('announcements')
            .update({ is_active: active, updated_at: new Date().toISOString() })
            .eq('id', id);
        query = window.currentCompanyId ? query.eq('company_id', window.currentCompanyId) : query.is('company_id', null);
        await query;
        showToast(active ? '✅ 已啟用' : '⏸️ 已停用');
        loadAnnouncementList();
    } catch(e) { showToast('❌ 操作失敗'); }
}

export async function deleteAnnouncement(id) {
    if (!confirm('確定刪除此公告？')) return;
    try {
        let query = sb.from('announcements')
            .delete()
            .eq('id', id);
        query = window.currentCompanyId ? query.eq('company_id', window.currentCompanyId) : query.is('company_id', null);
        await query;
        showToast('🗑️ 已刪除');
        loadAnnouncementList();
    } catch(e) { showToast('❌ 刪除失敗'); }
}

// ===== 客戶管理 =====
let adminClients = [];

export async function loadClientList() {
    try {
        const { data } = await sb.from('clients').select('*').eq('company_id', window.currentCompanyId).order('company_name');
        adminClients = data || [];
        renderClientList(adminClients);
    } catch(e) { console.error('載入客戶失敗', e); }
}

export function filterClients() {
    const q = (document.getElementById('clientSearch')?.value || '').toLowerCase();
    const filtered = q ? adminClients.filter(c => c.company_name.toLowerCase().includes(q)) : adminClients;
    renderClientList(filtered);
}

function renderClientList(list) {
    const el = document.getElementById('clientList');
    if (!el) return;
    if (list.length === 0) {
        el.innerHTML = '<p style="text-align:center;color:#94A3B8;font-size:13px;padding:16px;">無客戶資料</p>';
        return;
    }
    el.innerHTML = list.map(c => {
        const catBadge = c.category === 'vip'
            ? '<span style="background:#FEF3C7;color:#92400E;padding:2px 8px;border-radius:6px;font-size:10px;font-weight:700;">VIP ⭐</span>'
            : '<span style="background:#F1F5F9;color:#64748B;padding:2px 8px;border-radius:6px;font-size:10px;font-weight:700;">一般</span>';
        return `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:12px;padding:14px;margin-bottom:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                <span style="font-weight:700;font-size:14px;">${escapeHTML(c.company_name)}</span>
                ${catBadge}
            </div>
            <div style="font-size:12px;color:#64748B;">
                ${c.contact_name ? '👤 ' + escapeHTML(c.contact_name) + ' ' : ''}
                ${c.phone ? '📞 ' + escapeHTML(c.phone) : ''}
                ${c.industry ? ' · ' + escapeHTML(c.industry) : ''}
            </div>
            ${c.address ? '<div style="font-size:11px;color:#94A3B8;margin-top:4px;">📍 ' + escapeHTML(c.address) + '</div>' : ''}
            <div style="display:flex;gap:6px;margin-top:8px;">
                <button class="btn btn-secondary" onclick="editClient('${c.id}')" style="font-size:11px;padding:6px 12px;">編輯</button>
                <button class="btn btn-secondary" onclick="toggleClientActive('${c.id}',${c.is_active})" style="font-size:11px;padding:6px 12px;color:${c.is_active ? '#EF4444' : '#059669'};">${c.is_active ? '停用' : '啟用'}</button>
            </div>
        </div>`;
    }).join('');
}

export function showClientModal(id) {
    document.getElementById('clientModal').style.display = 'block';
    document.getElementById('clientEditId').value = id || '';
    document.getElementById('clientModalTitle').textContent = id ? '編輯客戶' : '新增客戶';
    if (!id) {
        ['clientCompanyName','clientContactName','clientPhone','clientAddress','clientLat','clientLng','clientIndustry','clientNotes'].forEach(f => {
            const el = document.getElementById(f); if (el) el.value = '';
        });
        document.getElementById('clientCategory').value = 'general';
    }
}

export function closeClientModal() {
    document.getElementById('clientModal').style.display = 'none';
}

export function editClient(id) {
    const c = adminClients.find(x => x.id === id);
    if (!c) return;
    showClientModal(id);
    document.getElementById('clientCompanyName').value = c.company_name || '';
    document.getElementById('clientContactName').value = c.contact_name || '';
    document.getElementById('clientPhone').value = c.phone || '';
    document.getElementById('clientAddress').value = c.address || '';
    document.getElementById('clientLat').value = c.latitude || '';
    document.getElementById('clientLng').value = c.longitude || '';
    document.getElementById('clientCategory').value = c.category || 'general';
    document.getElementById('clientIndustry').value = c.industry || '';
    document.getElementById('clientNotes').value = c.notes || '';
}

export async function getClientGPS() {
    try {
        showToast('📍 定位中...');
        const loc = await getGPS();
        document.getElementById('clientLat').value = loc.latitude.toFixed(6);
        document.getElementById('clientLng').value = loc.longitude.toFixed(6);
        showToast('✅ 座標已取得');
    } catch(e) { showToast('❌ 定位失敗：' + friendlyError(e)); }
}

export async function saveClient() {
    const name = document.getElementById('clientCompanyName').value.trim();
    if (!name) return showToast('請輸入公司名稱');
    const id = document.getElementById('clientEditId').value;
    const record = {
        company_name: name,
        contact_name: document.getElementById('clientContactName').value.trim(),
        phone: document.getElementById('clientPhone').value.trim(),
        address: document.getElementById('clientAddress').value.trim(),
        latitude: parseFloat(document.getElementById('clientLat').value) || null,
        longitude: parseFloat(document.getElementById('clientLng').value) || null,
        category: document.getElementById('clientCategory').value,
        industry: document.getElementById('clientIndustry').value.trim(),
        notes: document.getElementById('clientNotes').value.trim(),
        updated_at: new Date().toISOString()
    };
    try {
        if (id) {
            const { error } = await sb.from('clients').update(record).eq('id', id);
            if (error) throw error;
            writeAuditLog('update_client','clients',id,name);
            showToast('✅ 客戶已更新');
        } else {
            const { error } = await sb.from('clients').insert(record);
            if (error) throw error;
            writeAuditLog('create_client','clients',null,name);
            showToast('✅ 客戶已新增');
        }
        closeClientModal();
        loadClientList();
    } catch(e) { showToast('❌ 儲存失敗：' + friendlyError(e)); }
}

export async function toggleClientActive(id, isActive) {
    const action = isActive ? '停用' : '啟用';
    if (!confirm(`確定${action}此客戶？`)) return;
    try {
        const { error } = await sb.from('clients').update({ is_active: !isActive, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) throw error;
        showToast(`✅ 已${action}`);
        loadClientList();
    } catch(e) { showToast('❌ 操作失敗：' + friendlyError(e)); }
}

// ===== 服務項目管理 =====
export async function loadServiceItemList() {
    try {
        const { data } = await sb.from('service_items').select('*').order('name');
        const el = document.getElementById('serviceItemList');
        if (!el) return;
        if (!data || data.length === 0) {
            el.innerHTML = '<p style="color:#94A3B8;font-size:12px;">尚無服務項目</p>';
            return;
        }
        el.innerHTML = data.map(s =>
            `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #F1F5F9;">
                <span style="flex:1;font-size:13px;font-weight:600;">${escapeHTML(s.name)}</span>
                <span style="font-size:11px;color:#94A3B8;">${escapeHTML(s.code || '')}</span>
                <button onclick="deleteServiceItem('${s.id}','${escapeHTML(s.name)}')" style="background:none;border:none;color:#EF4444;font-size:12px;cursor:pointer;">刪除</button>
            </div>`
        ).join('');
    } catch(e) { console.error(e); }
}

export async function addServiceItem() {
    const name = document.getElementById('newServiceItemName')?.value.trim();
    if (!name) return showToast('請輸入服務項目名稱');
    try {
        const { error } = await sb.from('service_items').insert({ name, code: name.substring(0, 10).toUpperCase() });
        if (error) throw error;
        document.getElementById('newServiceItemName').value = '';
        showToast('✅ 已新增');
        loadServiceItemList();
    } catch(e) { showToast('❌ 新增失敗：' + friendlyError(e)); }
}

export async function deleteServiceItem(id, name) {
    if (!confirm(`確定刪除「${name}」？`)) return;
    try {
        const { error } = await sb.from('service_items').update({ is_active: false }).eq('id', id);
        if (error) throw error;
        showToast('✅ 已刪除');
        loadServiceItemList();
    } catch(e) { showToast('❌ 刪除失敗：' + friendlyError(e)); }
}

// ===== 外勤審核 =====
let fwaLogs = [];
let fwaTrips = {}; // trip_id → field_work_trips 資料（明細顯示出發/收工讀數用）

// 里程表交叉比對警示（列表與明細共用）
// segment_km 低於 GPS 直線距離 ×0.8 → 不合理（路程必 ≥ 直線）
// segment_km 高於 GPS 直線距離 ×3 + 5km → 顯著繞路或誤填
function fwOdoWarnings(log) {
    const warns = [];
    if (log.segment_km == null) return warns;
    if (log.gps_distance_km != null && log.gps_distance_km > 0) {
        if (log.segment_km < log.gps_distance_km * 0.8) warns.push('⚠️ 申報里程低於 GPS 直線距離');
        else if (log.segment_km > log.gps_distance_km * 3 + 5) warns.push('⚠️ 申報里程顯著高於直線距離');
    }
    if (!log.odometer_photo_url) warns.push('📷 缺里程表照片佐證');
    return warns;
}

export function initFieldWorkApproval() {
    const today = getTaiwanDate();
    document.getElementById('fwaDateFrom').value = today;
    document.getElementById('fwaDateTo').value = today;
    loadFieldWorkApprovals();
}

export async function loadFieldWorkApprovals() {
    const from = document.getElementById('fwaDateFrom').value;
    const to = document.getElementById('fwaDateTo').value;
    const status = document.getElementById('fwaStatusFilter').value;
    if (!from || !to) return showToast('請選擇日期');

    try {
        let query = sb.from('field_work_logs')
            .select('*, employees!inner(name, employee_number, company_id), clients(company_name), service_items(name)')
            .eq('employees.company_id', window.currentCompanyId)
            .gte('work_date', from)
            .lte('work_date', to)
            .order('work_date', { ascending: false })
            .order('arrive_time', { ascending: false });
        if (status) query = query.eq('status', status);

        const { data, error } = await query;
        if (error) throw error;
        fwaLogs = data || [];

        // 撈本批紀錄關聯的行程（出發/收工讀數，明細顯示用）
        fwaTrips = {};
        const tripIds = [...new Set(fwaLogs.map(l => l.trip_id).filter(Boolean))];
        if (tripIds.length > 0) {
            const { data: trips } = await sb.from('field_work_trips')
                .select('*')
                .in('id', tripIds)
                .eq('company_id', window.currentCompanyId);
            (trips || []).forEach(t => { fwaTrips[t.id] = t; });
        }

        document.getElementById('fwaTotal').textContent = fwaLogs.length;
        document.getElementById('fwaPending').textContent = fwaLogs.filter(l => l.status === 'submitted').length;
        const totalH = fwaLogs.reduce((s, l) => s + (l.work_hours || 0), 0);
        document.getElementById('fwaTotalHours').textContent = totalH.toFixed(1);

        renderFieldWorkApprovals();
    } catch(e) {
        console.error(e);
        showToast('❌ 查詢失敗：' + friendlyError(e));
    }
}

function renderFieldWorkApprovals() {
    const el = document.getElementById('fwaList');
    if (!el) return;
    if (fwaLogs.length === 0) {
        el.innerHTML = '<p style="text-align:center;color:#94A3B8;font-size:13px;padding:16px;">無符合條件的紀錄</p>';
        return;
    }
    el.innerHTML = fwaLogs.map(log => {
        const statusMap = { draft:'🟡 草稿', submitted:'🔵 待審核', approved:'🟢 已核准', rejected:'🔴 已退回' };
        const statusLabel = statusMap[log.status] || log.status;
        const empName = log.employees?.name || '?';
        const clientName = log.clients?.company_name || '-';
        const serviceName = log.service_items?.name || '';
        const arriveT = log.arrive_time ? new Date(log.arrive_time).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour:'2-digit', minute:'2-digit', hour12: false }) : '--:--';
        const leaveT = log.leave_time ? new Date(log.leave_time).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour:'2-digit', minute:'2-digit', hour12: false }) : '--:--';
        const hours = log.work_hours ? log.work_hours.toFixed(1) + 'h' : '';

        return `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:12px;padding:14px;margin-bottom:8px;cursor:pointer;" onclick="showFwaDetail('${log.id}')">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <span style="font-weight:700;font-size:13px;">${escapeHTML(empName)}</span>
                <span style="font-size:12px;">${statusLabel}</span>
            </div>
            <div style="font-size:12px;color:#475569;margin-bottom:2px;">
                🏢 ${escapeHTML(clientName)}
                ${serviceName ? ' · ' + escapeHTML(serviceName) : ''}
            </div>
            <div style="font-size:11px;color:#94A3B8;">
                ${log.work_date} ${arriveT} → ${leaveT} ${hours ? '(' + hours + ')' : ''}
                ${log.segment_km != null ? ' · ' + log.segment_km + 'km' : (log.mileage ? ' · ' + log.mileage + 'km' : '')}
            </div>
            ${fwOdoWarnings(log).length > 0 ? '<div style="font-size:11px;color:#D97706;margin-top:2px;">' + fwOdoWarnings(log).join(' · ') + '</div>' : ''}
        </div>`;
    }).join('');
}

export function showFwaDetail(logId) {
    const log = fwaLogs.find(l => l.id === logId);
    if (!log) return;
    const modal = document.getElementById('fwaDetailModal');
    const content = document.getElementById('fwaDetailContent');
    const actions = document.getElementById('fwaDetailActions');

    const empName = log.employees?.name || '?';
    const empNo = log.employees?.employee_number || '';
    const clientName = log.clients?.company_name || '-';
    const serviceName = log.service_items?.name || '-';
    const arriveT = log.arrive_time ? new Date(log.arrive_time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : '-';
    const leaveT = log.leave_time ? new Date(log.leave_time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : '-';

    let photosHtml = '';
    if (log.photo_urls && log.photo_urls.length > 0) {
        photosHtml = '<div style="margin-top:8px;"><b style="font-size:12px;">照片：</b><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">' +
            log.photo_urls.map(url => `<img src="${url}" style="width:100px;height:100px;object-fit:cover;border-radius:8px;border:1px solid #E2E8F0;cursor:pointer;" onclick="window.open('${url}','_blank')">`).join('') +
            '</div></div>';
    }

    let signatureHtml = '';
    if (log.signature_url) {
        signatureHtml = `<div style="margin-top:8px;"><b style="font-size:12px;">客戶簽名：</b><br><img src="${log.signature_url}" style="max-width:200px;border:1px solid #E2E8F0;border-radius:8px;margin-top:4px;"></div>`;
    }

    // 里程表區塊（僅新流程紀錄有）
    let odoHtml = '';
    if (log.odometer_reading != null || log.trip_id) {
        const trip = log.trip_id ? fwaTrips[log.trip_id] : null;
        const warns = fwOdoWarnings(log);
        odoHtml = `
            <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:8px 10px;margin-top:4px;">
                <div style="font-size:12px;font-weight:700;color:#92400E;margin-bottom:2px;">🚗 里程表登錄</div>
                ${trip ? `<div><b>行程出發讀數：</b>${trip.start_odometer} km${trip.start_odometer_photo_url ? ` <a href="${trip.start_odometer_photo_url}" target="_blank">📷</a>` : ''}</div>` : ''}
                <div><b>本站讀數：</b>${log.odometer_reading != null ? log.odometer_reading + ' km' : '-'}</div>
                <div><b>區間公里：</b>${log.segment_km != null ? log.segment_km + ' km' : '-'}</div>
                <div><b>GPS 直線距離：</b>${log.gps_distance_km != null ? log.gps_distance_km + ' km' : '-'}</div>
                ${trip && trip.status === 'closed' ? `<div><b>當日總公里：</b>${trip.total_km != null ? trip.total_km + ' km' : '未登錄結束讀數'}${trip.end_odometer_photo_url ? ` <a href="${trip.end_odometer_photo_url}" target="_blank">📷</a>` : ''}</div>` : ''}
                ${warns.length > 0 ? `<div style="color:#D97706;margin-top:2px;">${warns.join('<br>')}</div>` : ''}
                ${log.odometer_photo_url ? `<div style="margin-top:4px;"><img src="${log.odometer_photo_url}" style="width:100px;height:100px;object-fit:cover;border-radius:8px;border:1px solid #E2E8F0;cursor:pointer;" onclick="window.open('${log.odometer_photo_url}','_blank')"></div>` : ''}
                ${trip ? `<button class="btn btn-secondary" onclick="showTripMap('${log.trip_id}')" style="font-size:12px;padding:8px 12px;margin-top:6px;">🗺️ 行程地圖</button>` : ''}
            </div>`;
    }

    content.innerHTML = `
        <h3 style="margin-bottom:12px;">外勤明細</h3>
        <div style="font-size:13px;line-height:2;">
            <div><b>員工：</b>${escapeHTML(empName)} (${escapeHTML(empNo)})</div>
            <div><b>客戶：</b>${escapeHTML(clientName)}</div>
            <div><b>服務項目：</b>${escapeHTML(serviceName)}</div>
            <div><b>日期：</b>${log.work_date}</div>
            <div><b>到達：</b>${arriveT}</div>
            <div><b>離開：</b>${leaveT}</div>
            <div><b>工時：</b>${log.work_hours ? log.work_hours.toFixed(1) + ' 小時' : '-'}</div>
            <div><b>里程：</b>${log.segment_km != null ? log.segment_km + ' km（自動計算）' : (log.mileage || 0) + ' km'}</div>
            ${odoHtml}
            ${log.arrive_lat ? `<div><b>到達GPS：</b>${log.arrive_lat.toFixed(5)}, ${log.arrive_lng.toFixed(5)}</div>` : ''}
            ${log.leave_lat ? `<div><b>離開GPS：</b>${log.leave_lat.toFixed(5)}, ${log.leave_lng.toFixed(5)}</div>` : ''}
            ${log.work_content ? `<div style="margin-top:6px;"><b>工作內容：</b><div style="background:#F8FAFC;padding:8px;border-radius:8px;margin-top:4px;white-space:pre-wrap;">${escapeHTML(log.work_content)}</div></div>` : ''}
            ${log.notes ? `<div><b>備註：</b>${escapeHTML(log.notes)}</div>` : ''}
        </div>
        ${photosHtml}
        ${signatureHtml}
    `;

    if (log.status === 'submitted') {
        actions.innerHTML = `
            <button class="btn btn-success" onclick="approveFieldWork('${log.id}')" style="flex:1;font-size:14px;padding:12px;">✅ 核准</button>
            <button class="btn btn-secondary" onclick="rejectFieldWork('${log.id}')" style="flex:1;font-size:14px;padding:12px;color:#EF4444;">❌ 退回</button>
        `;
    } else {
        actions.innerHTML = '';
    }

    modal.style.display = 'block';
}

export function closeFwaDetailModal() {
    document.getElementById('fwaDetailModal').style.display = 'none';
}

export async function approveFieldWork(logId) {
    if (!confirm('確定核准此筆外勤紀錄？')) return;
    try {
        const { error } = await sb.from('field_work_logs').update({
            status: 'approved',
            updated_at: new Date().toISOString()
        }).eq('id', logId);
        if (error) throw error;
        writeAuditLog('approve_field_work','field_work_logs',logId,'核准');
        showToast('✅ 已核准');
        closeFwaDetailModal();
        loadFieldWorkApprovals();
    } catch(e) { showToast('❌ 操作失敗：' + friendlyError(e)); }
}

export async function rejectFieldWork(logId) {
    const reason = prompt('退回原因（選填）：');
    if (reason === null) return;
    try {
        const { error } = await sb.from('field_work_logs').update({
            status: 'rejected',
            notes: reason || '退回',
            updated_at: new Date().toISOString()
        }).eq('id', logId);
        if (error) throw error;
        writeAuditLog('reject_field_work','field_work_logs',logId,'退回');
        showToast('✅ 已退回');
        closeFwaDetailModal();
        loadFieldWorkApprovals();
    } catch(e) { showToast('❌ 操作失敗：' + friendlyError(e)); }
}

export function exportFieldWorkCSV() {
    if (fwaLogs.length === 0) return showToast('無資料可匯出');
    const rows = [['日期','工號','姓名','客戶','服務項目','到達時間','離開時間','工時','里程(km)','出發讀數','到站讀數','區間公里','GPS直線距離','警示','當日總公里','工作內容','狀態','備註']];
    fwaLogs.forEach(l => {
        const trip = l.trip_id ? fwaTrips[l.trip_id] : null;
        rows.push([
            l.work_date,
            l.employees?.employee_number || '',
            l.employees?.name || '',
            l.clients?.company_name || '',
            l.service_items?.name || '',
            l.arrive_time ? new Date(l.arrive_time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : '',
            l.leave_time ? new Date(l.leave_time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : '',
            l.work_hours || 0,
            l.segment_km != null ? l.segment_km : (l.mileage || 0),
            trip ? trip.start_odometer : '',
            l.odometer_reading != null ? l.odometer_reading : '',
            l.segment_km != null ? l.segment_km : '',
            l.gps_distance_km != null ? l.gps_distance_km : '',
            fwOdoWarnings(l).join('；'),
            trip && trip.total_km != null ? trip.total_km : '',
            l.work_content || '',
            l.status,
            l.notes || ''
        ]);
    });
    const csv = '\uFEFF' + rows.map(r => r.map(c => `"${String(c??'').replace(/"/g,'""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    const from = document.getElementById('fwaDateFrom').value;
    const to = document.getElementById('fwaDateTo').value;
    const fn = `外勤紀錄_${from}_${to}.csv`;
    a.href = URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'}));
    a.download = fn; a.click();
    writeAuditLog('export','field_work_logs',null,fn,{rows:rows.length-1});
    showToast(`✅ 已匯出 ${fn}（${rows.length-1} 筆）`);
}

// ===== 行程地圖（Leaflet lazy load） =====
let leafletPromise = null;
let fwaMap = null; // Leaflet 地圖實例（重開時銷毀重建）

function ensureLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletPromise) return leafletPromise;
    leafletPromise = new Promise((resolve, reject) => {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
        document.head.appendChild(css);
        const js = document.createElement('script');
        js.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
        js.onload = () => resolve();
        js.onerror = () => { leafletPromise = null; reject(new Error('Leaflet 載入失敗')); };
        document.head.appendChild(js);
    });
    return leafletPromise;
}

// 組出當日時間序列點：出發 → (軌跡/到站/離開)... → 收工
function buildTripTimeline(trip, logs, trackpoints) {
    const pts = [];
    if (trip?.start_lat != null) pts.push({ t: new Date(trip.start_time).getTime(), lat: trip.start_lat, lng: trip.start_lng, kind: 'start', label: `🚗 出發 ${fmtT(trip.start_time)} · 讀數 ${trip.start_odometer} km` });
    (logs || []).forEach(l => {
        const client = l.clients?.company_name || '未選擇客戶';
        if (l.arrive_lat != null) pts.push({ t: new Date(l.arrive_time).getTime(), lat: l.arrive_lat, lng: l.arrive_lng, kind: 'station',
            label: `📍 ${client}<br>到達 ${fmtT(l.arrive_time)}${l.segment_km != null ? '<br>區間 ' + l.segment_km + ' km（直線 ' + (l.gps_distance_km ?? '-') + ' km）' : ''}` });
        if (l.leave_lat != null && l.leave_time) pts.push({ t: new Date(l.leave_time).getTime(), lat: l.leave_lat, lng: l.leave_lng, kind: 'leave', label: `離開 ${client} ${fmtT(l.leave_time)}` });
    });
    // 軌跡點：同分鐘只取第一點（多分頁防護）
    const seenMin = new Set();
    (trackpoints || []).forEach(p => {
        const minKey = p.recorded_at.substring(0, 16);
        if (seenMin.has(minKey)) return;
        seenMin.add(minKey);
        pts.push({ t: new Date(p.recorded_at).getTime(), lat: p.lat, lng: p.lng, kind: 'track' });
    });
    if (trip?.end_lat != null && trip.end_time) pts.push({ t: new Date(trip.end_time).getTime(), lat: trip.end_lat, lng: trip.end_lng, kind: 'end', label: `🏁 收工 ${fmtT(trip.end_time)}${trip.total_km != null ? ' · 當日 ' + trip.total_km + ' km' : ''}` });
    pts.sort((a, b) => a.t - b.t);
    return pts;
}

// 相鄰點時間差 ≤5 分鐘 → 實線段；>5 分鐘 → 虛線段。回傳連續同型線段組
function buildTripSegments(pts) {
    const GAP_MS = 5 * 60 * 1000;
    const segs = [];
    for (let i = 1; i < pts.length; i++) {
        const solid = (pts[i].t - pts[i-1].t) <= GAP_MS;
        const last = segs[segs.length - 1];
        if (last && last.solid === solid) {
            last.coords.push([pts[i].lat, pts[i].lng]);
        } else {
            segs.push({ solid, coords: [[pts[i-1].lat, pts[i-1].lng], [pts[i].lat, pts[i].lng]] });
        }
    }
    return segs;
}

function fmtT(iso) {
    return iso ? new Date(iso).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false }) : '--:--';
}

export async function showTripMap(tripId) {
    const trip = fwaTrips[tripId];
    if (!trip) return showToast('找不到行程資料');
    const logs = fwaLogs.filter(l => l.trip_id === tripId)
        .sort((a, b) => new Date(a.arrive_time) - new Date(b.arrive_time));
    const modal = document.getElementById('fwaMapModal');
    const container = document.getElementById('fwaMapContainer');
    if (!modal || !container) return;
    modal.style.display = 'block';
    container.innerHTML = '<p style="text-align:center;padding:40px;color:#94A3B8;">🗺️ 載入中...</p>';

    let trackpoints = [];
    try {
        // RLS deny-all：走 SECURITY DEFINER RPC（本人 / 同公司 admin/manager / platform_admin）
        const { data, error } = await callVerifiedRpc('get_fw_trackpoints', {
            p_line_user_id: window.currentAdminEmployee?.line_user_id,
            p_trip_id: tripId
        });
        if (error) throw error;
        trackpoints = data || [];
    } catch(e) { console.warn('軌跡點載入失敗', e); }

    const pts = buildTripTimeline(trip, logs, trackpoints);
    if (pts.length === 0) {
        container.innerHTML = '<p style="text-align:center;padding:40px;color:#94A3B8;">此行程沒有任何 GPS 點</p>';
        return;
    }

    try {
        await ensureLeaflet();
    } catch(e) {
        // CDN 失敗 → 文字版時間軸 fallback
        container.innerHTML = '<div style="padding:12px;font-size:13px;"><b>地圖元件載入失敗，顯示文字版行程：</b>' +
            pts.filter(p => p.kind !== 'track').map(p =>
                `<div style="padding:6px 0;border-bottom:1px solid #F1F5F9;">${p.label || ''}<span style="color:#94A3B8;font-size:11px;"> (${p.lat.toFixed(5)}, ${p.lng.toFixed(5)})</span></div>`
            ).join('') + '</div>';
        return;
    }

    container.innerHTML = '<div id="fwaMapCanvas" style="width:100%;height:100%;"></div>';
    if (fwaMap) { fwaMap.remove(); fwaMap = null; }
    fwaMap = L.map('fwaMapCanvas');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors', maxZoom: 19
    }).addTo(fwaMap);

    buildTripSegments(pts).forEach(seg => {
        L.polyline(seg.coords, {
            color: seg.solid ? '#4F46E5' : '#94A3B8',
            weight: seg.solid ? 4 : 2,
            dashArray: seg.solid ? null : '6 8'
        }).addTo(fwaMap);
    });

    const markerStyle = {
        start:   { color: '#059669', r: 9 },
        station: { color: '#2563EB', r: 8 },
        leave:   { color: '#93C5FD', r: 5 },
        end:     { color: '#334155', r: 9 }
    };
    pts.filter(p => p.kind !== 'track').forEach(p => {
        const s = markerStyle[p.kind] || markerStyle.station;
        const m = L.circleMarker([p.lat, p.lng], { radius: s.r, color: '#fff', weight: 2, fillColor: s.color, fillOpacity: 1 }).addTo(fwaMap);
        if (p.label) m.bindPopup(p.label);
    });

    fwaMap.fitBounds(pts.map(p => [p.lat, p.lng]), { padding: [30, 30] });
}

export function closeFwaMapModal() {
    const modal = document.getElementById('fwaMapModal');
    if (modal) modal.style.display = 'none';
    if (fwaMap) { fwaMap.remove(); fwaMap = null; }
}

// ===== 公司管理 =====
let allCompanies = [];

export async function loadCompanyList() {
    try {
        const { data, error } = await sb.from('companies').select('*').order('created_at', { ascending: false });
        if (error) throw error;
        allCompanies = data || [];

        const { data: empCounts } = await sb.from('employees')
            .select('company_id').eq('is_active', true);
        const countMap = {};
        (empCounts || []).forEach(e => {
            countMap[e.company_id] = (countMap[e.company_id] || 0) + 1;
        });
        allCompanies.forEach(c => { c._empCount = countMap[c.id] || 0; });

        renderCompanyList(allCompanies);
    } catch(e) { showToast('❌ 載入公司列表失敗'); console.error(e); }
}

export function filterCompanies() {
    const q = (document.getElementById('companySearch').value || '').toLowerCase();
    const filtered = allCompanies.filter(c =>
        c.name.toLowerCase().includes(q) || (c.code || '').toLowerCase().includes(q)
    );
    renderCompanyList(filtered);
}

function renderCompanyList(list) {
    const el = document.getElementById('companyList');
    if (list.length === 0) {
        el.innerHTML = '<p style="text-align:center;color:#94A3B8;font-size:13px;padding:16px;">無公司資料</p>';
        return;
    }
    el.innerHTML = list.map(c => `
        <div style="background:#fff;border-radius:12px;padding:14px;margin-bottom:10px;box-shadow:0 1px 4px rgba(0,0,0,0.06);display:flex;justify-content:space-between;align-items:center;">
            <div>
                <div style="font-weight:700;font-size:15px;color:#0F172A;">${escapeHTML(c.name)}</div>
                <div style="font-size:12px;color:#64748B;margin-top:2px;">代碼：${escapeHTML(c.code)} ｜ 員工：${c._empCount} 人</div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
                <span style="font-size:11px;padding:2px 8px;border-radius:20px;background:${c.is_active?'#D1FAE5':'#FEE2E2'};color:${c.is_active?'#065F46':'#991B1B'};">${c.is_active?'啟用':'停用'}</span>
                <span onclick="editCompany('${c.id}')" style="cursor:pointer;">✏️</span>
            </div>
        </div>
    `).join('');
}

export function showCompanyModal(editData) {
    document.getElementById('companyEditId').value = editData ? editData.id : '';
    document.getElementById('companyModalTitle').textContent = editData ? '編輯公司' : '新增公司';
    document.getElementById('companyCode').value = editData ? editData.code : '';
    document.getElementById('companyName').value = editData ? editData.name : '';
    document.getElementById('companyIsActive').value = editData ? String(editData.is_active) : 'true';
    document.getElementById('companyModal').style.display = 'block';
}

export function closeCompanyModal() { document.getElementById('companyModal').style.display = 'none'; }

export function editCompany(id) {
    const c = allCompanies.find(x => x.id === id);
    if (c) showCompanyModal(c);
}

export async function saveCompany() {
    const id = document.getElementById('companyEditId').value;
    const code = document.getElementById('companyCode').value.trim().toUpperCase();
    const name = document.getElementById('companyName').value.trim();
    const isActive = document.getElementById('companyIsActive').value === 'true';

    if (!code || !name) { showToast('⚠️ 請填寫代碼和名稱'); return; }

    const row = { code, name, is_active: isActive };

    try {
        // 130：companies 前端不能直接寫；經 line-push 驗 LIFF（限在職平台管理員），新增時 DB 自動把自己綁成 owner
        const res = await callVerifiedAction('company_save', { company_id: id || null, fields: row });
        if (!res.ok) {
            if (res.code === 'relogin_redirect') return;
            throw new Error(res.code === 'duplicate_code' ? 'unique' : (res.message || '儲存失敗'));
        }
        const newComp = res.data?.result?.company || { id: res.data?.result?.id, name };
        if (id) {
            writeAuditLog('update', 'companies', id, name);
        } else {
            writeAuditLog('create', 'companies', newComp.id, `${name} (${code})`);

            // 平台管理員建立公司 → DB 已自動連結為 owner
            if (window.isPlatformAdmin && window.currentPlatformAdmin?.id && newComp.id) {
                // 更新記憶中的公司列表
                if (window.managedCompanies) {
                    window.managedCompanies.push({
                        id: newComp.id,
                        name: newComp.name,
                        features: newComp.features || null,
                        status: newComp.status || 'active',
                        role: 'owner'
                    });
                }
            }
        }
        closeCompanyModal();
        showToast('✅ 已儲存');
        loadCompanyList();
    } catch(e) {
        if (String(e).includes('unique') || String(e?.message||'').includes('unique')) {
            showToast('⚠️ 公司代碼已存在');
        } else {
            showToast('❌ 儲存失敗'); console.error(e);
        }
    }
}

// ===== 業務目標管理 =====
let stWeekStart = null;
let stEmployees = [];

function stGetMonday(d) {
    const date = new Date(d);
    const day = date.getDay();
    const diff = date.getDate() - day + (day === 0 ? -6 : 1);
    date.setDate(diff);
    date.setHours(0, 0, 0, 0);
    return date;
}

function stGetSunday(monday) {
    const sun = new Date(monday);
    sun.setDate(sun.getDate() + 6);
    return sun;
}

export async function initSalesTargetPage() {
    stWeekStart = stGetMonday(new Date());
    await loadSalesTargetData();
}

export function stChangeWeek(offset) {
    stWeekStart.setDate(stWeekStart.getDate() + offset * 7);
    loadSalesTargetData();
}

async function loadSalesTargetData() {
    const monday = fmtDate(stWeekStart);
    const sunday = fmtDate(stGetSunday(stWeekStart));

    document.getElementById('stWeekLabel').textContent =
        `${monday.substring(5).replace('-','/')} ~ ${sunday.substring(5).replace('-','/')}`;

    try {
        const { data: defaultTarget } = await sb.from('sales_targets')
            .select('*')
            .eq('company_id', window.currentCompanyId)
            .is('employee_id', null)
            .eq('week_start', monday)
            .maybeSingle();

        document.getElementById('stDefaultCall').value = defaultTarget?.call_target || 0;
        document.getElementById('stDefaultVisit').value = defaultTarget?.visit_target || 0;

        let empQuery = sb.from('employees').select('id, name, employee_number, role, position').eq('is_active', true).eq('position', '業務');
        if (window.currentCompanyId) empQuery = empQuery.eq('company_id', window.currentCompanyId);
        const { data: employees } = await empQuery.order('name');
        stEmployees = employees || [];

        const { data: targets } = await sb.from('sales_targets')
            .select('*')
            .eq('company_id', window.currentCompanyId)
            .eq('week_start', monday)
            .not('employee_id', 'is', null);
        const targetMap = {};
        (targets || []).forEach(t => { targetMap[t.employee_id] = t; });

        const { data: activities } = await sb.from('sales_activities')
            .select('employee_id, activity_type, employees!inner(company_id)')
            .eq('employees.company_id', window.currentCompanyId)
            .gte('activity_date', monday)
            .lte('activity_date', sunday);

        const activityCount = {};
        (activities || []).forEach(a => {
            if (!activityCount[a.employee_id]) activityCount[a.employee_id] = { call: 0, visit: 0 };
            if (a.activity_type === 'call') activityCount[a.employee_id].call++;
            if (a.activity_type === 'visit') activityCount[a.employee_id].visit++;
        });

        renderSalesTargetProgress(targetMap, activityCount, defaultTarget);
    } catch(e) {
        console.error('載入業務目標失敗', e);
        document.getElementById('stProgressList').innerHTML = '<p style="color:#ef4444;text-align:center;">載入失敗</p>';
    }
}

function renderSalesTargetProgress(targetMap, activityCount, defaultTarget) {
    const el = document.getElementById('stProgressList');
    if (stEmployees.length === 0) {
        el.innerHTML = '<p style="text-align:center;color:#94A3B8;font-size:13px;">尚無員工資料</p>';
        return;
    }

    const defCall = defaultTarget?.call_target || 0;
    const defVisit = defaultTarget?.visit_target || 0;

    el.innerHTML = stEmployees.map(emp => {
        const t = targetMap[emp.id];
        const callTarget = t ? t.call_target : defCall;
        const visitTarget = t ? t.visit_target : defVisit;
        const done = activityCount[emp.id] || { call: 0, visit: 0 };
        const callPct = callTarget > 0 ? Math.min(100, Math.round(done.call / callTarget * 100)) : 0;
        const visitPct = visitTarget > 0 ? Math.min(100, Math.round(done.visit / visitTarget * 100)) : 0;

        return `<div style="background:#fff;border:1px solid #E2E8F0;border-radius:12px;padding:14px;margin-bottom:8px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <span style="font-weight:700;font-size:14px;">${escapeHTML(emp.name)}</span>
                <span style="font-size:11px;color:#94A3B8;">${escapeHTML(emp.employee_number || '')}</span>
            </div>
            <div style="display:flex;gap:12px;">
                <div style="flex:1;">
                    <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:2px;">
                        <span>📞 電話</span>
                        <span style="font-weight:700;">${done.call}/${callTarget}</span>
                    </div>
                    <div style="width:100%;height:6px;background:#E2E8F0;border-radius:3px;overflow:hidden;">
                        <div style="height:100%;background:${callPct >= 100 ? '#059669' : '#4F46E5'};width:${callPct}%;border-radius:3px;"></div>
                    </div>
                </div>
                <div style="flex:1;">
                    <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:2px;">
                        <span>🏢 拜訪</span>
                        <span style="font-weight:700;">${done.visit}/${visitTarget}</span>
                    </div>
                    <div style="width:100%;height:6px;background:#E2E8F0;border-radius:3px;overflow:hidden;">
                        <div style="height:100%;background:${visitPct >= 100 ? '#059669' : '#10B981'};width:${visitPct}%;border-radius:3px;"></div>
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}

export async function saveDefaultTarget() {
    const callTarget = parseInt(document.getElementById('stDefaultCall').value) || 0;
    const visitTarget = parseInt(document.getElementById('stDefaultVisit').value) || 0;
    const weekStart = fmtDate(stWeekStart);

    try {
        const record = {
            employee_id: null,
            week_start: weekStart,
            call_target: callTarget,
            visit_target: visitTarget,
            created_by: window.currentAdminEmployee?.id || null
        };
        if (window.currentCompanyId) record.company_id = window.currentCompanyId;

        const { data: existing } = await sb.from('sales_targets')
            .select('id')
            .eq('company_id', window.currentCompanyId)
            .is('employee_id', null)
            .eq('week_start', weekStart)
            .maybeSingle();

        if (existing) {
            await sb.from('sales_targets').update({
                call_target: callTarget,
                visit_target: visitTarget
            }).eq('id', existing.id);
        } else {
            await sb.from('sales_targets').insert(record);
        }

        showToast('✅ 預設目標已儲存');
        await loadSalesTargetData();
    } catch(e) {
        console.error(e);
        showToast('❌ 儲存失敗：' + friendlyError(e));
    }
}
