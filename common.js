// ================= 設定與初始化 =================
const CONFIG = {
    LIFF_ID: '2008962829-bnsS1bbB',
    SUPABASE_URL: 'https://nssuisyvlrqnqfxupklb.supabase.co',
    SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5zc3Vpc3l2bHJxbnFmeHVwa2xiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjkyOTAwMzUsImV4cCI6MjA4NDg2NjAzNX0.q_B6v3gf1TOCuAq7z0xIw10wDueCSJn0p37VzdMfmbc',
    BUCKET: 'selfies',
    // P1 Phase 1：'shadow'＝登入後在背景建立 LINE 驗證的 Supabase session（不改任何現有查詢）；'off'＝關閉
    LINE_AUTH_MODE: 'shadow'
};

const sb = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);
window.sb = sb;

// 全域變數
let liffProfile = null;
let currentEmployee = null;
let currentCompanyId = null;    // 多租戶：當前公司 ID
let currentCompanyFeatures = null; // 多租戶：當前公司功能設定
let currentCompanyName = null;     // 多租戶：當前公司名稱
let currentCompanyIndustry = null; // 多租戶：當前公司產業別
let isPlatformAdmin = false;       // 是否為平台管理員
let currentPlatformAdmin = null;   // 平台管理員資料
let managedCompanies = [];         // 可管理的公司列表
let videoStream = null;
let cachedLocation = null;

// 通用相機清理（釋放 MediaStream 資源）
function stopVideoStream() {
    if (videoStream) {
        videoStream.getTracks().forEach(t => t.stop());
        videoStream = null;
    }
}
let todayAttendance = null;
let todayPendingMakeups = [];
window.todayPendingMakeups = todayPendingMakeups;
let officeLocations = [];
let isProcessing = false;

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function initLiffWithRetry(maxAttempts = 3) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            await liff.init({ liffId: CONFIG.LIFF_ID });
            return true;
        } catch (error) {
            lastError = error;
            console.warn(`LIFF init attempt ${attempt}/${maxAttempts} failed:`, error);
            if (attempt < maxAttempts) {
                await delay(attempt * 900);
            }
        }
    }
    throw lastError;
}

function showLiffInitFailure(error) {
    const msg = error && error.message ? error.message : String(error || 'unknown error');
    const liffUrl = 'https://liff.line.me/' + CONFIG.LIFF_ID + (window.location.search || '');
    document.body.innerHTML =
        '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F8FAFC;padding:24px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;color:#0F172A;">' +
            '<div style="width:100%;max-width:420px;background:#fff;border:1px solid #E2E8F0;border-radius:16px;padding:28px 22px;text-align:center;box-shadow:0 16px 40px rgba(15,23,42,.08);">' +
                '<div style="font-size:44px;margin-bottom:12px;">📶</div>' +
                '<h2 style="font-size:20px;font-weight:900;margin:0 0 10px;">LINE 登入初始化失敗</h2>' +
                '<p style="font-size:14px;line-height:1.7;color:#64748B;margin:0 0 14px;">目前無法連到 LINE LIFF 服務。通常是 LINE 內建瀏覽器、手機網路或 LINE CDN 短暫連線失敗，不是您的帳號被停用。</p>' +
                '<div style="font-size:12px;color:#94A3B8;background:#F8FAFC;border-radius:10px;padding:10px;margin-bottom:14px;word-break:break-word;">' + escapeHTML(msg) + '</div>' +
                '<button onclick="location.reload()" style="width:100%;padding:13px;border:none;border-radius:10px;background:#4F46E5;color:#fff;font-size:15px;font-weight:800;font-family:inherit;cursor:pointer;margin-bottom:10px;">重新整理再試一次</button>' +
                '<button onclick="location.href=\'' + escapeHTML(liffUrl) + '\'" style="width:100%;padding:13px;border:1px solid #CBD5E1;border-radius:10px;background:#fff;color:#334155;font-size:15px;font-weight:800;font-family:inherit;cursor:pointer;">用 LINE 正式入口開啟</button>' +
                '<p style="font-size:12px;color:#94A3B8;line-height:1.6;margin:14px 0 0;">若仍失敗，請關掉 LINE 後重開，或切換 4G / Wi-Fi 再試。</p>' +
            '</div>' +
        '</div>';
}

// ===== 初始化 LIFF =====
async function initializeLiff(options) {
    const opts = options || {};
    try {
        // 系統初始化
        await initLiffWithRetry();
        if (!liff.isLoggedIn()) {
            // requireLineApp: 員工頁面（index/checkin）必須從 LINE 開啟
            // 其他頁面（admin/platform）允許瀏覽器 LINE OAuth 登入
            if (opts.requireLineApp && !liff.isInClient()) {
                document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:20px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;"><div><div style="font-size:48px;margin-bottom:16px;">📱</div><h2 style="margin:0 0 12px;color:#1E293B;">請從 LINE 開啟</h2><p style="color:#64748B;line-height:1.6;">此頁面需要透過 LINE 應用程式開啟，<br>請回到 LINE 點選連結使用。</p></div></div>';
                return false;
            }
            // 儲存目標頁面（非 index.html 時），登入後自動跳回
            const targetPage = window.location.pathname.split('/').pop();
            if (targetPage && targetPage !== 'index.html' && targetPage !== '') {
                sessionStorage.setItem('liff_redirect_page', targetPage + window.location.hash);
            }
            // 不帶 redirectUri → 使用 LIFF endpoint URL，避免 LINE OAuth 400 錯誤
            liff.login();
            return false;
        }

        liffProfile = await liff.getProfile();
        // 登入過期重登回來：把剛才沒存成功的表單值填回（M-2）
        try { restoreFormDraft(); } catch (e) { console.warn('還原表單失敗', e); }
        // P1 Phase 1：背景建立 Supabase Auth session（只記錄，不影響頁面；見 startLineAuthSession）
        try { startLineAuthSession(); } catch (e) { /* 不影響登入 */ }
        // 登入後跳轉到原始目標頁面（從 admin.html 等頁面觸發的登入）
        const pendingPage = sessionStorage.getItem('liff_redirect_page');
        if (pendingPage) {
            sessionStorage.removeItem('liff_redirect_page');
            window.location.href = pendingPage;
            return false;
        }
        return true;
    } catch (error) {
        console.error('LIFF 初始化失敗:', error);
        showLiffInitFailure(error);
        showToast('⚠️ 系統初始化失敗，請重新整理');
        return false;
    }
}

// ===== P1 身分根治 Phase 1：LINE 驗證後建立 Supabase Auth session（只建立＋記錄，不改任何現有行為）=====
// - session 放在「另一個」supabase client（getLineAuthClient，storageKey 獨立）；現有資料查詢的 sb 仍是 anon，
//   因為正式庫 anon／authenticated 的政策不相同，切過去會改變行為（Phase 2 才逐步切）。
// - 呼叫 line-auth Edge Function：LINE 驗證 LIFF access token → 取得／建立 Auth 帳號 → 回傳 session
// - 已有同一個 LINE 帳號的 session → 沿用（supabase-js 自動 refresh）；換了 LINE 帳號 → 先清掉本機舊 session 再換
// - 任何失敗都只記錄，不影響頁面；失敗後暫停一段時間再試，避免每頁都打
// - 關閉：CONFIG.LINE_AUTH_MODE = 'off'（或單機 localStorage line_auth_mode=off）
const LINE_AUTH_STORAGE_KEY = 'hr-line-auth-v1';
const LINE_AUTH_BACKOFF_KEY = 'line_auth_backoff_until';
const LINE_AUTH_BACKOFF_MS = { not_linked: 60 * 60 * 1000, too_frequent: 30 * 1000, disabled: 60 * 60 * 1000, default: 10 * 60 * 1000 };
let _lineAuthClient = null;
let _lineAuthPromise = null;
window.lineAuthStatus = { state: 'idle' };

function lineAuthLog(event, detail) {
    window.lineAuthStatus = Object.assign({ state: event, at: new Date().toISOString() }, detail || {});
    try { console.info('[line-auth]', event, detail || ''); } catch (e) {}
}

function lineAuthMode() {
    try { if (localStorage.getItem('line_auth_mode') === 'off') return 'off'; } catch (e) {}
    return CONFIG.LINE_AUTH_MODE || 'shadow';
}

function getLineAuthClient() {
    if (!_lineAuthClient) {
        _lineAuthClient = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
            auth: { storageKey: LINE_AUTH_STORAGE_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
        });
        try {
            _lineAuthClient.auth.onAuthStateChange((evt) => {
                if (evt === 'TOKEN_REFRESHED') lineAuthLog('refreshed');
                if (evt === 'SIGNED_OUT') lineAuthLog('signed_out');
            });
        } catch (e) {}
    }
    return _lineAuthClient;
}

function lineAuthBackoffActive() {
    try { return Number(sessionStorage.getItem(LINE_AUTH_BACKOFF_KEY) || 0) > Date.now(); } catch (e) { return false; }
}
function lineAuthSetBackoff(code) {
    try { sessionStorage.setItem(LINE_AUTH_BACKOFF_KEY, String(Date.now() + (LINE_AUTH_BACKOFF_MS[code] || LINE_AUTH_BACKOFF_MS.default))); } catch (e) {}
}

// 回傳 { ok, reason }；永不 throw
async function establishLineAuthSession() {
    if (lineAuthMode() === 'off') { lineAuthLog('disabled'); return { ok: false, reason: 'disabled' }; }
    const lineUserId = liffProfile && liffProfile.userId;
    if (!lineUserId || !window.supabase || typeof window.supabase.createClient !== 'function') return { ok: false, reason: 'not_ready' };
    try {
        const client = getLineAuthClient();
        const { data } = await client.auth.getSession();
        const current = data && data.session;
        const currentLine = current && current.user && current.user.app_metadata ? current.user.app_metadata.line_user_id : null;
        if (current && currentLine === lineUserId) {
            // 本機存的 session 不代表伺服器還認：問一次 Auth（帳號被刪／refresh 失效 → 清掉重換）
            const check = await client.auth.getUser().catch((e) => ({ error: e }));
            if (check && !check.error && check.data && check.data.user && check.data.user.id === current.user.id) {
                lineAuthLog('reused', { user: current.user.id });
                return { ok: true, reason: 'reused' };
            }
            await client.auth.signOut({ scope: 'local' }).catch(() => {});
            lineAuthLog('stale_session_cleared');
        } else if (current) {
            // 同一台裝置換了 LINE 帳號（或舊 session 不屬於這個 LINE 帳號）→ 只清本機，不動伺服器上的 session
            await client.auth.signOut({ scope: 'local' }).catch(() => {});
            lineAuthLog('mismatch_signed_out');
        }
        if (lineAuthBackoffActive()) return { ok: false, reason: 'backoff' };

        const accessToken = getLiffAccessTokenSafe();
        if (!accessToken) return { ok: false, reason: 'no_liff_token' };
        const res = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/line-auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + CONFIG.SUPABASE_ANON_KEY },
            body: JSON.stringify({ liff_access_token: accessToken })
        });
        const out = await res.json().catch(() => null);
        if (!out || !out.ok) {
            const code = (out && out.code) || ('http_' + res.status);
            lineAuthSetBackoff(code);
            lineAuthLog('failed', { code });
            return { ok: false, reason: code };
        }
        let setResult;
        if (out.mode === 'token_hash' && out.token_hash) {
            setResult = await client.auth.verifyOtp({ token_hash: out.token_hash, type: out.verify_type || 'magiclink' });
        } else if (out.session && out.session.access_token && out.session.refresh_token) {
            setResult = await client.auth.setSession({ access_token: out.session.access_token, refresh_token: out.session.refresh_token });
        } else {
            lineAuthSetBackoff('invalid_response');
            lineAuthLog('failed', { code: 'invalid_response' });
            return { ok: false, reason: 'invalid_response' };
        }
        const user = setResult && setResult.data && (setResult.data.user || (setResult.data.session && setResult.data.session.user));
        const gotLine = user && user.app_metadata ? user.app_metadata.line_user_id : null;
        if ((setResult && setResult.error) || gotLine !== lineUserId) {
            // 拿到的不是這個 LINE 帳號的 session → 不留
            await client.auth.signOut({ scope: 'local' }).catch(() => {});
            lineAuthSetBackoff('mismatch');
            lineAuthLog('failed', { code: setResult && setResult.error ? 'set_session_error' : 'mismatch' });
            return { ok: false, reason: 'mismatch' };
        }
        lineAuthLog('established', { user: user.id, created: !!out.created, mode: out.mode || 'session' });
        // 記錄用：確認 DB 端從 JWT 讀得到 line_user_id（138 的 line_auth_whoami；失敗不影響）
        Promise.resolve(client.rpc('line_auth_whoami')).then((w) => {
            const ok = !!(w && w.data && w.data.line_user_id === lineUserId);
            lineAuthLog(ok ? 'verified_in_db' : 'db_check_failed', { user: user.id });
        }).catch(() => {});
        return { ok: true, reason: 'established' };
    } catch (e) {
        lineAuthSetBackoff('error');
        lineAuthLog('failed', { code: 'exception', message: e && e.message ? e.message : String(e) });
        return { ok: false, reason: 'exception' };
    }
}

// 同一頁只跑一次；呼叫端不 await（不拖慢頁面）
function startLineAuthSession() {
    if (!_lineAuthPromise) _lineAuthPromise = establishLineAuthSession();
    return _lineAuthPromise;
}
window.startLineAuthSession = startLineAuthSession;
// Phase 2 用：取得目前的 LINE session（沒有就 null）
window.getLineAuthSession = async function() {
    if (!_lineAuthClient) return null;
    try { const { data } = await _lineAuthClient.auth.getSession(); return (data && data.session) || null; } catch (e) { return null; }
};

// ===== 核心工具函數 =====

// 補打卡可回溯期間（含當天）：7 = 今天 + 前 6 天
const MAKEUP_PUNCH_WINDOW_DAYS = 7;
window.MAKEUP_PUNCH_WINDOW_DAYS = MAKEUP_PUNCH_WINDOW_DAYS;

// 取得台灣時間 YYYY-MM-DD
function getTaiwanDate(offsetDays = 0) {
    const date = new Date();
    date.setDate(date.getDate() + offsetDays);
    return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
}

// 取得台灣時間 HH:MM（24 小時制，供 <input type="time"> 字串比對）
// hourCycle h23：部分 WebKit 用 hour12:false 會把午夜輸出成 24:xx，字串比大小會失效
function getTaiwanTimeHM() {
    const hm = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
    return hm.replace(/^24:/, '00:');
}

// 任意 Date 物件 → YYYY-MM-DD（本地時區，避免 toISOString UTC 偏移）
function fmtDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// 貨幣顯示格式化（NT$ 千分位）
function formatNT(n) { return 'NT$ ' + Math.abs(Math.round(n)).toLocaleString(); }

// 金額輸入框千分位格式化（綁定到 input 事件）
function formatMoneyInput(el) {
    if (!el || el._moneyFormatted) return;
    el._moneyFormatted = true;
    el.addEventListener('input', function() {
        const raw = this.value.replace(/[^\d]/g, '');
        this.value = raw ? parseInt(raw, 10).toLocaleString() : '';
    });
}

// 解析帶逗點的金額字串為數字
function parseMoney(str) {
    if (typeof str === 'number') return str;
    return parseFloat(String(str || '0').replace(/[^\d.-]/g, '')) || 0;
}

// 將數字格式化為千分位字串（不含 NT$ 前綴）
function toMoneyStr(n) {
    if (!n && n !== 0) return '';
    return Math.round(Number(n)).toLocaleString();
}

// 計算距離 (Haversine)
function calculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371e3; 
    const φ1 = lat1 * Math.PI/180;
    const φ2 = lat2 * Math.PI/180;
    const Δφ = (lat2-lat1) * Math.PI/180;
    const Δλ = (lon2-lon1) * Math.PI/180;

    const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ/2) * Math.sin(Δλ/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

    return R * c;
}

// 狀態顯示（預設純文字，useHTML=true 時允許 HTML）
function showStatus(el, type, msg, useHTML = false) {
    if (!el) return;
    el.className = `status-box show ${type}`;
    if (useHTML) { el.innerHTML = msg; } else { el.textContent = msg; }
}

// [BUG FIX] Toast — 改進：避免重疊、限制同時顯示數量
function showToast(msg) { 
    // 移除舊的 toast 避免堆疊
    const oldToasts = document.querySelectorAll('.toast');
    if (oldToasts.length > 2) {
        oldToasts[0].remove();
    }
    
    const text = String(msg ?? '');
    const displayMs = text.length > 32 ? 6000 : 3000;
    const t = document.createElement('div'); 
    t.className = 'toast'; 
    t.textContent = text;
    t.style.animation = `toastIn 0.3s ease, toastOut 0.3s ease ${displayMs - 500}ms forwards`;
    document.body.appendChild(t); 
    setTimeout(() => {
        if (t.parentNode) t.remove();
    }, displayMs);
}

// 按鈕 loading 狀態（防重複提交）
function setBtnLoading(btn, loading, originalText) {
    if (!btn) return;
    if (loading) {
        btn._originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = '⏳ 處理中...';
        btn.style.opacity = '0.6';
    } else {
        btn.disabled = false;
        btn.textContent = originalText || btn._originalText || '提交';
        btn.style.opacity = '1';
    }
}

// HTML 跳脫（防 XSS，含引號）
function escapeHTML(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// XSS 防護簡寫（供 HTML 模板使用）
function esc(str) {
    if (str == null) return '';
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
window.esc = esc; // 供全域使用

// 動態填入年度選項（當年 + 前2年）
function populateYearSelect(selectId) {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    const now = new Date();
    const currentYear = now.toLocaleString('en-US', { timeZone: 'Asia/Taipei', year: 'numeric' });
    for (let y = parseInt(currentYear); y >= parseInt(currentYear) - 2; y--) {
        const opt = document.createElement('option');
        opt.value = y;
        opt.textContent = y;
        sel.appendChild(opt);
    }
}

// 友善錯誤訊息
function friendlyError(err) {
    const msg = err?.message || String(err);
    if (msg.includes('fetch') || msg.includes('network') || msg.includes('Failed')) {
        return '網路連線異常，請檢查網路後重試';
    }
    if (msg.includes('timeout')) return '連線逾時，請稍後再試';
    if (msg.includes('permission') || msg.includes('denied')) return '權限不足';
    if (msg.includes('not found') || msg.includes('404')) return '找不到資料';
    return msg;
}

// ===== 用戶狀態 =====
async function checkUserStatus() {
    const loadingEl = document.getElementById('loadingPage');
    if (loadingEl) loadingEl.style.display = 'flex';

    try {
        // === 先檢查是否為平台管理員 ===
        const { data: padmin } = await sb.from('platform_admins')
            .select('id, name, line_user_id')
            .eq('line_user_id', liffProfile.userId)
            .eq('is_active', true)
            .maybeSingle();

        if (padmin) {
            isPlatformAdmin = true;
            window.isPlatformAdmin = true;
            currentPlatformAdmin = padmin;
            // 載入可管理公司列表（含 role）
            const { data: pac } = await sb.from('platform_admin_companies')
                .select('company_id, role, companies(id, name, features, status, industry)')
                .eq('platform_admin_id', padmin.id)
                .limit(50);
            managedCompanies = (pac || []).map(r => ({
                id: r.company_id,
                name: r.companies?.name || '未命名',
                features: r.companies?.features || null,
                status: r.companies?.status || 'active',
                industry: r.companies?.industry || 'general',
                role: r.role
            }));

            // 恢復上次選擇的公司（sessionStorage）
            const savedCompanyId = sessionStorage.getItem('selectedCompanyId');
            const savedCompany = savedCompanyId && managedCompanies.find(c => c.id === savedCompanyId);
            const selected = savedCompany || managedCompanies[0];

            if (!selected) {
                if (loadingEl) loadingEl.style.display = 'none';
                showToast('⚠️ 尚無可管理的公司');
                return false;
            }

            if (selected) {
                currentCompanyId = selected.id;
                currentCompanyFeatures = selected.features;
                currentCompanyName = selected.name;
                currentCompanyIndustry = selected.industry || 'general';
                window.currentCompanyId = currentCompanyId;
                sessionStorage.setItem('selectedCompanyId', selected.id);
            }

            // 先查員工 + 設定（並行），再查考勤（需要 currentEmployee.id）
            const [empResult] = await Promise.all([
                sb.from('employees')
                    .select('id, name, role, department, position, employee_number, line_user_id, company_id, is_active, hire_date, is_kiosk, no_checkin, gps_relaxed, preferred_language')
                    .eq('line_user_id', liffProfile.userId)
                    .eq('company_id', currentCompanyId)
                    .maybeSingle(),
                loadSettings()
            ]);
            const empData = empResult.data;

            currentEmployee = empData || {
                id: null,
                name: padmin.name,
                role: 'admin',
                department: '平台管理',
                position: '平台管理員',
                employee_number: 'PA-001',
                line_user_id: padmin.line_user_id,
                company_id: currentCompanyId,
                preferred_language: 'zh-TW'
            };
            window.currentEmployee = currentEmployee;
            window.EmployeeI18N?.initEmployeeLanguage(currentEmployee);

            // 現在 currentEmployee 已設定，可以查考勤
            if (currentEmployee.id) await checkTodayAttendance();
            if (loadingEl) loadingEl.style.display = 'none';
            updateUserInfo(currentEmployee);
            // 顯示公司名稱
            const hcn = document.getElementById('homeCompanyName');
            if (hcn && currentCompanyName) { hcn.textContent = currentCompanyName; hcn.style.display = 'block'; }
            return true;
        }

        // === 一般員工流程（支援多公司） ===
        // 一次查出該 LINE user 所有員工記錄 + 對應公司資料
        const { data: allRows, error } = await sb.from('employees')
            .select('id, name, role, department, position, employee_number, line_user_id, company_id, is_active, status, hire_date, is_kiosk, no_checkin, preferred_language, companies(name, features, status, industry)')
            .eq('line_user_id', liffProfile.userId);

        if (error) {
            console.error('查詢員工記錄失敗:', error);
            if (loadingEl) loadingEl.style.display = 'none';
            return false;
        }

        const rows = allRows || [];
        if (rows.length === 0) {
            if (loadingEl) loadingEl.style.display = 'none';
            return false; // 未綁定
        }

        // 僅保留已啟用的員工記錄
        const activeRows = rows.filter(r => r.is_active && r.status !== 'pending');

        // 供首頁「切換公司」入口使用（只有一家時前端不會顯示切換鈕）
        window.myCompanyOptions = activeRows.map(r => ({
            id: r.company_id,
            name: r.companies?.name || '未命名公司',
            role: r.role
        }));

        if (activeRows.length === 0) {
            // 有記錄但都是 pending / inactive → 顯示等待審核畫面
            window._pendingEmployeeStatus = rows[0].status || 'pending';
            if (loadingEl) loadingEl.style.display = 'none';
            return false;
        }

        let selected = null;
        if (activeRows.length === 1) {
            selected = activeRows[0];
        } else {
            // 2+ 家公司：先看 sessionStorage 有沒有上次選擇
            const saved = sessionStorage.getItem('selectedCompanyId');
            if (saved) selected = activeRows.find(r => r.company_id === saved) || null;

            if (!selected) {
                if (typeof window.showCompanySelector === 'function') {
                    // 顯示公司選擇 overlay（index.html 有這支函數），等使用者點擊
                    selected = await window.showCompanySelector(activeRows);
                } else {
                    // 子頁面沒有 selector UI → 導回 index.html 選公司，選完自動回到原頁
                    if (loadingEl) loadingEl.style.display = 'none';
                    const backTo = window.location.pathname.split('/').pop() + window.location.search + window.location.hash;
                    window.location.href = /^index\.html/.test(backTo) || !backTo
                        ? 'index.html'
                        : 'index.html?next=' + encodeURIComponent(backTo);
                    return false;
                }
            }
            if (selected) sessionStorage.setItem('selectedCompanyId', selected.company_id);
        }

        if (!selected) {
            if (loadingEl) loadingEl.style.display = 'none';
            return false;
        }

        currentEmployee = selected;
        currentCompanyId = selected.company_id || null;
        window.currentCompanyId = currentCompanyId;
        window.currentEmployee = currentEmployee;
        window.EmployeeI18N?.initEmployeeLanguage(currentEmployee);

        // 用 JOIN 帶回的公司資料，省掉額外一次查詢
        if (selected.companies) {
            currentCompanyFeatures = selected.companies.features || null;
            currentCompanyName = selected.companies.name || null;
            currentCompanyIndustry = selected.companies.industry || 'general';
        }

        if (currentCompanyId) {
            await Promise.all([
                loadSettings(),
                checkTodayAttendance()
            ]);
        }

        if (loadingEl) loadingEl.style.display = 'none';
        updateUserInfo(selected);
        return true;
    } catch (err) {
        console.error('檢查用戶狀態失敗:', err);
        if (loadingEl) loadingEl.style.display = 'none';
        return false;
    }
}

// 更新用戶資訊
function updateUserInfo(data) {
    const userNameEl = document.getElementById('userName');
    const userDeptEl = document.getElementById('userDept');
    const userIdEl = document.getElementById('userId');
    const avatarEl = document.getElementById('userAvatar');
    
    if (userNameEl) userNameEl.textContent = data.name;
    if (userDeptEl) userDeptEl.textContent = `${data.department || '-'} ${data.position || ''}`;
    if (userIdEl) userIdEl.textContent = `ID: ${data.employee_number}`;
    
    if (avatarEl) {
        if (liffProfile?.pictureUrl) {
            avatarEl.style.backgroundImage = `url(${liffProfile.pictureUrl})`;
            avatarEl.style.backgroundSize = 'cover'; 
            avatarEl.textContent = '';
        } else {
            avatarEl.textContent = data.name?.charAt(0) || '?';
        }
    }
}

// ===== 系統設定（含快取） =====
let _settingsCache = null; // { key: value, ... }
const PUNCH_VERIFIED_ROLLOUT_KEY = 'punch_verified_rollout';
const PUNCH_VERIFIED_ROLLOUT_DEFAULT = Object.freeze({ mode: 'off', pilot_employee_ids: [] });

// 前端不保存秘密設定（126／127）：LINE Channel token 只在伺服器端使用。
// 127 套用前 DB 仍讀得到這列 → 讀到就丟掉，不放進記憶體或 sessionStorage。
const SECRET_SETTING_KEYS = ['line_messaging_api'];
function stripSecretSettings(cache) {
    if (cache && typeof cache === 'object') {
        SECRET_SETTING_KEYS.forEach(k => { delete cache[k]; });
        // 薪酬密碼（136／137）：比對改在伺服器端，前端只需要知道「有沒有設」。
        // 137 套用前 DB 仍存明碼 → 讀到就只留 configured，不放進記憶體或 sessionStorage。
        if (Object.prototype.hasOwnProperty.call(cache, 'payroll_password')) {
            const v = cache.payroll_password;
            cache.payroll_password = { configured: !!(v && typeof v === 'object' && (v.configured === true || (typeof v.password === 'string' && v.password !== ''))) };
        }
    }
    return cache;
}

async function loadSettings(forceRefresh) {
    try {
        const _loadCompanyId = window.currentCompanyId || window.currentEmployee?.company_id || currentEmployee?.company_id;

        // 優先從 sessionStorage 讀取快取（跨頁共用，減少 API 呼叫）
        // feature_visibility 不快取，每次從 DB 讀最新值
        if (!forceRefresh) {
            const cached = sessionStorage.getItem('system_settings_cache');
            if (cached) {
                try {
                    _settingsCache = stripSecretSettings(JSON.parse(cached));
                    // 打卡 rollout 必須每次按公司讀最新值，不能沿用跨頁 session 快取。
                    delete _settingsCache[PUNCH_VERIFIED_ROLLOUT_KEY];
                    officeLocations = _settingsCache['office_locations'] || [];
                } catch(e) { sessionStorage.removeItem('system_settings_cache'); }
                // 即使有快取，也要從 DB 讀取最新的功能顯示與打卡 rollout。
                if (_loadCompanyId) {
                    try {
                        const { data: freshSettings } = await sb.from('system_settings')
                            .select('key, value')
                            .eq('company_id', _loadCompanyId)
                            .in('key', ['feature_visibility', PUNCH_VERIFIED_ROLLOUT_KEY]);
                        (freshSettings || []).forEach(row => { _settingsCache[row.key] = row.value; });
                    } catch(e) { console.error('讀取即時設定失敗:', e); }
                }
                return;
            }
        }

        // 一次查出所有 system_settings，避免多次查詢
        if (!_loadCompanyId) return;
        const { data, error } = await sb.from('system_settings')
            .select('key, value')
            .eq('company_id', _loadCompanyId)
            .limit(100);
        if (!error && data) {
            _settingsCache = {};
            data.forEach(row => { _settingsCache[row.key] = row.value; });
            stripSecretSettings(_settingsCache);
            officeLocations = _settingsCache['office_locations'] || [];
            // 寫入 sessionStorage，排除 feature_visibility（確保每次從 DB 讀最新值）
            try {
                const cacheToStore = { ..._settingsCache };
                delete cacheToStore['feature_visibility'];
                delete cacheToStore[PUNCH_VERIFIED_ROLLOUT_KEY];
                sessionStorage.setItem('system_settings_cache', JSON.stringify(cacheToStore));
            } catch(e) { console.error('寫入 sessionStorage 快取失敗:', e); }
        }
    } catch (e) {
        console.error('載入設定失敗', e);
    }
}

// 清除設定快取（管理員修改設定後呼叫）
function invalidateSettingsCache() {
    _settingsCache = null;
    try { sessionStorage.removeItem('system_settings_cache'); } catch(e) { console.error('清除 sessionStorage 快取失敗:', e); }
}

// 從快取取得 system_settings 的值，避免重複查詢 DB
function getCachedSetting(key) {
    return _settingsCache ? _settingsCache[key] : null;
}

function normalizePunchVerifiedRollout(value) {
    let parsed = value;
    if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch (_) { return { ...PUNCH_VERIFIED_ROLLOUT_DEFAULT }; }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ...PUNCH_VERIFIED_ROLLOUT_DEFAULT };
    }
    const mode = ['off', 'pilot', 'on'].includes(parsed.mode) ? parsed.mode : 'off';
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const pilotIds = Array.isArray(parsed.pilot_employee_ids)
        ? [...new Set(parsed.pilot_employee_ids.filter(id => typeof id === 'string' && uuidRe.test(id)))]
        : [];
    return { mode, pilot_employee_ids: pilotIds };
}

function getPunchVerifiedRollout() {
    return normalizePunchVerifiedRollout(getCachedSetting(PUNCH_VERIFIED_ROLLOUT_KEY));
}

function shouldUsePunchVerified(employeeId) {
    const rollout = getPunchVerifiedRollout();
    const id = employeeId || window.currentEmployee?.id || currentEmployee?.id || null;
    if (rollout.mode === 'on') return !!id;
    return rollout.mode === 'pilot' && !!id && rollout.pilot_employee_ids.includes(id);
}

window.PUNCH_VERIFIED_ROLLOUT_KEY = PUNCH_VERIFIED_ROLLOUT_KEY;
window.PUNCH_VERIFIED_ROLLOUT_DEFAULT = PUNCH_VERIFIED_ROLLOUT_DEFAULT;
window.normalizePunchVerifiedRollout = normalizePunchVerifiedRollout;
window.getPunchVerifiedRollout = getPunchVerifiedRollout;
window.shouldUsePunchVerified = shouldUsePunchVerified;

// 統一儲存 system_settings（126 起經 line-push Edge Function 驗 LIFF 身分 → admin_save_setting；
// 127 起前端不能直接寫表）。失敗會 throw（以前寫入被擋也會顯示「已儲存」），呼叫端要 try/catch 顯示錯誤。
async function saveSetting(key, value, description) {
    const companyId = window.currentCompanyId || window.currentEmployee?.company_id || currentEmployee?.company_id;
    if (!companyId) { console.warn('saveSetting: no companyId'); throw new Error('目前公司資料尚未就緒'); }
    if (SECRET_SETTING_KEYS.includes(key)) throw new Error('LINE 設定請用 saveLineMessagingConfig 儲存');

    const result = await callVerifiedAction('save_setting', {
        company_id: companyId,
        key,
        value: value === undefined ? null : value,
        description: description || key
    });
    if (!result.ok) {
        console.error('saveSetting 失敗:', key, result.code);
        throw new Error(result.message || '設定儲存失敗');
    }

    invalidateSettingsCache();
    await loadSettings(true);
}

// 一次存多個設定（一次 LIFF 驗證、一次重讀快取）：items = [{ key, value, description }]
// 失敗會 throw，訊息帶第一個失敗的 key
async function saveSettings(items) {
    const companyId = window.currentCompanyId || window.currentEmployee?.company_id || currentEmployee?.company_id;
    if (!companyId) throw new Error('目前公司資料尚未就緒');
    const list = (items || []).map(i => ({ key: i.key, value: i.value === undefined ? null : i.value, description: i.description || i.key }));
    if (list.some(i => SECRET_SETTING_KEYS.includes(i.key))) throw new Error('LINE 設定請用 saveLineMessagingConfig 儲存');
    const result = await callVerifiedAction('save_settings', { company_id: companyId, items: list });
    if (!result.ok) {
        const failedKey = result.data && result.data.failed_key ? '（' + result.data.failed_key + '）' : '';
        throw new Error((result.message || '設定儲存失敗') + failedKey);
    }
    invalidateSettingsCache();
    await loadSettings(true);
}

// 新公司初始化預設設定
async function initCompanySettings(companyId) {
    const defaults = [
        { key: 'feature_visibility', value: {leave:true, attendance:true, salary:true, lunch:true, fieldwork:true, sales_target:true, store_ordering:true, booking:true, loyalty:true}, description: '功能開關（第二層，業主微調）' },
        { key: 'work_hours', value: {start:'08:00', end:'18:00', break:60}, description: '工作時間' },
        { key: 'check_in_radius', value: {meters:1000}, description: '打卡距離' },
        { key: 'departments', value: ['管理部','生產部','業務部','倉管部'], description: '部門列表' }
    ];
    // 舊行為是「只新增、不覆蓋」（insert 撞 unique 就略過）；RPC 是 upsert，所以先查已有哪些 key
    const { data: existingRows } = await sb.from('system_settings')
        .select('key').eq('company_id', companyId).in('key', defaults.map(d => d.key));
    const existingKeys = (existingRows || []).map(r => r.key);
    for (const d of defaults) {
        if (existingKeys.includes(d.key)) continue;
        const r = await callVerifiedAction('save_setting', { company_id: companyId, key: d.key, value: d.value, description: d.description });
        if (!r.ok) console.warn('初始化設定失敗', d.key, r.code);
    }
}

// ===== GPS 功能 =====
const COMMON_GPS_STORAGE_KEY = 'last_gps_location';
const COMMON_GPS_HOME_MAX_ACCURACY_M = 500;
const COMMON_GPS_HOME_QUICK_FALLBACK_MS = 4000;
const COMMON_GPS_HOME_WATCH_TIMEOUT_MS = 15000;
const COMMON_GPS_CACHE_TTL_MS = 600000;
let commonGpsRequestPromise = null;
let commonGpsWatchId = null;
let commonGpsWatchTimer = null;
let commonGpsBestLocation = null;
const commonGpsListeners = new Set();

function saveCommonGpsLocation(loc) {
    try {
        localStorage.setItem(COMMON_GPS_STORAGE_KEY, JSON.stringify({ ...loc, ts: Date.now() }));
    } catch(e) {}
}

function readCommonGpsLocation(maxAgeMs = COMMON_GPS_CACHE_TTL_MS) {
    try {
        const raw = localStorage.getItem(COMMON_GPS_STORAGE_KEY);
        if (!raw) return null;
        const loc = JSON.parse(raw);
        const age = Date.now() - Number(loc.ts || 0);
        if (age > maxAgeMs) return null;
        if (!Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) return null;
        return loc;
    } catch(e) {
        return null;
    }
}

function commonLocationFromPosition(position) {
    const coords = position?.coords || {};
    return {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy
    };
}

function commonHasValidLocation(loc) {
    return !!loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude);
}

function commonHasUsableAccuracy(loc) {
    return commonHasValidLocation(loc)
        && Number.isFinite(loc.accuracy)
        && loc.accuracy <= COMMON_GPS_HOME_MAX_ACCURACY_M;
}

function commonLocationIsBetter(candidate, current) {
    if (!commonHasValidLocation(candidate)) return false;
    if (!commonHasValidLocation(current)) return true;
    if (!Number.isFinite(current.accuracy)) return true;
    return Number.isFinite(candidate.accuracy) && candidate.accuracy < current.accuracy;
}

function commonNotifyGpsListeners(loc, isRefining = false) {
    commonGpsListeners.forEach(listener => {
        try {
            listener(loc, isRefining);
        } catch(e) {
            console.warn('GPS listener failed:', e);
        }
    });
}

function commonCommitGpsLocation(loc, isRefining = false) {
    if (!commonHasValidLocation(loc)) return null;
    cachedLocation = loc;
    commonGpsBestLocation = loc;
    saveCommonGpsLocation(loc);
    commonNotifyGpsListeners(loc, isRefining);
    return loc;
}

function commonStopGpsWatch() {
    if (commonGpsWatchId !== null && navigator.geolocation?.clearWatch) {
        navigator.geolocation.clearWatch(commonGpsWatchId);
        commonGpsWatchId = null;
    }
    if (commonGpsWatchTimer) {
        clearTimeout(commonGpsWatchTimer);
        commonGpsWatchTimer = null;
    }
}

function commonRequestGps(options = {}) {
    const allowPreciseWatch = options.allowPreciseWatch !== false;
    const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : null;
    if (onUpdate) commonGpsListeners.add(onUpdate);

    const releaseListener = () => {
        if (onUpdate) commonGpsListeners.delete(onUpdate);
    };

    const existing = cachedLocation || readCommonGpsLocation();
    if (commonHasValidLocation(existing)) {
        commonCommitGpsLocation(existing, allowPreciseWatch && !commonHasUsableAccuracy(existing));
        if (commonHasUsableAccuracy(existing) || !allowPreciseWatch) {
            releaseListener();
            return Promise.resolve(existing);
        }
    }

    if (commonGpsRequestPromise) {
        return commonGpsRequestPromise.finally(releaseListener);
    }

    if (!navigator.geolocation?.getCurrentPosition) {
        releaseListener();
        return Promise.reject(new Error('geolocation_unavailable'));
    }

    commonGpsRequestPromise = new Promise((resolve, reject) => {
        let settled = false;
        let quickDone = false;

        const finish = (loc) => {
            if (settled) return;
            settled = true;
            commonStopGpsWatch();
            const finalLoc = commonCommitGpsLocation(loc, false);
            commonGpsRequestPromise = null;
            if (finalLoc) resolve(finalLoc);
            else reject(new Error('gps_no_location'));
        };

        const fail = (error) => {
            if (settled) return;
            settled = true;
            commonStopGpsWatch();
            commonGpsRequestPromise = null;
            reject(error);
        };

        const startPreciseWatch = (initialLocation = null) => {
            if (settled) return;
            if (initialLocation && commonLocationIsBetter(initialLocation, commonGpsBestLocation)) {
                commonCommitGpsLocation(initialLocation, !commonHasUsableAccuracy(initialLocation));
            }
            if (!allowPreciseWatch) {
                finish(commonGpsBestLocation || initialLocation);
                return;
            }
            if (commonHasUsableAccuracy(commonGpsBestLocation)) {
                finish(commonGpsBestLocation);
                return;
            }
            if (commonGpsWatchId !== null) return;
            if (!navigator.geolocation?.watchPosition) {
                if (commonGpsBestLocation) finish(commonGpsBestLocation);
                else fail(new Error('watch_position_unavailable'));
                return;
            }

            commonGpsWatchId = navigator.geolocation.watchPosition(
                position => {
                    const loc = commonLocationFromPosition(position);
                    if (!commonHasValidLocation(loc)) return;
                    if (commonLocationIsBetter(loc, commonGpsBestLocation)) {
                        commonCommitGpsLocation(loc, !commonHasUsableAccuracy(loc));
                    }
                    if (commonHasUsableAccuracy(loc)) finish(loc);
                },
                error => {
                    if (error?.code === 1) fail(error);
                },
                { enableHighAccuracy: true, maximumAge: 0, timeout: COMMON_GPS_HOME_WATCH_TIMEOUT_MS }
            );

            commonGpsWatchTimer = setTimeout(() => {
                if (commonGpsBestLocation) finish(commonGpsBestLocation);
                else fail(new Error('gps_timeout'));
            }, COMMON_GPS_HOME_WATCH_TIMEOUT_MS);
        };

        const quickFallbackTimer = setTimeout(() => {
            if (!quickDone) startPreciseWatch();
        }, COMMON_GPS_HOME_QUICK_FALLBACK_MS);

        navigator.geolocation.getCurrentPosition(
            position => {
                quickDone = true;
                clearTimeout(quickFallbackTimer);
                const loc = commonLocationFromPosition(position);
                if (commonHasUsableAccuracy(loc)) finish(loc);
                else startPreciseWatch(loc);
            },
            error => {
                quickDone = true;
                clearTimeout(quickFallbackTimer);
                if (error?.code === 1) fail(error);
                else startPreciseWatch();
            },
            { timeout: 5000, enableHighAccuracy: false, maximumAge: COMMON_GPS_CACHE_TTL_MS }
        );
    }).finally(releaseListener);

    return commonGpsRequestPromise;
}

function commonRenderHomeLocationStatus(el, loc, isRefining = false) {
    cachedLocation = loc;
    saveCommonGpsLocation(loc);

    let foundLocation = null;
    let minDistance = Infinity;

    for (const office of officeLocations) {
        const dist = calculateDistance(
            cachedLocation.latitude, cachedLocation.longitude,
            office.lat, office.lng
        );
        if (dist <= office.radius && dist < minDistance) {
            minDistance = dist;
            foundLocation = office.name;
        }
    }

    if (isRefining) {
        const accuracy = Number.isFinite(loc.accuracy) ? Math.round(loc.accuracy) : '-';
        el.className = 'location-status loading';
        el.innerHTML = `<div class="dot"></div><span>正在取得精準定位...目前精度 ${accuracy} 公尺</span>`;
        return;
    }

    el.className = 'location-status ready';
    if (foundLocation) {
        el.innerHTML = `<div class="dot" style="background:#10b981;"></div><span>📍 定位：${escapeHTML(foundLocation)}</span>`;
    } else if (!commonHasUsableAccuracy(loc)) {
        const accuracy = Number.isFinite(loc.accuracy) ? Math.round(loc.accuracy) : '-';
        el.innerHTML = `<div class="dot" style="background:#f59e0b;"></div><span>📍 已取得座標，精度 ${accuracy} 公尺，打卡頁會再校準</span>`;
    } else {
        el.innerHTML = `<div class="dot" style="background:#f59e0b;"></div><span>⚠️ 已定位，但不在打卡範圍</span>`;
    }
}

function preloadGPSWithPrecisionWarmup(el) {
    el.className = 'location-status loading';
    el.innerHTML = '<div class="dot"></div><span>正在定位...</span>';

    const render = (loc, isRefining) => commonRenderHomeLocationStatus(el, loc, isRefining);
    commonRequestGps({ allowPreciseWatch: true, onUpdate: render })
        .then(loc => commonRenderHomeLocationStatus(el, loc, false))
        .catch(error => {
            el.className = 'location-status';
            if (error?.code === 1) {
                el.innerHTML = '<span>📍 定位權限未允許，請開啟 LINE 的「使用 App 期間」與「精確位置」</span>';
            } else {
                el.innerHTML = '<span>📍 定位較慢，可直接點打卡，打卡頁會再定位</span>';
            }
        });
}
function preloadGPS() {
    const el = document.getElementById('locationStatus');
    if (!el) return;
    preloadGPSWithPrecisionWarmup(el);
}

function getGPS() { 
    return commonRequestGps({ allowPreciseWatch: true });
}

async function loadTodayPendingMakeups(today) {
    todayPendingMakeups = [];
    window.todayPendingMakeups = todayPendingMakeups;

    if (!liffProfile?.userId || !today) return todayPendingMakeups;

    try {
        const { data, error } = await callPunchRpcWithRollout('get_my_makeup_requests', {
            p_line_user_id: liffProfile.userId,
            p_limit: 50,
            p_company_id: window.currentCompanyId || null
        }, { employeeId: currentEmployee?.id });

        if (error) throw error;

        todayPendingMakeups = (data || []).filter(r =>
            r.status === 'pending' && String(r.punch_date || '').slice(0, 10) === today
        );
        window.todayPendingMakeups = todayPendingMakeups;
    } catch (e) {
        console.warn('載入今日待審補打卡失敗:', e);
    }

    return todayPendingMakeups;
}

// ===== 考勤功能 =====
async function checkTodayAttendance() {
    if (!currentEmployee || !currentEmployee.id) return;
    try {
        const today = getTaiwanDate(0);
        const { data, error } = await sb.from('attendance')
            .select('id, check_in_time, check_out_time, total_work_hours, check_in_location, check_out_location, date, is_late, is_early_leave')
            .eq('employee_id', currentEmployee.id)
            .eq('date', today)
            .maybeSingle();

        if (error) {
            console.error('❌ 檢查考勤錯誤:', error);
            todayAttendance = null;
        } else {
            todayAttendance = data;
        }
        await loadTodayPendingMakeups(today);

        // 昨日未下班偵測：區分「跨日班」與「一般日班忘打下班」
        window._pendingCheckout = null;
        window._yesterdayForgotCheckout = null;
        if (!todayAttendance) {
            const yesterday = getTaiwanDate(-1);
            const { data: yData } = await sb.from('attendance')
                .select('id, check_in_time, check_out_time, check_in_location, date, shift_type_id, shift_types(is_overnight)')
                .eq('employee_id', currentEmployee.id)
                .eq('date', yesterday)
                .is('check_out_time', null)
                .maybeSingle();
            if (yData) {
                const isOvernight = yData.shift_types?.is_overnight === true;
                if (isOvernight) {
                    // 跨日班 → 要求先補打下班
                    window._pendingCheckout = yData;
                } else {
                    // 一般日班忘打下班 → 今天仍可正常上班打卡，僅提示補打卡
                    window._yesterdayForgotCheckout = yData;
                }
            }
        }

        updateCheckInButtons();
    } catch(e) {
        console.error(e);
    }
}

function getTodayPendingPunchState(pendingMakeups = todayPendingMakeups) {
    const rows = Array.isArray(pendingMakeups)
        ? pendingMakeups.filter(row => row && row.status === 'pending')
        : [];
    const normalizeType = row => String(row?.punch_type || '').toLowerCase();
    return {
        pendingIn: rows.find(row => ['clock_in', 'check_in'].includes(normalizeType(row))) || null,
        pendingOut: rows.find(row => ['clock_out', 'check_out'].includes(normalizeType(row))) || null
    };
}
window.getTodayPendingPunchState = getTodayPendingPunchState;

function formatPendingPunchTime(row) {
    const raw = String(row?.punch_time || '').slice(0, 5);
    return /^\d{2}:\d{2}$/.test(raw) ? raw : '';
}

function getYesterdayMissingCheckoutReminderHtml() {
    const row = window._yesterdayForgotCheckout;
    if (!row) return '';
    const yDate = String(row.date || '');
    const mdLabel = /^\d{4}-\d{2}-\d{2}$/.test(yDate) ? yDate.slice(5).replace('-', '/') : '昨日';
    return `<br>⚠️ ${escapeHTML(mdLabel)} 未打下班卡，請申請補打卡 <a href="records.html#makeup" style="color:#B91C1C;text-decoration:underline;font-weight:700;margin-left:6px;">前往補打卡</a>`;
}

function updateCheckInButtons() {
    const btnIn = document.getElementById('checkInBtn');
    const btnOut = document.getElementById('checkOutBtn');
    const statusBox = document.getElementById('checkInStatusBox');
    const lastLoc = localStorage.getItem('last_location') || '公司';
    const { pendingIn, pendingOut } = getTodayPendingPunchState();

    if (!btnIn || !btnOut || !statusBox) return;

    if (!todayAttendance && window._pendingCheckout) {
        // 跨日班：昨天有未下班記錄，必須先補打下班
        btnIn.classList.add('disabled');
        btnOut.classList.remove('disabled');
        const yLoc = window._pendingCheckout.check_in_location || lastLoc;
        showStatus(statusBox, 'info', `🌙 昨日上班中 @ ${escapeHTML(yLoc)}（待下班打卡）`);
    } else if (!todayAttendance && pendingOut) {
        // 今日下班已送待審：防止重複上班或重複送下班
        btnIn.classList.add('disabled');
        btnOut.classList.add('disabled');
        const pendingTime = formatPendingPunchTime(pendingOut);
        const timeText = pendingTime ? `（${escapeHTML(pendingTime)}）` : '';
        showStatus(statusBox, 'warning', `⏳ 今日下班卡${timeText}已送主管審核，請勿重複打卡。${getYesterdayMissingCheckoutReminderHtml()}`, true);
    } else if (!todayAttendance && pendingIn) {
        // migration 107 已允許：今日上班補卡待審時可先完成下班打卡
        btnIn.classList.add('disabled');
        btnOut.classList.remove('disabled');
        const pendingTime = formatPendingPunchTime(pendingIn);
        const timeText = pendingTime ? ` ${escapeHTML(pendingTime)}` : '';
        showStatus(statusBox, 'warning', `⏳ 今日${timeText} 上班卡待主管審核；<strong>下班按鈕已開放，可以先打下班卡。</strong>${getYesterdayMissingCheckoutReminderHtml()}`, true);
    } else if (!todayAttendance && window._yesterdayForgotCheckout) {
        // 一般日班昨日忘打下班：今天仍可正常上班打卡，同時提示補打卡
        btnIn.classList.remove('disabled');
        btnOut.classList.add('disabled');
        showStatus(statusBox, 'error', getYesterdayMissingCheckoutReminderHtml().replace(/^<br>/, ''), true);
    } else if (!todayAttendance) {
        btnIn.classList.remove('disabled');
        btnOut.classList.add('disabled');
        showStatus(statusBox, 'info', `📍 上次打卡地點：${lastLoc}`);
    } else if (todayAttendance.check_out_time) {
        btnIn.classList.add('disabled');
        btnOut.classList.add('disabled');
        showStatus(statusBox, 'success', `✅ 今日完工 (工時 ${todayAttendance.total_work_hours?.toFixed(1) || '0'}h)`);
    } else {
        btnIn.classList.add('disabled');
        btnOut.classList.remove('disabled');
        const time = new Date(todayAttendance.check_in_time).toLocaleTimeString('zh-TW', {timeZone:'Asia/Taipei', hour:'2-digit', minute:'2-digit'});
        const locName = todayAttendance.check_in_location?.includes('(') ? todayAttendance.check_in_location.split('(')[0] : lastLoc;
        showStatus(statusBox, 'info', `🏢 上班中 @ ${locName} (${time})`);
    }
}

// ===== 綁定功能已移除 =====
// 員工登記時自動帶入 line_user_id，admin 審核通過即完成綁定

// ===== 便當功能 =====
async function loadLunchSummary() {
    const dateStr = getTaiwanDate(0);
    const lunchDateEl = document.getElementById('lunchDate');
    if (lunchDateEl && !lunchDateEl.value) lunchDateEl.value = dateStr;

    // 只統計本公司：lunch_orders 沒有 company_id，經 employees!inner 限定公司
    const companyId = window.currentCompanyId;
    if (!companyId) return;

    try {
        const { data, error } = await sb.from('lunch_orders')
            .select('id, is_vegetarian, status, employees!inner(company_id)')
            .eq('order_date', dateStr)
            .eq('employees.company_id', companyId)
            .limit(500);

        if (error) throw error;

        const orders = (data || []).filter(o => o.status === 'ordered');
        const vegCount = orders.filter(o => o.is_vegetarian).length;
        const regularCount = orders.filter(o => !o.is_vegetarian).length;

        const el = (id) => document.getElementById(id);
        if (el('totalOrders')) el('totalOrders').textContent = orders.length;
        if (el('vegCount')) el('vegCount').textContent = vegCount;
        if (el('regularCount')) el('regularCount').textContent = regularCount;
    } catch(e) {
        console.error('便當統計失敗', e);
    }
}

// ===== 請假功能 =====
// ===== 請假可用性檢查 =====
async function checkLeaveAvailability(startDate, endDate) {
    if (!currentEmployee || !sb) return { ok: true, thresholdExceeded: false, conflicts: [], maxDayConflict: 0, staffWarning: '', message: '' };
    
    try {
        // 1. 從快取讀取最大同時請假人數設定
        let maxConcurrent = 2; // 預設
        const concurrentSetting = getCachedSetting('max_concurrent_leave');
        if (concurrentSetting?.max) maxConcurrent = concurrentSetting.max;

        // 2. 由 RPC 查詢同公司、排除自己的已核准/待審重疊假單
        const { data: leaves, error: leaveError } = await callSelfRpc('get_company_leave_overlap', {
            p_company_id: window.currentCompanyId,
            p_from: startDate,
            p_to: endDate
        });
        if (leaveError) throw leaveError;

        // 3. 查詢每一天的衝突人數
        const start = new Date(startDate), end = new Date(endDate);
        const conflicts = []; // { date, count, names }
        let maxDayConflict = 0;

        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            const ds = fmtDate(d);
            const dow = d.getDay();
            if (dow === 0 || dow === 6) continue; // 週末跳過

            const dayLeaves = (leaves || []).filter(l => ds >= l.start_date && ds <= (l.end_date || l.start_date));
            const count = dayLeaves.length;
            const names = dayLeaves.map(l => l.employee_name || '同事').filter((v, i, a) => a.indexOf(v) === i);
            
            if (count > 0) {
                conflicts.push({ date: ds, count, names });
            }
            if (count > maxDayConflict) maxDayConflict = count;
        }

        // 4. 查排班資料，看該日是否人手不足（用 count 避免拉全部員工資料）
        let staffWarning = '';
        try {
            const { count: totalCount } = await sb.from('employees').select('id', { count: 'exact', head: true }).eq('company_id', window.currentCompanyId).eq('is_active', true);

            if (totalCount > 0 && maxDayConflict + 1 >= totalCount) {
                staffWarning = `⚠️ 若核准此假，最少只剩 ${totalCount - maxDayConflict - 1} 人上班`;
            }
        } catch(e) { console.warn('查詢員工人數失敗', e); }

        // 5. 判斷是否超過警告門檻；只提醒，不阻止員工送出
        const thresholdExceeded = (maxDayConflict + 1) > maxConcurrent;
        const projectedConcurrent = maxDayConflict + 1;
        const thresholdDate = conflicts.find(c => c.count >= maxConcurrent)?.date || '';

        return {
            ok: true,
            thresholdExceeded,
            maxConcurrent,
            conflicts,
            maxDayConflict,
            staffWarning,
            message: thresholdExceeded
                ? `⚠️ 人力警告：${thresholdDate} 若核准將有 ${projectedConcurrent} 人同時請假（警告門檻 ${maxConcurrent} 人），仍可送出，由主管審核`
                : conflicts.length > 0 
                    ? `💡 提醒：期間已有 ${maxDayConflict} 人請假（警告門檻 ${maxConcurrent} 人）`
                    : '✅ 該期間無人請假，可正常申請'
        };
    } catch(e) {
        console.error('檢查請假可用性失敗', e);
        return {
            ok: true,
            availabilityUnknown: true,
            thresholdExceeded: false,
            conflicts: [],
            maxDayConflict: 0,
            staffWarning: '',
            message: '⚠️ 暫時無法確認同時請假人數，仍可送出並交由主管審核'
        };
    }
}

function getLeavePeriodLabel(period) {
    const map = {
        full_day: 'leaveFullDay',
        am: 'leaveAM',
        pm: 'leavePM',
        hourly: 'hourlyLeave'
    };
    const key = map[period || 'full_day'] || 'leaveFullDay';
    return typeof tEmployee === 'function' ? tEmployee(key) : key;
}

function getLeaveTypeLabel(type, full = false) {
    const map = {
        annual: full ? 'leaveAnnualFull' : 'leaveAnnualShort',
        sick: 'leaveSick',
        personal: 'leavePersonal',
        compensatory: 'leaveCompensatory',
        maternity: 'leaveMaternity',
        marriage: 'leaveMarriage'
    };
    const key = map[type] || 'leaveUnknown';
    return typeof tEmployee === 'function' ? tEmployee(key) : key;
}

function leaveTimeToMinutes(value) {
    if (typeof value !== 'string') return null;
    const match = value.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
}

function formatLeaveTimeRange(leave) {
    if (leave?.leave_period !== 'hourly' || !leave.leave_start_time || !leave.leave_end_time) return '';
    return `${String(leave.leave_start_time).slice(0, 5)}–${String(leave.leave_end_time).slice(0, 5)}`;
}

// 公司午休時段（分鐘）；未設定 → null（不扣）。與 DB lunch_overlap_hours 同口徑。
function getLunchBreakMinutes() {
    if (typeof getCachedSetting !== 'function') return null;
    const start = leaveTimeToMinutes(getCachedSetting('lunch_break_start'));
    const end = leaveTimeToMinutes(getCachedSetting('lunch_break_end'));
    return start !== null && end !== null && end > start ? { start, end } : null;
}

// 起訖分鐘數扣掉午休重疊（migration 170：午休不算請假時數）
function netMinutesExcludingLunch(start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
    const lunch = getLunchBreakMinutes();
    const overlap = lunch ? Math.max(0, Math.min(end, lunch.end) - Math.max(start, lunch.start)) : 0;
    return end - start - overlap;
}

// 時數假淨分鐘；沒有起訖時間的舊資料回 null
function getHourlyLeaveMinutes(leave) {
    if (leave?.leave_period !== 'hourly') return null;
    const start = leaveTimeToMinutes(leave.leave_start_time);
    const end = leaveTimeToMinutes(leave.leave_end_time);
    return start !== null && end !== null && end > start ? netMinutesExcludingLunch(start, end) : null;
}

// 時數假換算天數，四捨五入到小數兩位（業主 2026-12-15 決定：2 小時＝0.25 天）。
// 由分鐘直接換算，不用 DB 舊資料只有一位小數的 days；整數運算避免浮點誤差，與 DB ROUND 一致。
function getHourlyLeaveDays(leave) {
    if (leave?.leave_period !== 'hourly') return null;
    const toDays = minutes => Math.round((minutes * 10) / 48) / 100;
    const minutes = getHourlyLeaveMinutes(leave);
    if (minutes !== null) return toDays(minutes);
    const hours = Number(leave.leave_hours);
    return Number.isFinite(hours) && hours > 0 ? toDays(hours * 60) : null;
}

// 已核准時數假落在工作區間 [start, end] 內的淨分鐘（不含午休）
function getLeaveOverlapMinutes(leaves, dateString, start, end) {
    return (Array.isArray(leaves) ? leaves : []).reduce((sum, leave) => {
        if (leave?.leave_period !== 'hourly' || (leave.status && leave.status !== 'approved')) return sum;
        if (String(leave.start_date || '').slice(0, 10) !== dateString) return sum;
        const ls = leaveTimeToMinutes(leave.leave_start_time);
        const le = leaveTimeToMinutes(leave.leave_end_time);
        if (ls === null || le === null) return sum;
        return sum + netMinutesExcludingLunch(Math.max(start, ls), Math.min(end, le));
    }, 0);
}

// 80 分鐘 → 「1 小時 20 分」
function formatLeaveDuration(minutes) {
    const total = Math.round(Number(minutes) || 0);
    const h = Math.floor(total / 60), m = total % 60;
    const tr = (key, fallback) => (typeof tEmployee === 'function' ? tEmployee(key) : fallback);
    return [h ? `${h} ${tr('hourUnit', '小時')}` : '', m ? `${m} ${tr('minuteUnit', '分')}` : ''].filter(Boolean).join(' ') || '0';
}

function getLeaveHoursForAudit(leave) {
    const period = leave?.leave_period || 'full_day';
    if (period === 'hourly') {
        const start = leaveTimeToMinutes(leave?.leave_start_time);
        const end = leaveTimeToMinutes(leave?.leave_end_time);
        if (start !== null && end !== null && end > start) return Math.round((netMinutesExcludingLunch(start, end) / 60) * 100) / 100;
        const legacyHours = Number(leave?.leave_hours);
        if (Number.isFinite(legacyHours) && legacyHours > 0) return legacyHours;
        const legacyDays = Number(leave?.days);
        return Number.isFinite(legacyDays) && legacyDays > 0 ? legacyDays * 8 : 0;
    }
    if (period === 'am' || period === 'pm') return 4;
    const days = Number(leave?.days);
    return Number.isFinite(days) && days > 0 ? days * 8 : 0;
}

function getTaiwanMinutesFromTimestamp(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date);
    const hour = Number(parts.find(p => p.type === 'hour')?.value);
    const minute = Number(parts.find(p => p.type === 'minute')?.value);
    return Number.isFinite(hour) && Number.isFinite(minute) ? (hour % 24) * 60 + minute : null;
}

function getLeaveAdjustedLateMinutes(checkInValue, dateString, leaves = [], shiftStartMinutes = 480) {
    const checkInMinutes = typeof checkInValue === 'number'
        ? checkInValue
        : getTaiwanMinutesFromTimestamp(checkInValue);
    if (!Number.isFinite(checkInMinutes)) return 0;

    const approved = (Array.isArray(leaves) ? leaves : []).filter(leave => {
        if (leave?.status !== 'approved') return false;
        const startDate = String(leave?.start_date || '').slice(0, 10);
        const endDate = String(leave?.end_date || leave?.start_date || '').slice(0, 10);
        return dateString >= startDate && dateString <= endDate;
    });
    if (approved.some(leave => (leave.leave_period || 'full_day') === 'full_day')) return 0;

    let coveredUntil = Number.isFinite(Number(shiftStartMinutes)) ? Number(shiftStartMinutes) : 480;
    if (approved.some(leave => leave.leave_period === 'am')) coveredUntil = Math.max(coveredUntil, 13 * 60);

    const hourlyRanges = approved
        .filter(leave => leave.leave_period === 'hourly')
        .map(leave => ({ start: leaveTimeToMinutes(leave.leave_start_time), end: leaveTimeToMinutes(leave.leave_end_time) }))
        .filter(range => range.start !== null && range.end !== null && range.end > range.start)
        .sort((a, b) => a.start - b.start);
    hourlyRanges.forEach(range => {
        if (range.start <= coveredUntil && range.end > coveredUntil) {
            coveredUntil = range.end;
        }
    });

    // 與 calculate_missing_work_hours／migration 172 相同：所有連續時數假合併後，
    // 結束落在午休內（含剛好等於午休開始）才順延到午休結束。
    const lunch = getLunchBreakMinutes();
    if (coveredUntil > Number(shiftStartMinutes)
        && lunch && coveredUntil >= lunch.start && coveredUntil < lunch.end) {
        coveredUntil = lunch.end;
    }

    return Math.max(0, checkInMinutes - coveredUntil);
}

// 172：只在讀取／統計時排除「已核准假單涵蓋的遲到」。
// 無法判斷班別或打卡時間時保留原旗標；永遠不把 false／NULL 變成 true。
function isLateAfterLeave(attendance, leaves, shiftStartMinutes, thresholdMinutes) {
    if (attendance?.is_late !== true) return false;

    const shiftStart = Number(shiftStartMinutes);
    const threshold = Number(thresholdMinutes);
    const dateString = String(attendance?.date || '').slice(0, 10);
    const checkInMinutes = getTaiwanMinutesFromTimestamp(attendance?.check_in_time);
    if (!Number.isFinite(shiftStart) || !Number.isFinite(checkInMinutes) || !dateString) return true;

    const approved = (Array.isArray(leaves) ? leaves : []).filter(leave => {
        if (leave?.status !== 'approved') return false;
        const startDate = String(leave?.start_date || '').slice(0, 10);
        const endDate = String(leave?.end_date || leave?.start_date || '').slice(0, 10);
        return startDate && dateString >= startDate && dateString <= endDate;
    });
    if (approved.length === 0) return true;

    const adjustedMinutes = getLeaveAdjustedLateMinutes(
        checkInMinutes, dateString, approved, shiftStart
    );
    // 用同一天最後一分鐘探測「假單是否真的把應到時間往後移」；不能只比較本次
    // check-in，因為 07:55 之類早於原班別的時間在兩種基準下都會得到 0。
    const adjustmentProbe = getLeaveAdjustedLateMinutes(24 * 60 - 1, dateString, approved, shiftStart);
    if (adjustmentProbe >= (24 * 60 - 1 - shiftStart)) return true;

    return adjustedMinutes > (Number.isFinite(threshold) ? Math.max(0, threshold) : 0);
}

window.leaveTimeToMinutes = leaveTimeToMinutes;
window.formatLeaveTimeRange = formatLeaveTimeRange;
window.netMinutesExcludingLunch = netMinutesExcludingLunch;
window.getHourlyLeaveMinutes = getHourlyLeaveMinutes;
window.getHourlyLeaveDays = getHourlyLeaveDays;
window.getLeaveOverlapMinutes = getLeaveOverlapMinutes;
window.formatLeaveDuration = formatLeaveDuration;
window.getLeaveHoursForAudit = getLeaveHoursForAudit;
window.getLeaveAdjustedLateMinutes = getLeaveAdjustedLateMinutes;
window.isLateAfterLeave = isLateAfterLeave;

// ===== 117：請假重疊（同一天不可重複請假）=====
// 純函式：兩段日期區間（yyyy-mm-dd 字串）是否有交集；end 缺省視同 start（單日）。
function leaveDateRangesOverlap(aStart, aEnd, bStart, bEnd) {
    if (!aStart || !bStart) return false;
    const ae = aEnd || aStart;
    const be = bEnd || bStart;
    return aStart <= be && bStart <= ae;
}

function leavePeriodLabel(period) {
    return ({ am: '上午半天', pm: '下午半天', hourly: '時數假' })[period] || '全日';
}

// 查申請者自己在該區間是否已有 pending/approved 假單（員工自查；RPC 端另有同樣的防線）
async function findMyOverlappingLeave(start, end) {
    if (!currentEmployee?.id || !window.currentCompanyId || !start) return null;
    try {
        const { data, error } = await callSelfRpc('get_my_leave_requests', {
            p_company_id: window.currentCompanyId,
            p_from: start,
            p_to: end || start,
            p_statuses: ['approved', 'pending'],
            p_limit: 5
        });
        if (error) return null;   // 查不到就交給 RPC 擋，不因此阻擋送出
        return (data || []).find(r => leaveDateRangesOverlap(start, end, r.start_date, r.end_date)) || null;
    } catch (e) {
        return null;
    }
}

function formatLeaveOverlapMessage(conflict, prefix) {
    const range = conflict.end_date && conflict.end_date !== conflict.start_date
        ? `${conflict.start_date} ~ ${conflict.end_date}` : conflict.start_date;
    const status = conflict.status === 'approved' ? '已核准' : '待審核';
    return `${prefix}（${range}，${leavePeriodLabel(conflict.leave_period)}，${status}），請勿重複送出`;
}

async function submitLeave() {
    if (!currentEmployee) return showToast('❌ 請先登入');
    const type = document.getElementById('leaveType')?.value;
    const start = document.getElementById('leaveStartDate')?.value;
    const end = document.getElementById('leaveEndDate')?.value;
    const period = document.getElementById('leavePeriod')?.value || 'full_day';
    const leaveStartTime = document.getElementById('leaveStartTime')?.value || null;
    const leaveEndTime = document.getElementById('leaveEndTime')?.value || null;
    const leaveStartMinutes = leaveTimeToMinutes(leaveStartTime);
    const leaveEndMinutes = leaveTimeToMinutes(leaveEndTime);
    const leaveMinutes = leaveStartMinutes !== null && leaveEndMinutes !== null
        ? netMinutesExcludingLunch(leaveStartMinutes, leaveEndMinutes) : 0;
    const reason = document.getElementById('leaveReason')?.value;
    if (!start || !end || !reason) return showToast('請填寫完整');

    if (new Date(end) < new Date(start)) {
        return showToast('❌ 結束日期不能早於開始日期');
    }
    if ((period === 'am' || period === 'pm' || period === 'hourly') && start !== end) {
        return showToast('❌ 半天與時數假只能選同一天');
    }
    if (period === 'hourly' && (!leaveStartTime || !leaveEndTime || leaveMinutes < 60)) {
        return showToast('❌ 時數假結束時間須晚於開始時間，且扣除午休後至少 1 小時');
    }

    const submitBtn = document.getElementById('leaveSubmitBtn');
    setBtnLoading(submitBtn, true);

    const statusEl = document.getElementById('leaveStatus');
    if (statusEl) { statusEl.className = 'status-box show info'; statusEl.textContent = '⏳ 檢查人力狀態中...'; }

    // 117：同一天不可重複請假——先查自己是否已有 pending/approved 假單（RPC 端另有同樣防線）
    const mine = await findMyOverlappingLeave(start, end);
    if (mine) {
        setBtnLoading(submitBtn, false);
        const overlapMsg = formatLeaveOverlapMessage(mine, '❌ 同一天已有請假申請');
        if (statusEl) { statusEl.className = 'status-box show error'; statusEl.textContent = overlapMsg; }
        return showToast(overlapMsg);
    }

    // 先檢查是否超過同時請假警告門檻；超過仍可送出，由主管審核
    const check = await checkLeaveAvailability(start, end);
    if ((check.thresholdExceeded || check.availabilityUnknown) && statusEl) {
        statusEl.className = 'status-box show info';
        statusEl.innerHTML = `${escapeHTML(check.message)}<br><span style="font-size:12px;color:#92400E;margin-top:4px;display:block;">申請將照常送出為待審，請主管確認當日人力。</span>`;
    }

    try {
        // 使用 SECURITY DEFINER RPC 繞過 RLS（048 SQL）
        const leavePayload = {
            p_company_id: window.currentCompanyId,
            p_leave_type: type,
            p_start_date: start,
            p_end_date: end,
            p_leave_period: period,
            p_leave_start_time: period === 'hourly' ? leaveStartTime : null,
            p_leave_end_time: period === 'hourly' ? leaveEndTime : null,
            p_reason: reason || ''
        };
        const { data: rpcResult, error: rpcError } = await callSelfRpc('submit_leave_request', leavePayload, { autoRelogin: true });
        if (rpcError) throw rpcError;
        if (rpcResult && !rpcResult.success) throw new Error(rpcResult.error);
        showToast('✅ 申請成功');
        loadLeaveHistory();
        if (statusEl) {
            const rpcDays = Number(rpcResult?.days);
            const excludedOffDays = Number(rpcResult?.excluded_off_days || 0);
            let daysNote = '';
            if (Number.isFinite(rpcDays) && rpcDays > 0) {
                daysNote = period === 'hourly'
                    ? `（計 ${formatLeaveDuration(leaveMinutes)}，${rpcDays} 天）`
                    : `（計 ${rpcDays} 天${excludedOffDays > 0 ? `，已排除 ${excludedOffDays} 天休假日` : ''}）`;
            }
            statusEl.className = 'status-box show success';
            statusEl.innerHTML = `✅ 申請已提交並等待主管審核${daysNote}`
                + (check.thresholdExceeded || check.availabilityUnknown
                    ? `<br><span style="font-size:12px;color:#B45309;font-weight:700;">${escapeHTML(check.message)}</span>`
                    : check.conflicts.length > 0
                        ? `<br><span style="font-size:12px;color:#F59E0B;">💡 提醒：期間已有 ${check.maxDayConflict} 人請假</span>`
                        : '');
        }
        if (document.getElementById('leaveReason')) document.getElementById('leaveReason').value = '';
        // 清除衝突提示
        const warn = document.getElementById('leaveConflictWarn');
        if (warn) warn.style.display = 'none';

        // 通知管理員
        const typeNames = { annual:'特休', sick:'病假', personal:'事假', compensatory:'補休', maternity:'產假', marriage:'婚假', bereavement:'喪假' };
        const periodNames = { full_day:'全日', am:'上午半天', pm:'下午半天', hourly:'小時請假' };
        const periodNote = period === 'hourly' ? `${leaveStartTime}–${leaveEndTime}（${formatLeaveDuration(leaveMinutes)}）` : (periodNames[period] || '全日');
        const staffingNote = check.thresholdExceeded ? `\n⚠️ 超過同時請假警告門檻 ${check.maxConcurrent} 人，請確認人力` : '';
        let notifyResult;
        try {
            notifyResult = await sendAdminNotify(`🔔 ${currentEmployee.name} 申請${typeNames[type]||type}（${periodNote}）\n📅 ${start} ~ ${end}\n📝 ${reason || '無附原因'}${staffingNote}`, { category: 'leave' });
        } catch (notifyError) {
            console.error('[LINE Push] 請假主管通知發生未預期錯誤');
            notifyResult = lineNotifyFailure('unexpected_error', 'LINE 通知發生未預期錯誤，請稍後重試');
        }
        if (!notifyResult?.ok) {
            const notifyMessage = notifyResult?.message || 'LINE 通知未送達，請主管直接查看待審申請';
            showToast(`⚠️ 請假已送出，但主管 LINE 通知失敗：${notifyMessage}`);
            if (statusEl) {
                statusEl.innerHTML += `<br><span style="font-size:12px;color:#B91C1C;font-weight:700;">⚠️ 主管 LINE 通知失敗：${escapeHTML(notifyMessage)}；申請資料已保留。</span>`;
            }
        } else if (notifyResult.deferred && statusEl) {
            statusEl.innerHTML += `<br><span style="font-size:12px;color:#475569;">📋 主管會在每日 09:10 的待辦彙總看到這筆申請</span>`;
        }
    } catch(e) {
        showToast('❌ 申請失敗：' + friendlyError(e));
    } finally {
        setBtnLoading(submitBtn, false, '📤 提交申請');
    }
}

async function loadLeaveHistory() {
    const list = document.getElementById('leaveHistoryList');
    if (!currentEmployee || !liffProfile || !list) return;
    try {
        // 使用 SECURITY DEFINER RPC 繞過 RLS（048 SQL）
        let records = [];
        const { data, error } = await callSelfRpc('get_leave_history', {
            p_company_id: window.currentCompanyId,
            p_limit: 10
        });
        if (error) throw error;
        if (data) records = data;
        
        if (!records || records.length === 0) { 
            list.innerHTML = '<p class="text-center-muted">尚無記錄</p>';
            return;
        }

        const statusMap = {
            'pending': typeof tEmployee === 'function' ? tEmployee('leaveStatusPending') : '⏳ 待審',
            'approved': typeof tEmployee === 'function' ? tEmployee('leaveStatusApproved') : '✅ 通過',
            'rejected': typeof tEmployee === 'function' ? tEmployee('leaveStatusRejected') : '❌ 拒絕'
        };
        const statusColor = { 'pending': '#F59E0B', 'approved': '#059669', 'rejected': '#DC2626' };

        list.innerHTML = records.map(r => `
            <div class="attendance-item" style="border-left-color:${statusColor[r.status] || '#ccc'};">
                <div class="date">
                    <span>${escapeHTML(getLeaveTypeLabel(r.leave_type))}</span>
                    <span class="badge ${r.status === 'approved' ? 'badge-success' : r.status === 'rejected' ? 'badge-danger' : 'badge-warning'}">
                        ${statusMap[r.status] || escapeHTML(r.status)}
                    </span>
                </div>
                <div class="details">
                    <span>${escapeHTML(r.start_date)} ~ ${escapeHTML(r.end_date)}</span>
                    <span>${r.leave_period === 'hourly' && getLeaveHoursForAudit(r)
                        ? `${escapeHTML(formatLeaveTimeRange(r) ? `${formatLeaveTimeRange(r)} · ` : '')}${escapeHTML(formatLeaveDuration(getHourlyLeaveMinutes(r) ?? getLeaveHoursForAudit(r) * 60))} · ${escapeHTML(typeof tEmployee === 'function' ? tEmployee('leaveDeductDays') : '扣薪天數')} ${escapeHTML(String(getHourlyLeaveDays(r) ?? Number(r.days || 0)))} ${escapeHTML(typeof tEmployee === 'function' ? tEmployee('dayUnit') : '天')}`
                        : `${r.days || 1} ${escapeHTML(typeof tEmployee === 'function' ? tEmployee('dayUnit') : '天')} · ${escapeHTML(getLeavePeriodLabel(r.leave_period))}`}</span>
                </div>
                <div class="text-sm-muted">${escapeHTML(r.reason)}</div>
                ${r.status === 'rejected' && r.rejection_reason ?
                    `<div class="rejection-box">
                        ❌ 拒絕原因：${escapeHTML(r.rejection_reason)}
                    </div>` : ''}
            </div>
        `).join('');
    } catch(e) {
        console.error(e);
        list.innerHTML = '<p class="text-center-error">載入失敗</p>';
    }
}

// ===== 補打卡申請 =====
async function submitMakeupPunch() {
    if (!currentEmployee || !liffProfile) return showToast('❌ 請先登入');
    const date = document.getElementById('mpDate')?.value;
    const type = document.getElementById('mpType')?.value; // clock_in / clock_out
    const time = document.getElementById('mpTime')?.value;
    const reasonType = document.getElementById('mpReasonType')?.value;
    const reasonText = (document.getElementById('mpReasonText')?.value || '').trim();

    if (!date || !time || !reasonType) return showToast('❌ 請填寫完整');
    if (!reasonText) return showToast('❌ 請填寫補充說明');
    if (typeof window.isValidMpTime === 'function' && !window.isValidMpTime(time)) {
        return showToast('❌ 時間格式不正確，請用 24 小時格式，例如 17:00');
    }

    const knownConflict = typeof window.getMakeupPunchConflict === 'function'
        ? window.getMakeupPunchConflict(date, type, time)
        : null;
    if (knownConflict) return showToast(knownConflict.message);

    const today = getTaiwanDate(0);
    const earliest = getTaiwanDate(-(MAKEUP_PUNCH_WINDOW_DAYS - 1));
    if (date > today) return showToast('❌ 補打卡日期不能是未來日期');
    if (date < earliest) return showToast(`❌ 補打卡限 ${MAKEUP_PUNCH_WINDOW_DAYS} 天內（最早 ${earliest}），逾期請找主管處理`);
    // 106：當天補卡不得填未來時間（否則會在上班中就記完整天工時）
    if (date === today) {
        const nowHM = getTaiwanTimeHM();
        if (time > nowHM) return showToast(`❌ 補打卡時間不能是未來時間（現在 ${nowHM}）`);
    }

    const reasonLabel = {
        'forgot': '忘記打卡',
        'phone_dead': '手機問題',
        'system_error': '系統問題',
        'busy': '現場忙碌',
        'manager_instruction': '主管指示',
        'other': '其他'
    }[reasonType] || reasonType;
    const reason = `[${reasonLabel}] ${reasonText}`;

    const statusEl = document.getElementById('mpStatus');
    const mpBtn = document.querySelector('#makeupPunchPage .btn-primary') || document.querySelector('[onclick="submitMakeupPunch()"]');
    setBtnLoading(mpBtn, true);

    try {
        // 使用 SECURITY DEFINER RPC 繞過 RLS（047 SQL）
        const { data: rpcResult, error: rpcError } = await callPunchRpcWithRollout('submit_makeup_punch', {
            p_line_user_id: liffProfile.userId,
            p_punch_date: date,
            p_punch_type: type,
            p_punch_time: time,
            p_reason: reason,
            p_note: reasonText || null,
            // 跨公司員工必須指定公司，否則 RPC 只能用 line_user_id 猜（098）
            p_company_id: window.currentCompanyId || null
        }, { employeeId: currentEmployee.id, punchType: type });

        if (rpcError) throw rpcError;
        if (rpcResult && !rpcResult.success) throw new Error(rpcResult.error);

        showToast('✅ 補打卡申請已提交');
        if (statusEl) { statusEl.className = 'status-box show success'; statusEl.textContent = '✅ 申請已提交，等待審核'; }
        loadMakeupHistory();

        // 通知管理員
        sendAdminNotify(`🔔 ${currentEmployee.name} 申請補打卡\n📅 ${date} ${type === 'clock_in' ? '上班' : '下班'} ${time}\n📝 ${reason}`, { category: 'makeup' });

        // 清空表單
        if (document.getElementById('mpReasonText')) document.getElementById('mpReasonText').value = '';
    } catch(e) {
        console.error(e);
        showToast('❌ 申請失敗：' + friendlyError(e));
    } finally {
        setBtnLoading(mpBtn, false, '📤 提交補打卡申請');
    }
}

async function loadMakeupHistory() {
    const list = document.getElementById('makeupHistoryList');
    if (!currentEmployee || !liffProfile || !list) return [];

    try {
        // 使用 RPC 繞過 RLS
        const { data } = await callPunchRpcWithRollout('get_my_makeup_requests', {
            p_line_user_id: liffProfile.userId,
            p_limit: 10,
            p_company_id: window.currentCompanyId || null
        }, { employeeId: currentEmployee.id });
        
        const requests = Array.isArray(data) ? data : [];
        if (typeof window.onMakeupHistoryLoaded === 'function') {
            window.onMakeupHistoryLoaded(requests);
        }

        if (requests.length === 0) {
            list.innerHTML = '<p class="text-center-muted-sm">尚無補打卡記錄</p>';
            return requests;
        }

        const statusMap = { 'pending': '⏳ 待審', 'approved': '✅ 通過', 'rejected': '❌ 拒絕' };
        const statusColor = { 'pending': '#F59E0B', 'approved': '#059669', 'rejected': '#DC2626' };
        const typeMap = { 'clock_in': '上班', 'clock_out': '下班' };

        list.innerHTML = requests.map(r => `
            <div class="attendance-item" style="border-left-color:${statusColor[r.status] || '#ccc'};">
                <div class="date">
                    <span>${escapeHTML(r.punch_date)} ${escapeHTML(typeMap[r.punch_type])} ${escapeHTML(r.punch_time)}</span>
                    <span class="badge ${r.status === 'approved' ? 'badge-success' : r.status === 'rejected' ? 'badge-danger' : 'badge-warning'}">
                        ${statusMap[r.status] || escapeHTML(r.status)}
                    </span>
                </div>
                <div class="text-sm-muted">${escapeHTML(r.reason)}</div>
                ${r.status === 'approved' ? '<div class="text-xs-success">✅ 已寫入出勤記錄</div>' : ''}
                ${r.status === 'rejected' && r.rejection_reason ?
                    `<div class="rejection-box">❌ ${escapeHTML(r.rejection_reason)}</div>` : ''}
            </div>
        `).join('');
        return requests;
    } catch(e) {
        console.error(e);
        list.innerHTML = '<p class="text-center-error">載入失敗</p>';
        if (typeof window.onMakeupHistoryLoaded === 'function') window.onMakeupHistoryLoaded([]);
        return [];
    }
}

// ===== LINE Messaging API 推播 =====
function lineNotifyFailure(code, message, status = 0) {
    return { ok: false, status: Number(status) || 0, code, message };
}

function lineNotifyMessageForStatus(status) {
    const code = Number(status) || 0;
    if (code === 400) return 'LINE 拒絕推播，請確認群組 ID 或收件者是否正確';
    if (code === 401 || code === 403) return 'LINE Channel Access Token 無效或已過期';
    if (code === 404) return 'LINE 推播服務不存在，請聯絡系統管理員';
    if (code === 429) return 'LINE 推播次數已達限制，請稍後再試';
    if (code >= 500) return 'LINE 推播服務暫時異常，請稍後再試';
    return code > 0 ? `LINE 推播失敗（狀態 ${code}）` : 'LINE 推播失敗，請檢查設定後重試';
}

// 主管逐筆通知的預設路由（migration 125：LINE 免費方案 200 則/月，群組推播按成員數計費）
//   digest   → 不即時推，列入每日 09:10 主管彙總（預設）
//   approver → 即時私訊 system_settings.line_admin_approver_employee_id 指定的審核人（1 則）
//   group    → 舊行為，即時推主管群組（× 群組人數）
//   off      → 不通知
// 可用 system_settings.line_admin_notify_routes（JSON 物件）逐類覆寫；
// 沒列到的類別（緊急公告、急迫報修、測試推播）走 group。
const ADMIN_NOTIFY_DEFAULT_ROUTES = {
    leave: 'digest',
    makeup: 'digest',
    gps_review: 'digest',
    overtime: 'digest',
    shift_swap: 'digest',
    request: 'digest'
};

function resolveAdminNotifyRoute(category) {
    if (!category) return 'group';
    const custom = getCachedSetting('line_admin_notify_routes');
    const configured = custom && typeof custom === 'object' ? custom[category] : undefined;
    const route = configured || ADMIN_NOTIFY_DEFAULT_ROUTES[category] || 'group';
    return ['digest', 'approver', 'group', 'off'].includes(route) ? route : 'group';
}

// LIFF access token：line-push Edge Function 會拿去向 LINE 驗證真實身分（126 起不再由前端送 Channel token）
function getLiffAccessTokenSafe() {
    try {
        if (typeof liff !== 'undefined' && liff && typeof liff.getAccessToken === 'function') {
            return liff.getAccessToken() || null;
        }
    } catch (e) { /* LIFF 尚未初始化 */ }
    return null;
}

const LINE_PUSH_DENY_MESSAGES = {
    unauthenticated: 'LINE 登入已過期，請重新開啟頁面後再試',
    not_company_member: '您不是這家公司的在職員工，無法發送通知',
    manager_required: '只有主管可以發送此通知',
    category_not_allowed: '不支援的通知類型',
    target_not_allowed: '不支援的通知對象',
    missing_token: '尚未設定 LINE Channel Access Token',
    missing_group: '尚未設定主管 LINE 群組 ID',
    missing_user_line: '該員工尚未綁定 LINE',
    employee_not_found: '找不到該員工',
    rate_limited: '短時間內發送太多通知，請稍後再試（主管仍會在每日彙總看到）',
    authorize_unavailable: 'LINE 推播服務暫時無法使用，請稍後再試'
};

// target: 'admin_group' | 'admin_approver' | 'employee'（收件人由伺服器依公司設定決定，前端不能指定任意 LINE ID）
async function requestLinePush(target, text, meta) {
    meta = meta || {};
    const companyId = window.currentCompanyId;
    if (!companyId) return lineNotifyFailure('missing_company', '目前公司資料尚未就緒');
    const accessToken = getLiffAccessTokenSafe();
    if (!accessToken) return lineNotifyFailure('unauthenticated', LINE_PUSH_DENY_MESSAGES.unauthenticated);
    try {
        const res = await fetch('https://nssuisyvlrqnqfxupklb.supabase.co/functions/v1/line-push', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + CONFIG.SUPABASE_ANON_KEY
            },
            body: JSON.stringify({
                liff_access_token: accessToken,
                company_id: companyId,
                target,
                employee_id: meta.employeeId || null,
                text,
                category: meta.category || (target === 'employee' ? 'user_other' : 'admin_other'),
                priority: meta.priority === 'high' ? 'high' : 'normal'
            })
        });
        const result = await res.json().catch(() => null);
        if (!result) {
            console.error('[LINE Push] 無法辨識 Edge Function 回傳內容');
            return lineNotifyFailure('invalid_response', 'LINE 推播服務回傳無法辨識的結果', res.status);
        }
        if (result.code === 'budget_blocked') {
            console.warn('[LINE Push] 本月推播預算已用完，未送出');
            return lineNotifyFailure('budget_blocked', '本月 LINE 推播額度快用完，這則沒有送出；請直接到系統查看', 429);
        }
        if (result.code && LINE_PUSH_DENY_MESSAGES[result.code]) {
            return lineNotifyFailure(result.code, LINE_PUSH_DENY_MESSAGES[result.code], result.status || res.status);
        }
        const wrappedStatus = Number(result.status);
        const effectiveStatus = Number.isFinite(wrappedStatus) && wrappedStatus > 0 ? wrappedStatus : res.status;
        const wrappedOk = effectiveStatus >= 200 && effectiveStatus < 300 && result.ok !== false && !result.error;
        if (!res.ok || !wrappedOk) {
            console.error('[LINE Push] 推播失敗:', { status: effectiveStatus, code: result.code || 'line_rejected' });
            return lineNotifyFailure('line_rejected', lineNotifyMessageForStatus(effectiveStatus), effectiveStatus);
        }
        return { ok: true, status: effectiveStatus, code: 'sent', message: 'LINE 已接受推播', recipientKind: result.recipient_kind || null };
    } catch(e) {
        console.error('[LINE Push] 無法連線推播服務');
        return lineNotifyFailure('network_error', '目前無法連線 LINE 推播服務，請檢查網路後重試');
    }
}

// options: { category, priority }；沒給 category 視為舊呼叫 → 即時推群組
async function sendAdminNotify(message, options) {
    options = options || {};
    try {
        const category = options.category || null;
        const priority = options.priority === 'high' ? 'high' : 'normal';
        const route = resolveAdminNotifyRoute(category);
        if (route === 'digest') {
            return { ok: true, status: 0, code: 'deferred_to_digest', deferred: true, message: '已列入每日 09:10 主管彙總' };
        }
        if (route === 'off') {
            return { ok: true, status: 0, code: 'disabled', deferred: true, message: '此類通知已關閉' };
        }
        // approver：伺服器私訊指定審核人；審核人沒設定／沒綁 LINE 時伺服器自動退回主管群組
        return await requestLinePush(route === 'approver' ? 'admin_approver' : 'admin_group', message,
            { category: category || 'admin_other', priority });
    } catch(e) {
        console.warn('LINE 推播失敗（非必要）');
        return lineNotifyFailure('unexpected_error', 'LINE 通知發生未預期錯誤，請稍後重試');
    }
}

// options: { category, priority }
async function sendUserNotify(employeeId, message, options) {
    options = options || {};
    try {
        if (!employeeId) return lineNotifyFailure('missing_target', '尚未指定收件員工');
        return await requestLinePush('employee', message, {
            category: options.category || 'user_other',
            priority: options.priority,
            employeeId
        });
    } catch(e) {
        console.warn('員工 LINE 推播失敗');
        return lineNotifyFailure('unexpected_error', 'LINE 通知發生未預期錯誤，請稍後重試');
    }
}

// ===== LIFF 登入過期：保存表單 → 重新登入 → 回來還原（M-2）=====
// 管理員多半用電腦瀏覽器（liff.login 轉址登入），頁面開著很久 access token 會過期；
// 這時存設定會被 line-push 回 unauthenticated。與其只顯示訊息讓人重打，先把目前頁面上的表單值
// 存進 sessionStorage（以頁面為 key），再重新登入並回到同一個網址，回來後自動填回。
// - 不保存密碼欄、檔案欄、LINE token 欄（秘密不落地）
// - 防無限迴圈：2 分鐘內只自動重登一次；成功做完一次驗證動作就清掉記號
const FORM_DRAFT_PREFIX = 'form_draft:';
const LIFF_RELOGIN_MARKER = 'liff_relogin_attempt';
const FORM_DRAFT_MAX_AGE_MS = 30 * 60 * 1000;
const FORM_DRAFT_SECRET_IDS = ['lineChannelToken', 'payrollNewPw', 'payrollPwInput', 'payrollPasswordInput'];

function formDraftKey() {
    return FORM_DRAFT_PREFIX + window.location.pathname;
}

function collectFormDraft(root) {
    const values = {};
    (root || document).querySelectorAll('input[id], select[id], textarea[id]').forEach(el => {
        const type = (el.type || '').toLowerCase();
        if (type === 'password' || type === 'file' || type === 'hidden' || FORM_DRAFT_SECRET_IDS.includes(el.id)) return;
        values[el.id] = (type === 'checkbox' || type === 'radio') ? { checked: !!el.checked } : { value: el.value };
    });
    return values;
}

function saveFormDraft() {
    try {
        sessionStorage.setItem(formDraftKey(), JSON.stringify({ ts: Date.now(), hash: window.location.hash, values: collectFormDraft() }));
        return true;
    } catch (e) { return false; }
}

// 把草稿值套回欄位；使用者自己動過的欄位（userTouched）不再覆蓋。回傳這次實際改了幾格
function applyFormDraftValues(values, userTouched) {
    let applied = 0;
    Object.keys(values || {}).forEach(id => {
        if (userTouched && userTouched.has(id)) return;
        const el = document.getElementById(id);
        if (!el) return;
        const v = values[id];
        if ('checked' in v) {
            if (el.checked !== v.checked) { el.checked = v.checked; applied++; }
        } else if (el.value !== v.value) {
            el.value = v.value;
            if (el.value === v.value) applied++;   // select 沒有該選項時不算
        }
    });
    return applied;
}

// initializeLiff 成功後呼叫：有草稿就填回。
// 頁面之後會從 DB 載入設定、切分頁才渲染欄位，會把剛填回的值蓋掉 → 20 秒內持續補填
// （DOM 變動時＋0.8/2/5 秒各一次），但使用者自己改過的欄位就不再動。
function restoreFormDraft() {
    let draft = null;
    try { draft = JSON.parse(sessionStorage.getItem(formDraftKey()) || 'null'); } catch (e) { draft = null; }
    if (!draft || !draft.values) return 0;
    if (!(Date.now() - Number(draft.ts) < FORM_DRAFT_MAX_AGE_MS)) {
        try { sessionStorage.removeItem(formDraftKey()); } catch (e) {}
        return 0;
    }
    const touched = new Set();
    // 程式設定 .value 不會觸發 input/change，所以收到這兩個事件就是使用者自己在改
    const onUserEdit = (ev) => { if (ev.target && ev.target.id) touched.add(ev.target.id); };
    document.addEventListener('input', onUserEdit, true);
    document.addEventListener('change', onUserEdit, true);
    let total = applyFormDraftValues(draft.values, touched);
    let notified = false;
    const notify = () => {
        if (notified || total === 0) return;
        notified = true;
        if (typeof showToast === 'function') showToast('已還原您剛才輸入的內容，請再按一次「儲存」');
    };
    const reapply = () => { total += applyFormDraftValues(draft.values, touched); notify(); };
    notify();
    let obs = null;
    if (typeof MutationObserver === 'function' && document.body) {
        obs = new MutationObserver(reapply);
        obs.observe(document.body, { childList: true, subtree: true });
    }
    [800, 2000, 5000].forEach(ms => setTimeout(reapply, ms));
    setTimeout(() => {
        if (obs) obs.disconnect();
        document.removeEventListener('input', onUserEdit, true);
        document.removeEventListener('change', onUserEdit, true);
        try { sessionStorage.removeItem(formDraftKey()); } catch (e) {}
    }, 20000);
    return total;
}

function clearReloginMarker() {
    try { sessionStorage.removeItem(LIFF_RELOGIN_MARKER); } catch (e) {}
}

// 回傳 true = 已開始重新登入（頁面即將跳走）；false = 不重登（剛重登過、或 LIFF 不可用）
function handleLiffSessionExpired() {
    try {
        const last = Number(sessionStorage.getItem(LIFF_RELOGIN_MARKER) || 0);
        if (last && Date.now() - last < 2 * 60 * 1000) return false;   // 剛重登過還是失敗 → 不再轉圈
        if (typeof liff === 'undefined' || !liff) return false;
        saveFormDraft();
        sessionStorage.setItem(LIFF_RELOGIN_MARKER, String(Date.now()));
        if (typeof liff.isInClient === 'function' && liff.isInClient()) {
            // LINE App 內：liff.login 不可用，重新整理即重新取得 token
            window.location.reload();
        } else {
            try { if (typeof liff.logout === 'function') liff.logout(); } catch (e) {}
            liff.login({ redirectUri: window.location.href });
        }
        return true;
    } catch (e) {
        return false;
    }
}

// 需要「真實身分」的動作一律經 line-push Edge Function：它先向 LINE 驗證 LIFF access token 取得 userId，
// 再以 service role 呼叫對應的 RPC（126／129）。前端自己報的 line_user_id 不會被採信。
// action：save_setting／save_config／get_line_config／platform_admin_save／platform_link_company、
//   company_save／company_set_status／company_delete_pending（130）、
//   employee_create／employee_update／employee_delete_pending／makeup_review／overtime_review／schedule_save（131／132）、
//   payroll_unlock（136：薪酬密碼伺服器端比對）
//   shift_swap_review（133）、shift_swap_create／shift_swap_respond（139：員工申請換班、對方回覆）
// 回傳 { ok, code, message, data }
async function callVerifiedAction(action, payload) {
    const expired = () => handleLiffSessionExpired()
        ? { ok: false, code: 'relogin_redirect', message: 'LINE 登入已過期，正在重新登入；您輸入的內容會自動保留' }
        : { ok: false, code: 'unauthenticated', message: LINE_PUSH_DENY_MESSAGES.unauthenticated };
    const accessToken = getLiffAccessTokenSafe();
    if (!accessToken) return expired();
    try {
        const res = await fetch('https://nssuisyvlrqnqfxupklb.supabase.co/functions/v1/line-push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + CONFIG.SUPABASE_ANON_KEY },
            body: JSON.stringify(Object.assign({}, payload || {}, { action, liff_access_token: accessToken }))
        });
        const result = await res.json().catch(() => null);
        if (!result) return { ok: false, code: 'invalid_response', message: '伺服器回傳無法辨識的結果' };
        if (!result.ok) {
            const code = result.code || 'failed';
            if (code === 'unauthenticated') return expired();
            return { ok: false, code, message: result.error || LINE_PUSH_DENY_MESSAGES[code] || '操作失敗', data: result };
        }
        clearReloginMarker();
        return { ok: true, code: 'ok', data: result };
    } catch (e) {
        return { ok: false, code: 'network_error', message: '目前無法連線伺服器，請檢查網路後重試' };
    }
}

// Supabase-compatible adapters for LINE-verified RPCs.
// common.js 內建這兩個 adapter，讓沒有另外載入 modules/verified-rpc.js 的頁面也能使用。
(function installCommonVerifiedRpc(global) {
    const SELF_RPC_COMPANY_FNS = new Set([
        'attendance_outing_punch',
        'get_company_leave_overlap',
        'get_leave_history',
        'get_my_leave_requests',
        'get_my_outings',
        'get_my_makeup_requests',
        'lunch_order_self_save',
        'log_checkin_failure',
        'register_employee',
        'set_my_preferred_language',
        'submit_leave_request',
        'submit_makeup_punch'
    ]);
    let selfLoginNoticeShown = false;

    function verifiedRpcError(response, fallbackMessage) {
        return {
            data: null,
            error: {
                message: response?.message || response?.error || fallbackMessage,
                code: response?.code || 'verified_rpc_failed'
            }
        };
    }

    function notifySelfLoginRequired() {
        if (selfLoginNoticeShown) return;
        selfLoginNoticeShown = true;
        if (typeof global.showToast === 'function') {
            global.showToast('LINE 登入已失效，請從 LINE 重新開啟頁面');
        }
    }

    async function callVerifiedActionWithoutRelogin(action, payload) {
        const accessToken = typeof global.getLiffAccessTokenSafe === 'function'
            ? global.getLiffAccessTokenSafe()
            : null;
        if (!accessToken) {
            notifySelfLoginRequired();
            return { ok: false, code: 'unauthenticated', message: 'LINE 登入已失效，請從 LINE 重新開啟頁面' };
        }

        try {
            const config = typeof CONFIG !== 'undefined' ? CONFIG : global.CONFIG;
            if (!config?.SUPABASE_URL || !config?.SUPABASE_ANON_KEY) {
                return { ok: false, code: 'missing_config', message: '系統設定尚未就緒' };
            }
            const response = await global.fetch(config.SUPABASE_URL + '/functions/v1/line-push', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + config.SUPABASE_ANON_KEY
                },
                body: JSON.stringify({ ...payload, action, liff_access_token: accessToken })
            });
            const result = await response.json().catch(() => null);
            if (!result) return { ok: false, code: 'invalid_response', message: '伺服器回傳無法辨識的結果' };
            if (!result.ok) {
                const code = result.code || 'failed';
                if (code === 'unauthenticated') notifySelfLoginRequired();
                return { ok: false, code, message: result.error || '操作失敗', data: result };
            }
            return { ok: true, code: 'ok', data: result };
        } catch (error) {
            return { ok: false, code: error?.code || 'network_error', message: error?.message || '目前無法連線伺服器，請檢查網路後重試' };
        }
    }

    global.callVerifiedRpc = async function callVerifiedRpc(fn, args = {}, options = {}) {
        const safeArgs = { ...args };
        delete safeArgs.p_line_user_id;
        const companyId = safeArgs.p_company_id || global.currentCompanyId;

        try {
            const payload = {
                company_id: companyId,
                fn,
                args: safeArgs
            };
            const response = options.autoRelogin === false
                ? await callVerifiedActionWithoutRelogin('admin_rpc', payload)
                : await global.callVerifiedAction('admin_rpc', payload);
            if (!response || response.ok !== true) {
                return {
                    data: null,
                    error: {
                        message: response?.message || '管理功能暫時無法使用',
                        code: response?.code || 'verified_rpc_failed'
                    }
                };
            }
            return { data: response.data?.result ?? null, error: null };
        } catch (error) {
            return {
                data: null,
                error: {
                    message: error?.message || '管理功能暫時無法使用',
                    code: error?.code || 'network_error'
                }
            };
        }
    };

    global.callSelfRpc = async function callSelfRpc(fn, args = {}, options = {}) {
        const safeArgs = { ...args };
        delete safeArgs.p_line_user_id;
        const needsCompany = SELF_RPC_COMPANY_FNS.has(fn);
        const companyId = needsCompany ? (safeArgs.p_company_id || global.currentCompanyId) : null;
        if (!needsCompany) delete safeArgs.p_company_id;
        const payload = { fn, args: safeArgs };
        if (companyId) payload.company_id = companyId;

        try {
            const autoRelogin = options.autoRelogin === true;
            const response = autoRelogin
                ? await global.callVerifiedAction('self_rpc', payload)
                : await callVerifiedActionWithoutRelogin('self_rpc', payload);
            if (!response || response.ok !== true) {
                return verifiedRpcError(response, '員工功能暫時無法使用');
            }
            return { data: response.data?.result ?? null, error: null };
        } catch (error) {
            return {
                data: null,
                error: {
                    message: error?.message || '員工功能暫時無法使用',
                    code: error?.code || 'network_error'
                }
            };
        }
    };
})(window);

// 打卡 RPC 的漸進切換層。設定預設 off；試點期間只有明確的傳輸／部署前錯誤
// 才會退回既有路徑，而且同一次呼叫最多退回一次。
const PUNCH_VERIFIED_FALLBACK_CODES = new Set([
    'unauthenticated', 'network_error', 'service_unavailable', 'db_not_migrated'
]);

function recordPunchVerifiedFallback(fn, code, legacyArgs, options) {
    if (fn === 'log_checkin_failure' || !liffProfile?.userId) return;
    const rollout = getPunchVerifiedRollout();
    const punchType = options?.punchType || legacyArgs?.p_action || legacyArgs?.p_punch_type || null;
    const failureCode = `verified_fallback_${fn}_${code}`.slice(0, 80);
    Promise.resolve(sb.rpc('log_checkin_failure', {
        p_line_user_id: liffProfile.userId,
        p_punch_type: punchType,
        p_stage: 'verified_fallback',
        p_failure_code: failureCode,
        p_outcome: 'blocked',
        p_detail: {
            function: fn,
            verified_error_code: code,
            rollout_mode: rollout.mode,
            fallback_attempt: 1
        },
        p_company_id: window.currentCompanyId || null
    })).catch(error => console.warn('打卡切換記錄未寫入（不影響原流程）:', error));
}

async function callPunchRpcWithRollout(fn, legacyArgs, options = {}) {
    const legacyCall = () => sb.rpc(fn, legacyArgs);
    const verifiedEnabled = shouldUsePunchVerified(options.employeeId);
    if (!verifiedEnabled) return legacyCall();

    const safeArgs = { ...legacyArgs };
    delete safeArgs.p_line_user_id;
    if (fn === 'log_checkin_failure') {
        // 與舊函式在資料庫端截斷的長度一致（left 40／80），避免新路徑因白名單長度上限而漏記失敗
        if (typeof safeArgs.p_failure_code === 'string') safeArgs.p_failure_code = safeArgs.p_failure_code.slice(0, 80);
        if (typeof safeArgs.p_stage === 'string') safeArgs.p_stage = safeArgs.p_stage.slice(0, 40);
    }
    const verified = await window.callSelfRpc(fn, safeArgs, { autoRelogin: false });
    if (!verified?.error) return verified;

    const code = verified.error.code || 'verified_rpc_failed';
    if (!PUNCH_VERIFIED_FALLBACK_CODES.has(code)) return verified;

    window.__punchVerifiedFallbackCount = (window.__punchVerifiedFallbackCount || 0) + 1;
    recordPunchVerifiedFallback(fn, code, legacyArgs, options);
    return legacyCall();
}

window.PUNCH_VERIFIED_FALLBACK_CODES = PUNCH_VERIFIED_FALLBACK_CODES;
window.callPunchRpcWithRollout = callPunchRpcWithRollout;

// 管理員儲存 LINE 設定：token 只送到 Edge Function（驗 LIFF 身分後寫 DB），前端之後也讀不回來
// channelToken 留空 = 沿用目前的 token（只改群組 ID）
async function saveLineMessagingConfig(channelToken, groupId) {
    const companyId = window.currentCompanyId;
    if (!companyId) return { ok: false, code: 'missing_company', message: '目前公司資料尚未就緒' };
    const result = await callVerifiedAction('save_config', { company_id: companyId, channel_token: channelToken || '', group_id: groupId || '' });
    if (!result.ok) return result;
    invalidateSettingsCache();
    await loadSettings(true);
    return { ok: true };
}

// ===== 公告系統（使用 announcements 資料表） =====
async function loadAnnouncements() {
    try {
        const now = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' });
        let query = sb.from('announcements')
            .select('id, title, content, type, created_at, publish_at, expire_at, company_id')
            .eq('is_active', true)
            .lte('publish_at', now)
            .order('created_at', { ascending: false })
            .limit(20);
        if (currentCompanyId) query = query.eq('company_id', currentCompanyId);

        let { data: announcements } = await query;
        announcements = (announcements || []).filter(function(a) {
            return !a.expire_at || new Date(a.expire_at) > new Date();
        });

        // 公告小卡（員工卡右側）
        const card = document.getElementById('announcementCard');
        if (card && announcements.length > 0) {
            card.style.display = '';

            // 未讀數
            const empId = currentEmployee?.id;
            let ackedIds = [];
            if (empId) {
                const { data: acks } = await sb.from('announcement_acknowledgments')
                    .select('announcement_id').eq('employee_id', empId).limit(100);
                ackedIds = (acks || []).map(function(a) { return a.announcement_id; });
            }
            const unread = announcements.filter(function(a) { return ackedIds.indexOf(a.id) === -1; });

            const badge = document.getElementById('announceBadge');
            if (badge) {
                if (unread.length > 0) { badge.textContent = unread.length; badge.style.display = ''; }
                else { badge.style.display = 'none'; }
            }

            const preview = document.getElementById('announcePreview');
            if (preview) {
                const icons = { urgent:'🔴', important:'🟡', info:'📋' };
                preview.innerHTML = announcements.slice(0, 2).map(function(a) {
                    return '<div style="margin-bottom:4px;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                        (icons[a.type] || '📋') + ' ' + escapeHTML(a.title) + '</div>';
                }).join('');
            }

            window._announcements = announcements;
            window._unreadAnnouncements = unread;
        }
    } catch(e) {
        console.error('載入公告失敗:', e);
    }
}

// 公告列表彈窗
window.showAnnouncementList = function() {
    const announcements = window._announcements || [];
    const unreadIds = (window._unreadAnnouncements || []).map(function(u) { return u.id; });
    const icons = { urgent:'🔴', important:'🟡', info:'📋' };

    const html = announcements.map(function(a) {
        const isUnread = unreadIds.indexOf(a.id) !== -1;
        const date = new Date(a.created_at);
        const dateStr = (date.getMonth() + 1) + '/' + date.getDate();
        return '<div style="padding:14px;background:#fff;border-radius:12px;margin-bottom:8px;cursor:pointer;' +
            (isUnread ? 'border-left:4px solid #6366F1;' : 'border-left:4px solid #E2E8F0;opacity:.7;') +
            '" data-id="' + esc(a.id) + '" onclick="event.stopPropagation();viewAnnouncement(this.dataset.id)">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;">' +
            '<div style="font-size:14px;font-weight:700;">' + (icons[a.type] || '📋') + ' ' + escapeHTML(a.title) + '</div>' +
            '<span style="font-size:11px;color:#94A3B8;">' + dateStr + '</span></div>' +
            (a.content ? '<div style="font-size:12px;color:#64748B;margin-top:4px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">' + escapeHTML(a.content) + '</div>' : '') +
            (isUnread ? '<div style="font-size:10px;color:#6366F1;font-weight:600;margin-top:4px;">● 未讀</div>' : '') +
            '</div>';
    }).join('');

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:flex-end;justify-content:center;';
    overlay.onclick = function() { document.body.removeChild(overlay); };
    overlay.innerHTML = '<div style="background:#F8FAFC;border-radius:20px 20px 0 0;padding:20px;max-height:70vh;overflow-y:auto;width:100%;max-width:480px;" onclick="event.stopPropagation()">' +
        '<div style="text-align:center;margin-bottom:16px;"><div style="width:40px;height:4px;background:#CBD5E1;border-radius:2px;margin:0 auto 12px;"></div>' +
        '<div style="font-size:18px;font-weight:800;">📢 公告</div></div>' +
        (html || '<div style="text-align:center;padding:30px;color:#94A3B8;">目前沒有公告</div>') +
        '</div>';
    document.body.appendChild(overlay);
};

// 查看單則公告 + 標記已讀
window.viewAnnouncement = async function(id) {
    const a = (window._announcements || []).find(function(x) { return x.id === id; });
    if (!a) return;

    const empId = currentEmployee?.id;
    if (empId) {
        try {
            await sb.from('announcement_acknowledgments').upsert({
                announcement_id: a.id,
                employee_id: empId
            }, { onConflict: 'announcement_id,employee_id', ignoreDuplicates: true });
        } catch(e) { console.error('標記公告已讀失敗:', e); }
    }

    const typeLabels = { urgent:'🔴 緊急公告', important:'🟡 重要公告', info:'📋 一般公告' };
    const typeColors = { urgent:'#DC2626', important:'#EA580C', info:'#2563EB' };
    const date = new Date(a.created_at);
    const dateStr = date.getFullYear() + '/' + (date.getMonth() + 1) + '/' + date.getDate();

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.5);z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.onclick = function() { document.body.removeChild(overlay); loadAnnouncements(); };
    overlay.innerHTML = '<div style="background:#fff;border-radius:20px;padding:24px;max-width:440px;width:100%;max-height:80vh;overflow-y:auto;" onclick="event.stopPropagation()">' +
        '<div style="font-size:12px;color:' + (typeColors[a.type] || '#2563EB') + ';font-weight:600;margin-bottom:4px;">' + (typeLabels[a.type] || '') + '</div>' +
        '<div style="font-size:20px;font-weight:800;margin-bottom:8px;">' + escapeHTML(a.title) + '</div>' +
        '<div style="font-size:12px;color:#94A3B8;margin-bottom:16px;">' + dateStr + '</div>' +
        '<div style="font-size:14px;line-height:1.7;color:#475569;white-space:pre-wrap;">' + escapeHTML(a.content || '') + '</div>' +
        '<button onclick="this.closest(\'div\').parentElement.remove();loadAnnouncements();" style="width:100%;padding:14px;background:#6366F1;color:#fff;border:none;border-radius:12px;font-size:15px;font-weight:700;cursor:pointer;margin-top:20px;font-family:inherit;">已讀</button>' +
        '</div>';
    document.body.appendChild(overlay);
};

// ===== 月度出勤查詢 =====
async function loadMonthlyAttendance() {
    const list = document.getElementById('attendanceList');
    const yearEl = document.getElementById('attendanceYear');
    const monthEl = document.getElementById('attendanceMonth');
    
    if (!list || !yearEl || !monthEl || !currentEmployee) return;
    
    const year = parseInt(yearEl.value);
    const month = parseInt(monthEl.value);
    
    list.innerHTML = '<p class="text-center-gray">查詢中...</p>';
    
    try {
        const { data, error } = await callSelfRpc('get_monthly_attendance', {
            p_year: year,
            p_month: month
        });
        
        if (error) throw error;
        if (!data || data.length === 0) {
            list.innerHTML = `<p class="text-center-muted">${year}年${month}月 無記錄</p>`;
            return;
        }
        
        const totalDays = data.length;
        const lateDays = data.filter(r => r.is_late).length;
        const totalHours = data.reduce((sum, r) => sum + (parseFloat(r.total_work_hours) || 0), 0);

        // 查詢當月請假天數
        let leaveDays = 0;
        try {
            const monthStart = `${year}-${String(month).padStart(2,'0')}-01`;
            const monthEnd = fmtDate(new Date(year, month, 0));
            const { data: leaveData, error: leaveError } = await callSelfRpc('get_my_leave_requests', {
                p_company_id: window.currentCompanyId,
                p_from: monthStart,
                p_to: monthEnd,
                p_statuses: ['approved'],
                p_limit: 1000
            });
            if (leaveError) throw leaveError;
            if (leaveData) {
                const monthStartDate = new Date(monthStart + 'T00:00:00+08:00');
                const monthEndDate = new Date(monthEnd + 'T00:00:00+08:00');
                leaveDays = leaveData.reduce((sum, r) => {
                    const reqStart = new Date((r.start_date || monthStart) + 'T00:00:00+08:00');
                    const reqEnd = new Date((r.end_date || r.start_date || monthEnd) + 'T00:00:00+08:00');
                    const overlapStart = reqStart > monthStartDate ? reqStart : monthStartDate;
                    const overlapEnd = reqEnd < monthEndDate ? reqEnd : monthEndDate;
                    if (overlapEnd < overlapStart) return sum;
                    const overlapDays = (overlapEnd - overlapStart) / 86400000 + 1;
                    const storedDays = Number(r.days);
                    const originalDays = Math.max(1, (reqEnd - reqStart) / 86400000 + 1);
                    const hourlyDays = getHourlyLeaveDays(r);
                    if (hourlyDays !== null) return sum + hourlyDays;
                    if (Number.isFinite(storedDays) && storedDays > 0) {
                        return sum + (storedDays * (overlapDays / originalDays));
                    }
                    return sum + overlapDays;
                }, 0);
            }
        } catch(e) { console.warn('查詢當月請假天數失敗', e); }
        
        let html = `
            <div class="lunch-summary" style="margin-bottom:15px;">
                <div class="stat-row"><span>📅 出勤</span><span><b>${totalDays}</b> 天</span></div>
                <div class="stat-row"><span>⏰ 遲到</span><span style="color:${lateDays > 0 ? '#ef4444' : '#1f2937'}"><b>${lateDays}</b> 次</span></div>
                <div class="stat-row"><span>📝 請假</span><span><b>${Math.round(leaveDays * 100) / 100}</b> 天</span></div>
                <div class="stat-row"><span>⏱️ 總工時</span><span><b>${totalHours.toFixed(1)}</b> h</span></div>
            </div>
        `;
        
        html += data.map(r => {
            const badge = r.is_late 
                ? '<span class="badge badge-warning">遲到</span>' 
                : '<span class="badge badge-success">正常</span>';
            const hours = r.total_work_hours ? `${parseFloat(r.total_work_hours).toFixed(1)}h` : '-';
            
            // 安全解析時間（RPC 回傳 TIMESTAMPTZ → ISO 字串）
            let checkInTime = '-';
            let checkOutTime = '-';
            let lateMinutes = '';
            try {
                if (r.check_in_time) {
                    checkInTime = new Date(r.check_in_time).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });
                }
                if (r.check_out_time) {
                    checkOutTime = new Date(r.check_out_time).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });
                }
                // 計算遲到時間（假設上班時間 08:00）
                if (r.is_late && r.check_in_time) {
                    const inTime = new Date(r.check_in_time);
                    const scheduled = new Date(inTime);
                    scheduled.setHours(8, 0, 0, 0); // 預設 08:00
                    const diffMin = Math.round((inTime - scheduled) / 60000);
                    if (diffMin > 0) {
                        lateMinutes = `<span style="font-size:11px;color:#ef4444;margin-left:4px;">遲到 ${diffMin} 分鐘</span>`;
                    }
                }
            } catch(e) { console.warn('計算遲到分鐘數失敗', e); }
            
            return `
                <div class="attendance-item ${r.is_late ? 'late' : 'normal'}">
                    <div class="date">
                        <span>${escapeHTML(String(r.date).substring(0,10))}</span>
                        <span>${badge} <span style="font-size:12px;color:#6b7280;">${hours}</span></span>
                    </div>
                    <div class="details">
                        <span>上班: ${escapeHTML(checkInTime)}${lateMinutes}</span>
                        <span>下班: ${escapeHTML(checkOutTime)}</span>
                    </div>
                    ${r.photo_url ? `<div style="margin-top:5px;"><a href="${escapeHTML(r.photo_url)}" target="_blank" rel="noopener" class="photo-link">📷 查看照片</a></div>` : ''}
                </div>
            `;
        }).join('');
        list.innerHTML = html;
    } catch (err) { 
        console.error(err); 
        list.innerHTML = `<p class="text-center-error">查詢失敗：${escapeHTML(friendlyError(err))}</p>`;
    }
}

// ===== 年終統計 =====
// [BUG FIX] 移除 event listener 洩漏問題，用 onchange 替代 addEventListener
async function loadAnnualSummary() {
    const yearEl = document.getElementById('salaryYear');
    const statusCard = document.getElementById('yearEndStatusCard');
    const statsGrid = document.getElementById('statsGrid');
    
    if (!yearEl || !statusCard || !statsGrid || !currentEmployee) return;

    const year = parseInt(yearEl.value);
    
    statusCard.style.display = 'block';
    statusCard.className = 'status-card';
    document.getElementById('statusResult').textContent = '計算中...';
    document.getElementById('statusReason').textContent = '正在分析您的年度考勤資料...';
    statsGrid.style.display = 'none';
    
    try {
        const { data, error } = await callSelfRpc('get_my_year_end_stats', {
            p_year: year 
        });
        
        if (error) throw error;
        if (data.error) throw new Error(data.error);
        
        statusCard.className = 'status-card';
        document.getElementById('statusResult').textContent = '📊 年度考勤統計';
        document.getElementById('statusReason').textContent = '';
        
        const el = (id) => document.getElementById(id);
        const bonusHireDateEl = el('bonusHireDate');
        const bonusMonthsEl = el('bonusMonths');
        
        if (bonusHireDateEl) {
            bonusHireDateEl.value = data.hire_date || '2026-01-01';
            // [BUG FIX] 使用 onchange 避免重複綁定 event listener
            bonusHireDateEl.onchange = () => {
                calculateAndUpdateMonthsWorked(bonusHireDateEl.value, bonusMonthsEl);
            };
        }
        
        if (bonusMonthsEl) bonusMonthsEl.textContent = `${data.months_worked} 個月`;
        if (el('bonusDays')) el('bonusDays').textContent = `${data.total_attendance_days} 天`;
        if (el('attendanceRate')) {
            el('attendanceRate').textContent = `${data.attendance_rate}%`;
            el('attendanceRate').style.color = data.attendance_rate < 85 ? '#ef4444' : '#1f2937';
        }
        if (el('bonusLate')) {
            el('bonusLate').textContent = `${data.late_count} 次`;
            el('bonusLate').style.color = data.late_count > 5 ? '#ef4444' : '#1f2937';
        }
        if (el('lateRate')) {
            el('lateRate').textContent = `${data.late_rate}%`;
            el('lateRate').style.color = data.late_rate > 5 ? '#ef4444' : '#1f2937';
        }
        if (el('bonusHours')) el('bonusHours').textContent = `${data.total_work_hours} 小時`;
        if (el('bonusAvgHours')) el('bonusAvgHours').textContent = `${data.avg_daily_hours} 小時`;
        
        statsGrid.style.display = 'grid';
        
    } catch (err) { 
        console.error(err); 
        statusCard.className = 'status-card error';
        document.getElementById('statusResult').textContent = '❌ 載入失敗';
        document.getElementById('statusReason').textContent = friendlyError(err);
    }
}

// ===== 地點管理功能 =====
function renderLocationList() {
    // [BUG FIX] 同時支援 settings 和 admin 頁面的地點列表容器
    const listEl = document.getElementById('locationList') || document.getElementById('adminLocationList');
    if (!listEl) return;

    if (officeLocations.length === 0) {
        listEl.innerHTML = '<p class="text-center-muted">尚未設定地點</p>';
        return;
    }
    listEl.innerHTML = officeLocations.map((loc, index) => `
        <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:12px;padding:14px;margin-bottom:10px;">
            <div style="font-weight:700;font-size:15px;color:#1E293B;margin-bottom:6px;">📍 ${escapeHTML(loc.name)}</div>
            ${loc.address ? '<div style="font-size:13px;color:#64748B;margin-bottom:4px;">地址：' + escapeHTML(loc.address) + '</div>' : ''}
            <div style="font-size:12px;color:#94A3B8;margin-bottom:4px;">座標：${loc.lat}, ${loc.lng}</div>
            <div style="font-size:12px;color:#94A3B8;margin-bottom:8px;">打卡半徑：${loc.radius}m</div>
            <div style="display:flex;gap:8px;">
                <button data-index="${index}" onclick="editLocation(+this.dataset.index)" style="font-size:12px;padding:6px 14px;border:1px solid #6366F1;border-radius:8px;background:#EEF2FF;color:#6366F1;cursor:pointer;">✏️ 編輯</button>
                <button data-index="${index}" onclick="deleteLocation(+this.dataset.index)" style="font-size:12px;padding:6px 14px;border:1px solid #EF4444;border-radius:8px;background:#FEF2F2;color:#EF4444;cursor:pointer;">🗑️ 刪除</button>
            </div>
        </div>
    `).join('');
}

function parseCoordsInput(value) {
    const parts = value.split(',').map(s => s.trim());
    if (parts.length !== 2) return null;
    const lat = parseFloat(parts[0]);
    const lng = parseFloat(parts[1]);
    if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { lat, lng };
}

function validateCoordsInput(input) {
    const errEl = document.getElementById('newLocCoordsErr');
    if (!errEl) return;
    const v = input.value.trim();
    if (!v) { errEl.style.display = 'none'; return; }
    const parsed = parseCoordsInput(v);
    if (parsed) {
        errEl.style.display = 'none';
        input.style.borderColor = '#10B981';
    } else {
        errEl.textContent = '格式錯誤，請輸入「緯度, 經度」例：24.976995, 121.442323';
        errEl.style.display = 'block';
        input.style.borderColor = '#DC2626';
    }
}

function getCurrentGPSForSetting() {
    showToast('📍 定位中...');
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            const coordsEl = document.getElementById('newLocCoords') || document.getElementById('adminNewLocCoords');
            if (coordsEl) {
                coordsEl.value = `${pos.coords.latitude}, ${pos.coords.longitude}`;
                coordsEl.style.borderColor = '#10B981';
                const errEl = document.getElementById('newLocCoordsErr');
                if (errEl) errEl.style.display = 'none';
            }
            showToast('✅ 已填入座標');
        },
        (err) => showToast('❌ 定位失敗: ' + err.message),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
}

async function addNewLocation() {
    const nameEl = document.getElementById('newLocName') || document.getElementById('adminNewLocName');
    const addressEl = document.getElementById('newLocAddress') || document.getElementById('adminNewLocAddress');
    const radiusEl = document.getElementById('newLocRadius') || document.getElementById('adminNewLocRadius');
    const coordsEl = document.getElementById('newLocCoords') || document.getElementById('adminNewLocCoords');

    const name = nameEl?.value.trim();
    const address = addressEl?.value.trim() || '';
    const radius = parseInt(radiusEl?.value);
    const parsed = parseCoordsInput(coordsEl?.value || '');

    if (!name) return showToast('⚠️ 請輸入地點名稱');
    if (!parsed) return showToast('⚠️ 座標格式錯誤，請輸入「緯度, 經度」');
    if (!radius || radius < 50) return showToast('⚠️ 打卡半徑至少 50 公尺');

    const loc = { name, lat: parsed.lat, lng: parsed.lng, radius };
    if (address) loc.address = address;
    const newLocations = [...officeLocations, loc];
    await saveLocationsToDB(newLocations);

    if (nameEl) nameEl.value = '';
    if (addressEl) addressEl.value = '';
    if (coordsEl) { coordsEl.value = ''; coordsEl.style.borderColor = ''; }
}

function editLocation(index) {
    const loc = officeLocations[index];
    if (!loc) return;

    let newName = prompt('地點名稱：', loc.name);
    if (newName === null) return;
    newName = newName.trim();
    if (!newName) return showToast('⚠️ 名稱不可為空');

    const newAddress = prompt('地址（可留空）：', loc.address || '');
    if (newAddress === null) return;

    const coordsStr = prompt('座標（緯度, 經度）：', `${loc.lat}, ${loc.lng}`);
    if (coordsStr === null) return;
    const parsed = parseCoordsInput(coordsStr);
    if (!parsed) return showToast('⚠️ 座標格式錯誤，請輸入「緯度, 經度」');
    const newLat = parsed.lat;
    const newLng = parsed.lng;

    let newRadius = prompt('打卡半徑 (公尺)：', loc.radius);
    if (newRadius === null) return;
    newRadius = parseInt(newRadius);
    if (!newRadius || newRadius < 50) return showToast('⚠️ 打卡半徑至少 50 公尺');

    const updated = officeLocations.map(function(l, i) {
        if (i !== index) return l;
        const copy = { name: newName, lat: newLat, lng: newLng, radius: newRadius };
        if (newAddress.trim()) copy.address = newAddress.trim();
        return copy;
    });
    saveLocationsToDB(updated);
}

async function deleteLocation(index) {
    if (!confirm('確定要刪除此地點嗎？')) return;
    const newLocations = officeLocations.filter((_, i) => i !== index);
    await saveLocationsToDB(newLocations);
}

async function saveLocationsToDB(newLocations) {
    try {
        await saveSetting('office_locations', newLocations, '打卡地點');
        officeLocations = newLocations;
        showToast('✅ 設定已更新');
        renderLocationList();
        preloadGPS();
    } catch (err) {
        console.error(err);
        showToast('❌ 儲存失敗：' + friendlyError(err));
    }
}

// ===== 119：公司假日維護（admin.html 地點管理頁；holidays 有 RLS，一律走 RPC） =====
function holidayTypeLabel(type) {
    return ({ national: '國定假日', makeup: '補假', company: '公司自訂' })[type] || type || '';
}

function ensureHolidayYearOptions() {
    const sel = document.getElementById('holidayYear');
    if (!sel || sel.options.length > 0) return;
    const thisYear = parseInt(getTaiwanDate().slice(0, 4), 10);
    for (let y = thisYear - 1; y <= thisYear + 2; y++) {
        const opt = document.createElement('option');
        opt.value = String(y); opt.textContent = y + ' 年';
        if (y === thisYear) opt.selected = true;
        sel.appendChild(opt);
    }
}

async function loadHolidayList() {
    const listEl = document.getElementById('holidayList');
    if (!listEl) return;
    ensureHolidayYearOptions();
    const year = document.getElementById('holidayYear')?.value || getTaiwanDate().slice(0, 4);
    listEl.innerHTML = '<p class="text-center-muted">載入中...</p>';
    try {
        const { data, error } = await callVerifiedRpc('get_company_holidays', {
            p_company_id: window.currentCompanyId,
            p_from: `${year}-01-01`,
            p_to: `${year}-12-31`
        }, { autoRelogin: false });
        if (error) throw error;
        renderHolidayList(data || [], year);
    } catch (e) {
        listEl.innerHTML = `<p style="color:#DC2626;text-align:center;">載入失敗：${escapeHTML(friendlyError(e))}</p>`;
    }
}

function renderHolidayList(rows, year) {
    const listEl = document.getElementById('holidayList');
    const countEl = document.getElementById('holidayCount');
    if (!listEl) return;
    if (countEl) countEl.textContent = rows.length ? `共 ${rows.length} 天` : '';
    if (rows.length === 0) {
        listEl.innerHTML = `<p class="text-center-muted">${escapeHTML(String(year))} 年尚未設定假日</p>`;
        return;
    }
    const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
    listEl.innerHTML = rows.map(h => {
        const dow = weekdays[new Date(h.holiday_date + 'T00:00:00Z').getUTCDay()];
        return `
        <div style="display:flex;align-items:center;gap:10px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;padding:10px 12px;margin-bottom:6px;">
            <div style="font-family:monospace;font-weight:700;color:#1E293B;white-space:nowrap;">${escapeHTML(h.holiday_date)}（${dow}）</div>
            <div style="flex:1;font-size:14px;color:#334155;">${escapeHTML(h.holiday_name || '')}
                <span style="font-size:11px;color:#64748B;background:#E2E8F0;border-radius:999px;padding:1px 8px;margin-left:6px;">${escapeHTML(holidayTypeLabel(h.holiday_type))}</span>
            </div>
            <button data-date="${escapeHTML(h.holiday_date)}" data-name="${escapeHTML(h.holiday_name || '')}" onclick="deleteHoliday(this.dataset.date, this.dataset.name)" style="font-size:12px;padding:5px 10px;border:1px solid #EF4444;border-radius:8px;background:#FEF2F2;color:#EF4444;cursor:pointer;">🗑️</button>
        </div>`;
    }).join('');
}

async function addHoliday() {
    const dateEl = document.getElementById('newHolidayDate');
    const nameEl = document.getElementById('newHolidayName');
    const typeEl = document.getElementById('newHolidayType');
    const date = dateEl?.value;
    const name = (nameEl?.value || '').trim();
    const type = typeEl?.value || 'national';
    if (!date) return showToast('⚠️ 請選擇日期');
    if (!name) return showToast('⚠️ 請輸入假日名稱');
    try {
        const { data, error } = await callVerifiedRpc('upsert_company_holiday', {
            p_company_id: window.currentCompanyId,
            p_holiday_date: date,
            p_holiday_name: name,
            p_holiday_type: type
        }, { autoRelogin: true });
        if (error) throw error;
        if (!data?.success) throw new Error(data?.error || '儲存失敗');
        showToast(data.updated_existing ? '✅ 已更新該日假日' : '✅ 已新增假日');
        if (nameEl) nameEl.value = '';
        const sel = document.getElementById('holidayYear');
        if (sel && sel.value !== date.slice(0, 4)) sel.value = date.slice(0, 4);
        loadHolidayList();
    } catch (e) {
        showToast('❌ ' + friendlyError(e));
    }
}

async function deleteHoliday(date, name) {
    if (!date) return;
    if (!confirm(`確定刪除假日？\n${date} ${name || ''}\n\n刪除後該日會恢復為應出勤日。`)) return;
    try {
        const { data, error } = await callVerifiedRpc('delete_company_holiday', {
            p_company_id: window.currentCompanyId,
            p_holiday_date: date
        }, { autoRelogin: true });
        if (error) throw error;
        if (!data?.success) throw new Error(data?.error || '刪除失敗');
        showToast('✅ 已刪除');
        loadHolidayList();
    } catch (e) {
        showToast('❌ ' + friendlyError(e));
    }
}

// ===== 前端計算年資 =====
function calculateAndUpdateMonthsWorked(hireDate, targetElement) {
    if (!hireDate || !targetElement) return;
    
    const hire = new Date(hireDate);
    const today = new Date();
    
    if (hire > today) {
        targetElement.textContent = '0 個月';
        return;
    }
    
    let months = (today.getFullYear() - hire.getFullYear()) * 12 + (today.getMonth() - hire.getMonth());
    if (today.getDate() < hire.getDate()) months--;
    months = Math.max(0, months);
    
    targetElement.textContent = `${months} 個月`;
}

// ===== 權限分級 =====
const ROLE_PERMISSIONS = {
    platform_admin: {
        admin_pages: ['employees', 'leave', 'attendance', 'schedule', 'payroll', 'settings', 'announcements', 'requests', 'restaurant', 'booking', 'members', 'location', 'report', 'staff', 'lunch', 'client', 'fieldwork'],
        payroll_locked: true
    },
    admin: {
        admin_pages: ['employees', 'leave', 'attendance', 'schedule', 'payroll', 'settings', 'announcements', 'requests', 'restaurant', 'booking', 'members', 'location', 'report', 'staff', 'lunch', 'client', 'fieldwork'],
        payroll_locked: true
    },
    manager: {
        admin_pages: ['leave', 'attendance', 'schedule', 'announcements'],
        payroll_locked: false
    },
    user: {
        admin_pages: [],
        payroll_locked: false
    }
};

function getCurrentRole() {
    // isPlatformAdmin 可能由 auth.js 設定在 window 上（ES module 無法直接改 common.js 的 let 變數）
    if ((isPlatformAdmin || window.isPlatformAdmin) && !window.viewAsEmployee) return 'platform_admin';
    return (window.currentAdminEmployee?.role || currentEmployee?.role) || 'user';
}

function getRolePermissions() {
    return ROLE_PERMISSIONS[getCurrentRole()] || ROLE_PERMISSIONS.user;
}

// 套用 admin 頁面權限（隱藏無權限的格子）
function applyAdminPermissions() {
    const perms = getRolePermissions();
    const allowed = perms.admin_pages || [];
    document.querySelectorAll('[data-permission]').forEach(function(el) {
        const perm = el.getAttribute('data-permission');
        el.style.display = allowed.includes(perm) ? '' : 'none';
    });
}

// ===== 薪酬密碼鎖 =====
function checkPayrollAccess(callback) {
    const perms = getRolePermissions();
    if (!perms.admin_pages.includes('payroll')) {
        showToast('⛔ 您沒有權限查看薪酬資料');
        return;
    }
    if (perms.payroll_locked) {
        showPayrollPasswordDialog(callback);
    } else {
        callback();
    }
}

function showPayrollPasswordDialog(callback) {
    if (isPayrollUnlockedInMemory()) { callback(); return; }

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.6);z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.innerHTML = '<div style="background:#fff;border-radius:20px;padding:28px;max-width:360px;width:100%;text-align:center;">' +
        '<div style="font-size:40px;margin-bottom:12px;">🔒</div>' +
        '<div style="font-size:18px;font-weight:800;margin-bottom:4px;">薪酬管理</div>' +
        '<div style="font-size:13px;color:#64748B;margin-bottom:20px;">請輸入管理密碼</div>' +
        // 左右 padding 對稱（皆 46px），眼睛按鈕蓋在右側才不會把置中的文字推歪
        '<div style="position:relative;margin-bottom:16px;">' +
        '<input type="password" id="payrollPwInput" placeholder="輸入密碼" style="width:100%;padding:14px 46px;border:2px solid #E2E8F0;border-radius:12px;font-size:16px;text-align:center;font-family:inherit;box-sizing:border-box;" onkeypress="if(event.key===\'Enter\')verifyPayrollPw()">' +
        '<button type="button" id="payrollPwToggle" onclick="togglePayrollPwVisibility()" aria-label="顯示密碼" title="顯示密碼" style="position:absolute;right:6px;top:50%;transform:translateY(-50%);border:none;background:transparent;cursor:pointer;font-size:18px;line-height:1;padding:8px;">👁️</button>' +
        '</div>' +
        '<div style="display:flex;gap:10px;">' +
        '<button onclick="this.closest(\'div\').parentElement.parentElement.remove()" style="flex:1;padding:12px;background:#F1F5F9;border:none;border-radius:10px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">取消</button>' +
        '<button onclick="verifyPayrollPw()" style="flex:1;padding:12px;background:#6366F1;color:#fff;border:none;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">確認</button>' +
        '</div>' +
        '<div id="payrollPwError" style="color:#EF4444;font-size:12px;margin-top:10px;display:none;">密碼錯誤</div>' +
        '</div>';
    document.body.appendChild(overlay);

    window._payrollCallback = callback;
    window._payrollOverlay = overlay;

    setTimeout(function() { document.getElementById('payrollPwInput')?.focus(); }, 100);
}

// 密碼欄位顯示/隱藏切換（共用）
// btn 直接傳元素本身（inline onclick 用 this），不必每個欄位都給按鈕一個 id
window.togglePasswordField = function(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input || !btn) return;
    const willShow = input.type === 'password';
    input.type = willShow ? 'text' : 'password';
    btn.textContent = willShow ? '🙈' : '👁️';
    btn.setAttribute('aria-label', willShow ? '隱藏密碼' : '顯示密碼');
    btn.setAttribute('title', willShow ? '隱藏密碼' : '顯示密碼');
    // 切回輸入框並把游標移到最後，避免切換後要再點一次才能繼續打
    input.focus();
    const end = input.value.length;
    try { input.setSelectionRange(end, end); } catch (e) { /* type=password 在部分瀏覽器不支援，忽略 */ }
};

// 薪酬管理密碼對話框專用（沿用舊名，避免其他地方已經在呼叫）
window.togglePayrollPwVisibility = function() {
    window.togglePasswordField('payrollPwInput', document.getElementById('payrollPwToggle'));
};

// 薪酬密碼是否已設定（136／137：DB 只給 configured 旗標，密碼本身只有伺服器端的雜湊）
function isPayrollPasswordConfigured() {
    const v = getCachedSetting('payroll_password');
    return !!(v && typeof v === 'object' && (v.configured === true || (typeof v.password === 'string' && v.password !== '')));
}

// 送到 line-push（action=payroll_unlock）：LIFF 驗身分 → DB 以 bcrypt 比對＋錯誤次數限制 → 短效解鎖
// 回傳 { ok, code, message, expiresAt }
async function requestPayrollUnlock(password) {
    const companyId = window.currentCompanyId || window.currentEmployee?.company_id || currentEmployee?.company_id;
    if (!companyId) return { ok: false, code: 'missing_company', message: '目前公司資料尚未就緒' };
    const r = await callVerifiedAction('payroll_unlock', { company_id: companyId, password: String(password || '') });
    if (!r.ok) return r;
    const expiresAt = Date.parse(r.data && r.data.expires_at) || (Date.now() + 60 * 60 * 1000);
    return { ok: true, code: 'ok', expiresAt };
}

function isPayrollUnlockedInMemory() {
    return window._payrollUnlocked === true && Number(window._payrollUnlockExpires || 0) > Date.now();
}

window.verifyPayrollPw = async function() {
    const input = document.getElementById('payrollPwInput')?.value || '';
    const err = document.getElementById('payrollPwError');
    const inp = document.getElementById('payrollPwInput');
    if (window._payrollPwBusy) return;
    window._payrollPwBusy = true;
    let r;
    try {
        r = await requestPayrollUnlock(input);
    } finally {
        window._payrollPwBusy = false;
    }

    if (r.ok) {
        window._payrollUnlocked = true;
        window._payrollUnlockExpires = r.expiresAt;
        if (window._payrollOverlay) window._payrollOverlay.remove();
        if (window._payrollCallback) window._payrollCallback();
    } else {
        if (r.code === 'relogin_redirect') return;
        if (err) {
            err.textContent = r.code === 'wrong_password' ? '密碼錯誤' : (r.message || '密碼驗證失敗');
            err.style.display = '';
        }
        if (inp) { inp.value = ''; inp.focus(); }
    }
};

window.savePayrollPassword = async function() {
    const pw = document.getElementById('payrollNewPw')?.value.trim();
    if (!pw) { showToast('⚠️ 請輸入密碼'); return; }
    try {
        await saveSetting('payroll_password', { password: pw }, '薪酬管理密碼');
    } catch (e) {
        showToast('❌ 儲存失敗：' + (e?.message || ''));
        return;
    }
    showToast('✅ 密碼已更新');
    document.getElementById('payrollNewPw').value = '';
    window._payrollUnlocked = false;
};

// ===== 視角切換（platform_admin 專用） =====
window.viewAsEmployee = false;

window.toggleViewMode = function() {
    window.viewAsEmployee = !window.viewAsEmployee;
    const btn = document.getElementById('viewToggleBtn');
    if (btn) {
        if (window.viewAsEmployee) {
            btn.innerHTML = '👑 關閉員工視角';
            btn.style.background = '#6366F1';
            btn.style.color = '#fff';
        } else {
            btn.innerHTML = '👁 開啟員工視角';
            btn.style.background = '#fff';
            btn.style.color = '#6366F1';
        }
    }

    // 員工視角隱藏 toggle 開關和管理後台入口
    document.querySelectorAll('.feature-toggle').forEach(function(t) {
        t.style.display = window.viewAsEmployee ? 'none' : '';
    });
    const adminEntry = document.getElementById('adminEntry');
    if (adminEntry) adminEntry.style.display = window.viewAsEmployee ? 'none' : 'block';

    // 切換視角時直接用已有快取重新套用，不清除快取（避免 companyId 為空時設定丟失）
    applyFeatureVisibility();
};

// ===== 管理員功能 =====
// [優化] 直接從已載入的 currentEmployee 判斷，不再額外查詢 DB
function checkIsAdmin() {
    if (!currentEmployee) return false;
    if (window.viewAsEmployee) return false;
    return currentEmployee.role === 'admin' || isPlatformAdmin;
}

// [優化] 直接從已載入的 currentEmployee 取得，不再額外查詢 DB
function getAdminInfo() {
    if (!currentEmployee || currentEmployee.role !== 'admin') return null;
    return currentEmployee;
}

// ===== 124：employees 寫入一律走 RPC（RLS 已收掉 anon 的 INSERT/UPDATE/DELETE） =====
// 131／132：改經 line-push Edge Function 驗 LIFF 身分後代呼叫（前端不再自己報管理員的 line_user_id）
// 回傳 { data, error }，error 為 Error 或 null，方便既有 try/throw 寫法直接沿用；data＝RPC 原本的回傳內容
async function verifiedEmployeeCall(action, payload, fallbackMessage) {
    const result = await callVerifiedAction(action, payload);
    if (!result.ok) {
        const err = new Error(result.message || fallbackMessage);
        err.code = result.code;
        // 保留 RPC 原本的失敗格式（例如核准待審員工時靠 data.error_code === 'duplicate_number' 重試下一個工號）
        return { data: { success: false, error: err.message, error_code: result.code }, error: err };
    }
    return { data: result.data?.result || { success: true }, error: null };
}

async function rpcUpdateEmployee(employeeId, updates, companyId) {
    return verifiedEmployeeCall('employee_update', {
        company_id: companyId || window.currentCompanyId,
        employee_id: employeeId,
        updates: updates
    }, '更新失敗');
}

async function rpcCreateEmployee(fields, companyId) {
    return verifiedEmployeeCall('employee_create', {
        company_id: companyId || window.currentCompanyId,
        data: fields
    }, '新增失敗');
}

async function rpcDeletePendingEmployee(employeeId, companyId) {
    return verifiedEmployeeCall('employee_delete_pending', {
        company_id: companyId || window.currentCompanyId,
        employee_id: employeeId
    }, '刪除失敗');
}

async function updateEmployeeRole(employeeId, newRole) {
    try {
        const { error } = await rpcUpdateEmployee(employeeId, { role: newRole });
        if (error) throw error;
        return { success: true };
    } catch (err) {
        console.error('更新員工角色失敗:', err);
        return { success: false, error: err.message };
    }
}

async function adjustEmployeeBonus(employeeId, year, bonusAmount, reason) {
    try {
        const { error } = await sb.from('annual_bonus')
            .upsert({
                employee_id: employeeId,
                year: year,
                final_bonus: bonusAmount,
                manager_adjustment: bonusAmount,
                ai_recommendation: reason,
                is_approved: true,
                updated_at: new Date().toISOString()
            });
        
        if (error) throw error;
        return { success: true };
    } catch (err) {
        console.error('調整獎金失敗:', err);
        return { success: false, error: err.message };
    }
}

function initBottomNav() { /* 已停用 */ }


// ===== 申請管理（管理後台） =====
let reqMgrFilter = 'all';

function switchReqMgrFilter(filter, btn) {
    reqMgrFilter = filter;
    document.querySelectorAll('.reqMgrTab').forEach(function(b) {
        b.style.background = 'transparent'; b.style.color = '#94A3B8'; b.style.boxShadow = 'none';
    });
    if (btn) { btn.style.background = '#fff'; btn.style.color = '#4F46E5'; btn.style.boxShadow = '0 1px 4px rgba(0,0,0,.08)'; }
    loadAllRequests();
}

async function loadAllRequests() {
    const el = document.getElementById('reqMgrList');
    if (!el) return;
    el.innerHTML = '<p style="text-align:center;color:#666;">載入中...</p>';

    try {
        let query = sb.from('requests')
            .select('*, employees!requests_employee_id_fkey(name, department)')
            .order('created_at', { ascending: false })
            .limit(50);

        if (currentCompanyId) query = query.eq('company_id', currentCompanyId);
        if (reqMgrFilter !== 'all') {
            if (reqMgrFilter === 'completed') {
                query = query.in('status', ['completed', 'rejected']);
            } else {
                query = query.eq('status', reqMgrFilter);
            }
        }

        const { data, error } = await query;
        if (error) throw error;

        if (!data || data.length === 0) {
            el.innerHTML = '<p style="text-align:center;color:#94A3B8;padding:30px;">沒有申請紀錄</p>';
            return;
        }

        el.innerHTML = data.map(function(r) {
            return renderAdminRequestCard(r);
        }).join('');
    } catch(e) {
        console.error(e);
        el.innerHTML = '<p style="text-align:center;color:#EF4444;">載入失敗</p>';
    }
}

function renderAdminRequestCard(r) {
    const typeLabel = r.type === 'repair' ? '🔧 報修' : '🛒 採購';
    const typeBg = r.type === 'repair' ? '#DBEAFE' : '#F3E8FF';
    const typeColor = r.type === 'repair' ? '#1E40AF' : '#6B21A8';

    const statusMap = {
        pending:     { label: '待審核', bg: '#FEF3C7', color: '#92400E' },
        approved:    { label: '已核准', bg: '#DBEAFE', color: '#1E40AF' },
        in_progress: { label: '進行中', bg: '#D1FAE5', color: '#065F46' },
        completed:   { label: '已完成', bg: '#EDE9FE', color: '#5B21B6' },
        rejected:    { label: '已退回', bg: '#FEE2E2', color: '#991B1B' }
    };
    const st = statusMap[r.status] || statusMap.pending;

    const urgencyMap = {
        urgent: { label: '🔴 急迫', bg: '#FEE2E2', color: '#991B1B' },
        high:   { label: '⚡ 緊急', bg: '#FEF3C7', color: '#92400E' }
    };
    const urg = urgencyMap[r.urgency];

    const empName = r.employees?.name || '未知';
    const empDept = r.employees?.department ? ' (' + escapeHTML(r.employees.department) + ')' : '';

    const date = new Date(r.created_at);
    const dateStr = (date.getMonth() + 1) + '/' + date.getDate() + ' ' +
        String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');

    const costStr = r.estimated_cost ? ' | $' + Number(r.estimated_cost).toLocaleString() : '';

    let html = '<div style="background:#fff;border-radius:14px;padding:14px 14px 14px 18px;margin-bottom:10px;box-shadow:0 2px 8px rgba(0,0,0,.04);border-left:4px solid ' +
        (r.status === 'pending' ? '#F59E0B' : r.status === 'approved' ? '#3B82F6' : r.status === 'in_progress' ? '#10B981' : r.status === 'completed' ? '#8B5CF6' : '#EF4444') + ';">';
    html += '<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap;">';
    html += '<span style="display:inline-block;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:700;background:' + typeBg + ';color:' + typeColor + ';">' + typeLabel + '</span>';
    html += '<span style="display:inline-block;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:700;background:' + st.bg + ';color:' + st.color + ';">' + st.label + '</span>';
    if (urg) html += '<span style="display:inline-block;padding:2px 8px;border-radius:12px;font-size:11px;font-weight:700;background:' + urg.bg + ';color:' + urg.color + ';">' + urg.label + '</span>';
    html += '</div>';
    html += '<div style="font-size:14px;font-weight:700;color:#1F2937;margin-bottom:2px;">' + escapeHTML(r.title) + '</div>';
    html += '<div style="font-size:12px;color:#64748B;margin-bottom:6px;">' + escapeHTML(empName) + empDept + ' · ' + dateStr + costStr + '</div>';
    if (r.description) html += '<div style="font-size:12px;color:#94A3B8;margin-bottom:8px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">' + escapeHTML(r.description) + '</div>';

    // 操作按鈕
    if (r.status === 'pending') {
        html += '<div style="display:flex;gap:6px;">';
        html += '<button data-id="' + esc(r.id) + '" onclick="approveRequest(this.dataset.id)" style="flex:1;padding:8px;border:none;border-radius:8px;background:#D1FAE5;color:#065F46;font-weight:700;font-size:12px;cursor:pointer;">✓ 核准</button>';
        html += '<button data-id="' + esc(r.id) + '" onclick="rejectRequest(this.dataset.id)" style="flex:1;padding:8px;border:none;border-radius:8px;background:#FEE2E2;color:#991B1B;font-weight:700;font-size:12px;cursor:pointer;">✕ 退回</button>';
        html += '</div>';
    } else if (r.status === 'approved') {
        html += '<button data-id="' + esc(r.id) + '" onclick="updateRequestStatus(this.dataset.id,\'in_progress\')" style="width:100%;padding:8px;border:none;border-radius:8px;background:#DBEAFE;color:#1E40AF;font-weight:700;font-size:12px;cursor:pointer;">🔄 標記進行中</button>';
    } else if (r.status === 'in_progress') {
        html += '<button data-id="' + esc(r.id) + '" onclick="updateRequestStatus(this.dataset.id,\'completed\')" style="width:100%;padding:8px;border:none;border-radius:8px;background:#EDE9FE;color:#5B21B6;font-weight:700;font-size:12px;cursor:pointer;">✔ 標記完成</button>';
    }
    if (r.status === 'rejected' && r.rejection_reason) {
        html += '<div style="margin-top:6px;padding:6px 10px;background:#FEE2E2;border-radius:8px;font-size:12px;color:#991B1B;">退回原因：' + escapeHTML(r.rejection_reason) + '</div>';
    }

    html += '</div>';
    return html;
}

async function approveRequest(id) {
    try {
        await sb.from('requests').update({
            status: 'approved',
            approver_id: currentEmployee.id,
            approved_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        }).eq('id', id);
        showToast('✅ 已核准');
        loadAllRequests();
    } catch(e) { showToast('❌ 操作失敗'); }
}

async function rejectRequest(id) {
    const reason = prompt('請輸入退回原因：');
    if (reason === null) return;
    try {
        await sb.from('requests').update({
            status: 'rejected',
            approver_id: currentEmployee.id,
            rejection_reason: reason || '',
            updated_at: new Date().toISOString()
        }).eq('id', id);
        showToast('已退回');
        loadAllRequests();
    } catch(e) { showToast('❌ 操作失敗'); }
}

async function updateRequestStatus(id, status) {
    try {
        const update = { status: status, updated_at: new Date().toISOString() };
        await sb.from('requests').update(update).eq('id', id);
        showToast('✅ 已更新');
        loadAllRequests();
    } catch(e) { showToast('❌ 操作失敗'); }
}

// ===== 功能顯示設定 =====
// 優先從 companies.features 讀取（多租戶），fallback 到 system_settings
const DEFAULT_FEATURES = {
    leave: true,         // 我要請假（預設開啟）
    attendance: true,    // 考勤查詢（預設開啟）
    salary: false,       // 薪資查詢（移至 admin.html，預設關閉）
    lunch: false,        // 便當訂購（需 Platform Admin 開啟）
    fieldwork: false,    // 外勤/業務（需 Platform Admin 開啟）
    sales_target: false, // 業務目標（需 Platform Admin 開啟）
    store_ordering: false,// 線上點餐（需 Platform Admin 開啟，餐飲業）
    booking: false,      // 預約系統（需 Platform Admin 開啟，餐飲業）
    loyalty: false,      // 集點會員（需 Platform Admin 開啟，付費）
    requests: true,      // 申請管理（預設開啟）
    booking_service: false // 預約系統-服務業（需 Platform Admin 開啟）
};

function getFeatureVisibility() {
    // 三層 AND 邏輯：產業預設 × 平台允許 × 管理員開啟 → 才顯示
    let result = { ...DEFAULT_FEATURES };

    // 第 0 層：產業別預設（使用 INDUSTRY_TEMPLATES）
    const industry = currentCompanyIndustry || 'general';
    const template = window.INDUSTRY_TEMPLATES?.[industry];
    if (template && template.features) {
        Object.keys(template.features).forEach(k => {
            result[k] = template.features[k];
        });
    }

    // 第一層：平台管理員設定（companies.features）
    if (currentCompanyFeatures) {
        for (const key of Object.keys(result)) {
            if (currentCompanyFeatures[key] === true) result[key] = true;
            if (currentCompanyFeatures[key] === false) result[key] = false;
        }
    }

    // 第二層：公司管理員設定（system_settings.feature_visibility）
    // 只能進一步關閉平台允許的功能，不能開啟平台禁止的功能
    const adminSettings = getCachedSetting('feature_visibility');
    if (adminSettings) {
        // 只套用已知的 feature key，忽略舊格式的 schedule/requests 等
        for (const key of Object.keys(result)) {
            if (result[key] === true && adminSettings[key] === false) {
                result[key] = false;
            }
        }
    }

    return result;
}

// 根據設定隱藏首頁「中間選單」項目
function applyFeatureVisibility() {
    const features = getFeatureVisibility();

    document.querySelectorAll('.menu-grid .menu-item[data-feature]').forEach(item => {
        const keys = item.getAttribute('data-feature').split(',').map(k => k.trim());
        const visible = keys.some(k => features[k] === true);

        if (checkIsAdmin() && !window.viewAsEmployee) {
            // 業主視角：顯示所有「第一層允許」的格子，讓業主知道可控制哪些
            // 第一層（companies.features）決定格子是否存在
            const firstLayerVisible = keys.some(k => {
                let v = DEFAULT_FEATURES[k] !== undefined ? DEFAULT_FEATURES[k] : false;
                if (currentCompanyFeatures && currentCompanyFeatures[k] !== undefined) v = currentCompanyFeatures[k];
                return v === true;
            });
            item.style.display = firstLayerVisible ? '' : 'none';
            item.style.opacity = '1';
        } else {
            // 員工視角：兩層都 true 才顯示
            item.style.display = visible ? '' : 'none';
            item.style.opacity = '1';
            // 職位限制：外勤/業務只有「業務」職位才看得到
            if (visible && (keys.includes('fieldwork') || keys.includes('sales_target'))) {
                if (currentEmployee && currentEmployee.position !== '業務') {
                    item.style.display = 'none';
                }
            }
        }
    });
}

// ===== 首頁功能 toggle 開關（業主專用，控制第二層 feature_visibility）=====
function renderFeatureToggles() {
    if (!checkIsAdmin() || window.viewAsEmployee) {
        // 非業主或員工視角：移除所有已存在的 toggle
        document.querySelectorAll('.feature-toggle').forEach(function(t) { t.remove(); });
        return;
    }

    const fvSetting = getCachedSetting('feature_visibility') || {};

    document.querySelectorAll('.menu-grid .menu-item[data-feature]').forEach(function(el) {
        // 已有 toggle 就跳過
        if (el.querySelector('.feature-toggle')) return;

        const featureKeys = el.getAttribute('data-feature');
        const firstKey = featureKeys.split(',')[0].trim();
        // feature_visibility 預設全 true
        const isOn = fvSetting[firstKey] !== undefined ? fvSetting[firstKey] : true;

        const toggle = document.createElement('div');
        toggle.className = 'feature-toggle';
        toggle.style.cssText = 'position:absolute;top:6px;right:6px;z-index:5;';
        toggle.innerHTML = '<label style="display:flex;align-items:center;cursor:pointer;">' +
            '<input type="checkbox" data-feature-key="' + featureKeys + '" ' + (isOn ? 'checked' : '') +
            ' onchange="toggleFeatureSwitch(this)" style="display:none;">' +
            '<div style="width:36px;height:20px;background:' + (isOn ? '#22C55E' : '#CBD5E1') +
            ';border-radius:10px;position:relative;transition:background .2s;">' +
            '<div style="width:16px;height:16px;background:#fff;border-radius:50%;position:absolute;top:2px;' +
            (isOn ? 'right:2px;' : 'left:2px;') + 'transition:all .2s;box-shadow:0 1px 3px rgba(0,0,0,.2);"></div>' +
            '</div></label>';

        toggle.querySelector('label').onclick = function(e) { e.stopPropagation(); };
        el.appendChild(toggle);
    });
}

window.toggleFeatureSwitch = async function(checkbox) {
    const keys = checkbox.getAttribute('data-feature-key').split(',');
    const isOn = checkbox.checked;

    const companyId = window.currentCompanyId || currentEmployee?.company_id;
    if (!companyId) {
        console.warn('toggleFeatureSwitch: no companyId');
        checkbox.checked = !isOn;
        return;
    }

    // 讀取現有 feature_visibility，更新指定 key
    const fv = Object.assign({}, getCachedSetting('feature_visibility') || {
        leave:true, attendance:true, salary:true, lunch:true,
        fieldwork:true, sales_target:true, store_ordering:true, booking:true, loyalty:true
    });
    keys.forEach(function(k) { fv[k.trim()] = isOn; });

    try {
        // 寫入 system_settings.feature_visibility（第二層）
        await saveSetting('feature_visibility', fv, '功能開關（第二層，業主微調）');

        // saveSetting 已呼叫 invalidateSettingsCache + loadSettings(true)
        // 額外確保記憶體快取同步（避免 getCachedSetting 讀到舊值）
        if (_settingsCache) _settingsCache['feature_visibility'] = fv;

        // 更新 toggle 外觀
        const track = checkbox.nextElementSibling;
        track.style.background = isOn ? '#22C55E' : '#CBD5E1';
        const knob = track.firstElementChild;
        if (isOn) { knob.style.left = ''; knob.style.right = '2px'; }
        else { knob.style.right = ''; knob.style.left = '2px'; }

        // 立即重新套用顯示邏輯
        applyFeatureVisibility();
    } catch(e) {
        console.error('儲存失敗:', e);
        checkbox.checked = !isOn;
        showToast('❌ 儲存失敗');
    }
};

// ===== 加班申請 =====
async function submitOvertime() {
    const tr = (key) => (typeof tEmployee === 'function' ? tEmployee(key) : key);
    if (!currentEmployee) return showToast('❌ ' + tr('loginFirst'));
    const date = document.getElementById('otDate')?.value;
    const hours = parseFloat(document.getElementById('otHours')?.value);
    const reason = document.getElementById('otReason')?.value;
    const compType = document.getElementById('otCompType')?.value || 'pay';
    const statusEl = document.getElementById('otStatus');

    if (!date || !hours || hours <= 0) return showToast('❌ ' + tr('overtimeMissingFields'));
    if (hours > 12) return showToast('❌ ' + tr('overtimeMaxHours'));

    const otBtn = document.querySelector('[onclick="submitOvertime()"]');
    setBtnLoading(otBtn, true);

    try {
        // 使用 SECURITY DEFINER RPC 繞過 RLS（050 SQL）
        const { data: rpcResult, error: rpcError } = await callSelfRpc('submit_overtime_request', {
            p_ot_date: date,
            p_hours: hours,
            p_reason: reason || '',
            p_compensation_type: compType
        }, { autoRelogin: true });
        if (rpcError) throw rpcError;
        if (rpcResult && !rpcResult.success) throw new Error(rpcResult.error);

        showToast('✅ ' + tr('overtimeSubmitSuccess'));
        if (statusEl) { statusEl.className = 'status-box show success'; statusEl.textContent = '✅ ' + tr('overtimeSubmitReview'); }
        loadOvertimeHistory();

        const compLabel = compType === 'pay' ? '加班費' : '補休';
        sendAdminNotify(`🔔 ${currentEmployee.name} 申請加班\n📅 ${date} ${hours}小時\n💰 ${compLabel}\n📝 ${reason || '無附原因'}`, { category: 'overtime' });
    } catch(e) {
        showToast('❌ ' + tr('overtimeSubmitFailed') + '：' + friendlyError(e));
    } finally {
        setBtnLoading(otBtn, false, tr('submitOvertime'));
    }
}

async function loadOvertimeHistory() {
    const list = document.getElementById('overtimeHistoryList');
    if (!currentEmployee || !liffProfile || !list) return;
    const tr = (key) => (typeof tEmployee === 'function' ? tEmployee(key) : key);

    try {
        // 使用 SECURITY DEFINER RPC 繞過 RLS（050 SQL）
        const { data } = await callSelfRpc('get_my_overtime_requests', {
            p_limit: 10
        });
        
        if (!data || data.length === 0) {
            list.innerHTML = `<p class="text-center-muted-sm">${escapeHTML(tr('noOvertimeHistory'))}</p>`;
            return;
        }

        const statusMap = {
            pending: tr('leaveStatusPending'),
            approved: tr('leaveStatusApproved'),
            rejected: tr('leaveStatusRejected')
        };
        const statusColor = { pending: '#F59E0B', approved: '#059669', rejected: '#DC2626' };

        list.innerHTML = data.map(r => {
            const comp = r.compensation_type === 'pay' ? `💰 ${tr('overtimePayLabel')}` : `🏖️ ${tr('compLeaveLabel')}`;
            const finalH = r.final_hours != null ? ` → ${tr('overtimeFinalPay')} ${r.final_hours}h` : '';
            return `
            <div class="attendance-item" style="border-left-color:${statusColor[r.status] || '#ccc'};">
                <div class="date">
                    <span>📅 ${escapeHTML(r.ot_date)} · ${r.planned_hours}h · ${escapeHTML(comp)}</span>
                    <span class="badge ${r.status === 'approved' ? 'badge-success' : r.status === 'rejected' ? 'badge-danger' : 'badge-warning'}">
                        ${escapeHTML(statusMap[r.status] || r.status)}${escapeHTML(finalH)}
                    </span>
                </div>
                <div class="text-sm-muted">${escapeHTML(r.reason)}</div>
                ${r.status === 'approved' && r.approved_hours ? `<div class="text-xs-success">${escapeHTML(tr('overtimeApprovedHours'))} ${r.approved_hours}h${r.actual_hours != null ? ` · ${escapeHTML(tr('overtimeActualHours'))} ${r.actual_hours}h` : ''}${escapeHTML(finalH)}</div>` : ''}
                ${r.status === 'rejected' && r.rejection_reason ? `<div class="rejection-box">❌ ${escapeHTML(r.rejection_reason)}</div>` : ''}
            </div>`;
        }).join('');
    } catch(e) {
        list.innerHTML = `<p class="text-center-error">${escapeHTML(tr('loadFailed'))}</p>`;
    }
}

// ===== 操作日誌 =====
async function writeAuditLog(action, targetTable, targetId, targetName, details = null) {
    try {
        await sb.from('hr_audit_logs').insert({
            actor_id: currentEmployee?.id || null,
            actor_name: currentEmployee?.name || 'System',
            company_id: window.currentCompanyId || null,
            action, target_table: targetTable,
            target_id: String(targetId || ''),
            target_name: targetName || '',
            details: details
        });
    } catch(e) { console.warn('Audit log failed (non-critical):', e); }
}

// ===== 重要公告彈窗（登入時自動跳出） =====
async function checkForcedAnnouncements() {
    if (!currentEmployee) return;
    try {
        const now = new Date().toISOString();
        let query = sb.from('announcements')
            .select('id, title, content, type, created_at, publish_at, expire_at, company_id, is_popup')
            .eq('is_active', true)
            .eq('is_popup', true)
            .eq('type', 'urgent')
            .lte('publish_at', now)
            .order('created_at', { ascending: false })
            .limit(20);
        if (currentCompanyId) query = query.eq('company_id', currentCompanyId);

        let { data: forced } = await query;
        forced = (forced || []).filter(function(a) {
            return !a.expire_at || new Date(a.expire_at) > new Date();
        });
        if (forced.length === 0) return;

        const ids = forced.map(function(a) { return a.id; });
        const { data: acks } = await sb.from('announcement_acknowledgments')
            .select('announcement_id')
            .eq('employee_id', currentEmployee.id)
            .in('announcement_id', ids)
            .limit(100);

        const ackedIds = (acks || []).map(function(a) { return a.announcement_id; });
        const unacked = forced.filter(function(a) { return ackedIds.indexOf(a.id) === -1; });
        if (unacked.length === 0) return;

        showPopupAnnouncement(unacked[0]);
    } catch(e) { console.warn('Forced announcement check failed:', e); }
}

function showPopupAnnouncement(a) {
    const existing = document.getElementById('forcedAnnModal');
    if (existing) existing.remove();

    const typeColor = { urgent:'#DC2626', important:'#EA580C', info:'#2563EB' }[a.type] || '#64748B';

    const modal = document.createElement('div');
    modal.id = 'forcedAnnModal';
    modal.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.7);z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;';
    modal.innerHTML = '<div style="background:#fff;border-radius:20px;max-width:380px;width:100%;padding:24px;animation:pageIn 0.3s ease-out;">' +
        '<div style="text-align:center;font-size:48px;margin-bottom:12px;">🚨</div>' +
        '<div style="text-align:center;font-size:12px;color:#EF4444;font-weight:700;margin-bottom:4px;">緊急公告</div>' +
        '<h3 style="text-align:center;font-size:18px;font-weight:800;color:' + typeColor + ';margin-bottom:12px;">' + escapeHTML(a.title) + '</h3>' +
        (a.content ? '<div style="font-size:14px;color:#374151;line-height:1.8;padding:14px;background:#F8FAFC;border-radius:12px;margin-bottom:16px;max-height:300px;overflow-y:auto;white-space:pre-wrap;">' + escapeHTML(a.content) + '</div>' : '') +
        '<button id="forcedAckBtn" data-id="' + esc(a.id) + '" onclick="acknowledgeForcedAnnouncement(this.dataset.id)" style="width:100%;padding:14px;border:none;border-radius:12px;background:' + typeColor + ';color:#fff;font-size:15px;font-weight:800;cursor:pointer;font-family:inherit;">✅ 我已閱讀並確認</button>' +
        '<p style="font-size:10px;color:#94A3B8;text-align:center;margin-top:8px;">確認後才能繼續使用系統</p>' +
    '</div>';
    document.body.appendChild(modal);
}

async function acknowledgeForcedAnnouncement(announcementId) {
    const btn = document.getElementById('forcedAckBtn');
    if (btn) { btn.disabled = true; btn.textContent = '處理中...'; }
    try {
        await sb.from('announcement_acknowledgments').insert({
            announcement_id: announcementId,
            employee_id: currentEmployee.id
        });
        writeAuditLog('acknowledge', 'announcements', announcementId, currentEmployee.name, { announcement_id: announcementId });
        const modal = document.getElementById('forcedAnnModal');
        if (modal) modal.remove();
        showToast('✅ 已確認');
        setTimeout(function() { checkForcedAnnouncements(); }, 300);
    } catch(e) {
        showToast('❌ 確認失敗');
        if (btn) { btn.disabled = false; btn.textContent = '✅ 我已閱讀並確認'; }
    }
}

// ===== 勞健保級距查表 =====
async function getInsuranceBracket(monthlySalary) {
    try {
        const { data } = await sb.rpc('get_insurance_bracket', { p_salary: monthlySalary });
        if (data && data.length > 0) return data[0];
    } catch(e) { console.warn('級距查詢失敗，使用預設計算:', e); }
    
    // fallback: 直接計算
    return {
        insured_amount: monthlySalary,
        labor_self: Math.round(monthlySalary * 0.125 * 0.2),
        health_self: Math.round(monthlySalary * 0.0517 * 0.3),
        pension: Math.round(monthlySalary * 0.06)
    };
}

// ===== 頁面離開時清理相機資源 =====
window.addEventListener('beforeunload', stopVideoStream);
document.addEventListener('visibilitychange', function() {
    if (document.hidden) stopVideoStream();
});

// ===== Debug 模式 =====
// [BUG FIX] 移除 window.addEventListener('load') — 各頁面自行處理初始化
// 之前這裡有一個重複的 load 事件監聯器會導致雙重初始化
if (location.search.includes('debug=true')) {
    const script = document.createElement('script');
    script.src = 'https://unpkg.com/vconsole@latest/dist/vconsole.min.js';
    script.onload = () => new window.VConsole();
    document.head.appendChild(script);
}
