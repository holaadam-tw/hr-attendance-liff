const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { JSDOM } = require('jsdom');
const puppeteer = require('puppeteer');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
let checkin = read('checkin.html');
let kiosk = read('kiosk.html');
let overview = read('attendance_overview.html');
let cacheRefs = fs.readdirSync(root)
  .filter(file => file.endsWith('.html'))
  .map(file => read(file))
  .join('\n');
const mutation = process.env.OUTING171_MUTATION || '';

if (mutation === 'mobile_rpc') checkin = checkin.replace("callSelfRpc('attendance_outing_punch'", "callSelfRpc('quick_check_in'");
if (mutation === 'mobile_gps') checkin = checkin.replace('暫時抓不到定位，仍會完成外出憑證', '暫時抓不到定位，請停止送出');
if (mutation === 'mobile_log') checkin = checkin.replace('if (isOutingPunchType()) return;', 'if (false) return;');
if (mutation === 'kiosk_action') kiosk = kiosk.replace("callVerifiedAction('kiosk_outing'", "callVerifiedAction('kiosk_check_in'");
if (mutation === 'overview_escape') overview = overview.replaceAll("escapeHTML(row.employee_name || '')", "(row.employee_name || '')");
if (mutation === 'cache_version') cacheRefs = cacheRefs.replace('common.js?v=20261216-latecount172', 'common.js?v=20261215-broken');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) pass++; else fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function grab(source, name) {
  const start = source.search(new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\('));
  if (start < 0) return '';
  let depth = 0;
  let opened = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; opened = true; }
    if (source[i] === '}' && opened && --depth === 0) return source.slice(start, i + 1);
  }
  return '';
}

function verifyStaticContracts() {
  const camera = grab(checkin, 'captureAndCheckIn');
  const fileCamera = grab(checkin, 'handleCapturePhoto');
  const optionalGps = grab(checkin, 'resolveOptionalOutingLocation');
  const outingRpc = grab(checkin, 'submitOutingPunch');
  const failureLog = grab(checkin, 'logCheckinFailure');
  const ordinaryRpc = grab(checkin, 'submitCheckInRpc');
  const kioskOuting = grab(kiosk, 'doOutingPunch');

  check('兩條手機拍照流程都在上傳後分流外出憑證',
    [camera, fileCamera].every(source => source.indexOf('const publicUrl') < source.indexOf('if (isOutingPunchType())')
      && source.includes('resolveOptionalOutingLocation') && source.includes('submitOutingPunch')));
  check('外出 GPS 失敗或精度不合格會以 null 繼續',
    optionalGps.includes('暫時抓不到定位，仍會完成外出憑證') && (optionalGps.match(/return null;/g) || []).length >= 2);
  check('手機只呼叫 attendance_outing_punch 且允許自動重登',
    outingRpc.includes("callSelfRpc('attendance_outing_punch'") && outingRpc.includes('{ autoRelogin: true }'));
  check('外出／返回不寫入既有打卡失敗稽核', failureLog.includes('if (isOutingPunchType()) return;'));
  check('既有上下班 RPC 名稱與 payload 六欄維持不變',
    ordinaryRpc.includes("callPunchRpcWithRollout('quick_check_in', payload")
      && ['p_line_user_id', 'p_latitude', 'p_longitude', 'p_photo_url', 'p_device_id', 'p_action']
        .every(key => ordinaryRpc.includes(key))
      && !ordinaryRpc.includes('attendance_outing_punch'));
  check('公務機使用獨立 kiosk_outing 動作',
    kioskOuting.includes("callVerifiedAction('kiosk_outing'") && kioskOuting.includes('outing_action: action'));
  check('總覽所有員工姓名輸出都先做 HTML escape',
    grab(overview, 'renderOutingOverviewRow').includes("escapeHTML(row.employee_name || '')"));
  check('外出成功不觸發便當流程',
    !grab(checkin, 'showOutingPunchSuccess').toLowerCase().includes('lunch')
      && !grab(kiosk, 'showOutingResult').includes('kiosk_lunch_default'));
  const commonVersions = [...cacheRefs.matchAll(/common\.js\?v=([^"']+)/g)].map(match => match[1]);
  check('共用快取版本全站一致', commonVersions.length > 0
    && commonVersions.every(version => version === '20261216-latecount172'));
}

async function runOptionalGpsHarness() {
  const dom = new JSDOM('<div id="status"></div>', { runScripts: 'outside-only' });
  dom.window.eval(`
    const GPS_MIN_ACCURACY_M = 3, GPS_MAX_ACCURACY_M = 500;
    async function resolveGpsLocation() { throw new Error('gps_off'); }
    async function refineGpsIfNeeded(loc) { return loc; }
    function ensureCaptureAttemptActive() {}
    function showStatus(el, kind, text) { window.__warning = { kind, text }; }
    ${grab(checkin, 'resolveOptionalOutingLocation')}
  `);
  const value = await dom.window.resolveOptionalOutingLocation(dom.window.document.getElementById('status'), 1);
  check('jsdom：GPS 關閉仍回傳 null 供 RPC 送出', value === null && /仍會完成外出憑證/.test(dom.window.__warning?.text || ''));
}

async function runCameraHarness(functionName, type) {
  const html = '<button id="captureBtn"></button><div id="checkInStatus"></div><canvas id="canvas"></canvas>';
  const dom = new JSDOM(html, { url: 'https://example.test/checkin.html', runScripts: 'outside-only' });
  const w = dom.window;
  const canvas = w.document.getElementById('canvas');
  canvas.getContext = () => ({ translate() {}, scale() {}, drawImage() {} });
  w.__submitted = [];
  w.__failureLogs = 0;
  w.__done = null;
  w.eval(`
    let useCaptureInput = false;
    let currentEmployee = { id:'e1', employee_number:'E001' };
    let currentCheckInType = ${JSON.stringify(type)};
    let captureAttemptSequence = 0, activeCaptureAttemptId = 0;
    const CHECKIN_OPERATION_TIMEOUT_MS = 60000;
    const CONFIG = { BUCKET:'selfies' };
    const sb = { storage:{ from(){ return {
      async upload(){ return { error:null }; },
      getPublicUrl(){ return { data:{ publicUrl:'https://project.test/storage/v1/object/public/selfies/proof.jpg' } }; }
    }; } } };
    function showToast() {}
    function showStatus() {}
    function stopCamera() {}
    function logCheckinFailure(){ window.__failureLogs++; }
    function ensureCaptureAttemptActive(id){ if (activeCaptureAttemptId !== id) { const e=new Error('cancelled'); e._captureCancelled=true; throw e; } }
    async function ensureCameraReadyForCapture(){ return { videoWidth:640, videoHeight:480 }; }
    async function canvasToJpegBlob(){ return { size:1024 }; }
    function getPhotoProcessError(){ return { title:'照片錯誤', message:'照片錯誤' }; }
    function mapCheckinError(){ return { title:'錯誤', message:'錯誤', canRetry:true }; }
    function showCheckinError() { document.getElementById('captureBtn').disabled = false; }
    function isOutingPunchType(){ return currentCheckInType === 'outing' || currentCheckInType === 'return'; }
    async function resolveOptionalOutingLocation(){ return null; }
    async function submitOutingPunch(url, loc, id){ window.__submitted.push({ url, loc, id, type:currentCheckInType }); window.__done?.(); return true; }
    ${functionName === 'captureAndCheckIn' ? '' : `
      window.URL.createObjectURL = () => 'blob:test';
      window.URL.revokeObjectURL = () => {};
      class TestImage {
        constructor(){ this.width=640; this.height=480; }
        set src(value){ Promise.resolve().then(() => this.onload()); }
      }
      window.Image = TestImage;
    `}
    ${grab(checkin, functionName)}
  `);
  if (functionName === 'captureAndCheckIn') {
    await w.captureAndCheckIn();
  } else {
    const done = new Promise(resolve => { w.__done = resolve; });
    const input = { files:[{ name:'photo.jpg' }], value:'photo.jpg' };
    w.handleCapturePhoto(input);
    await done;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return { submissions: w.__submitted, failureLogs: w.__failureLogs };
}

async function runMobileHarnesses() {
  const camera = await runCameraHarness('captureAndCheckIn', 'outing');
  check('jsdom：串流相機流程以 null GPS 送出外出',
    camera.submissions.length === 1 && camera.submissions[0].type === 'outing'
      && camera.submissions[0].loc === null && camera.failureLogs === 0);
  const fileCamera = await runCameraHarness('handleCapturePhoto', 'return');
  check('jsdom：系統相機流程以 null GPS 送出返回',
    fileCamera.submissions.length === 1 && fileCamera.submissions[0].type === 'return'
      && fileCamera.submissions[0].loc === null && fileCamera.failureLogs === 0);
}

async function runRpcRetryHarness() {
  const dom = new JSDOM('<button id="captureBtn" disabled></button><div id="checkInStatus"></div>', { runScripts:'outside-only' });
  dom.window.eval(`
    let currentCheckInType='outing';
    window.currentCompanyId='c1';
    function tEmployee(k){ return k; }
    function showStatus() {}
    function ensureCaptureAttemptActive() {}
    async function callSelfRpc(){ return { data:null, error:{ message:'請先打上班卡' } }; }
    function showCheckinError(title, message, canRetry){ window.__error={title,message,canRetry}; document.getElementById('captureBtn').disabled=false; }
    function showOutingPunchSuccess(){ window.__success=true; }
    ${grab(checkin, 'submitOutingPunch')}
  `);
  const ok = await dom.window.submitOutingPunch('https://project.test/photo.jpg', null, 1);
  check('jsdom：業務錯誤保留伺服器文字且恢復重試', ok === false
    && dom.window.__error?.message === '請先打上班卡' && dom.window.__error?.canRetry === true
    && dom.window.document.getElementById('captureBtn').disabled === false);
}

async function runKioskHarness() {
  const dom = new JSDOM(kiosk, { url:'https://example.test/kiosk.html', runScripts:'outside-only' });
  const w = dom.window;
  w.__calls = [];
  w.eval(`
    let isPunching=false, photoBlob={ size:100 }, currentEmployee={ employee_id:'e1', employee_number:'E001', name:'測試員工' };
    const sb={storage:{from(){return{async upload(){return{error:null}},getPublicUrl(){return{data:{publicUrl:'https://project.test/storage/v1/object/public/selfies/k.jpg'}}}}}}};
    function setActionButtonsBusy(value){ window.__busy=value; }
    async function getOptionalKioskPosition(){ return null; }
    async function callVerifiedAction(action,payload){ window.__calls.push({action,payload}); return {ok:true,data:{result:{success:true,type:'out',name:'測試員工',out_at:'2026-12-15T02:00:00Z',leave_status:'none'}}}; }
    function formatKioskError(v){ return v; }
    function showError(v){ window.__error=v; }
    function showOutingResult(v){ window.__result=v; }
    function tk(k){ return k; }
    ${grab(kiosk, 'doOutingPunch')}
  `);
  w.document.getElementById('stepEmployee').classList.remove('hidden');
  await w.doOutingPunch('out');
  const call = w.__calls[0];
  check('jsdom：公務機上傳照片後送 kiosk_outing，定位可為 null', call?.action === 'kiosk_outing'
    && call.payload.outing_action === 'out' && call.payload.latitude === null && call.payload.longitude === null
    && /\/selfies\//.test(call.payload.photo_url) && w.__result?.success === true && w.__busy === false);
}

function runOverviewXssHarness() {
  const dom = new JSDOM('', { runScripts:'outside-only' });
  dom.window.eval(`
    const CONFIG={SUPABASE_URL:'https://project.test'};
    function escapeHTML(value){ return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
    function fmtTime(){ return '10:00'; }
    ${grab(overview, 'isAllowedOutingPhoto')}
    ${grab(overview, 'renderOutingOverviewRow')}
  `);
  const html = dom.window.renderOutingOverviewRow({
    employee_name:'<img src=x onerror=alert(1)>', employee_number:'E<1', out_at:'x', return_at:null,
    minutes:null, leave_status:'none', no_leave:true, not_returned:true,
    out_photo_url:'javascript:alert(1)', return_photo_url:'https://evil.test/storage/v1/object/public/selfies/x.jpg'
  });
  const noPhoto = dom.window.renderOutingOverviewRow({ employee_name:'甲', out_at:'x', return_at:'y', minutes:1, leave_status:'approved' });
  const withPhoto = dom.window.renderOutingOverviewRow({ employee_name:'甲', out_at:'x', return_at:'y', minutes:1, leave_status:'approved',
    out_photo_url:'https://project.test/storage/v1/object/public/selfies/a.jpg', return_photo_url:'https://project.test/storage/v1/object/public/selfies/b.jpg' });
  check('jsdom：沒有照片的外出／返回會提醒主管，有照片不提醒', noPhoto.includes('外出沒有照片') && noPhoto.includes('返回沒有照片') && !withPhoto.includes('沒有照片'));
  check('jsdom：總覽姓名 escape 且拒絕非本專案照片網址', !html.includes('<img') && html.includes('&lt;img')
    && !html.includes('javascript:') && !html.includes('evil.test'));
}

async function runChromiumLayout() {
  let browser;
  try {
    const candidates = [puppeteer.executablePath(),
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'];
    const executablePath = candidates.find(item => item && fs.existsSync(item));
    if (!executablePath) throw new Error('找不到 Chromium/Chrome/Edge');
    browser = await puppeteer.launch({ headless:true, executablePath, args:['--no-sandbox','--disable-gpu','--disable-dev-shm-usage'] });
    const page = await browser.newPage();
    await page.setViewport({ width:360, height:640, deviceScaleFactor:1 });
    await page.setContent(kiosk.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''), { waitUntil:'domcontentloaded' });
    const layout = await page.evaluate(() => {
      document.getElementById('stepInput').classList.add('hidden');
      document.getElementById('stepEmployee').classList.remove('hidden');
      document.getElementById('empName').textContent='測試員工';
      document.getElementById('empInfo').textContent='E001';
      document.getElementById('photoStatus').style.display='block';
      document.getElementById('actionBtns').style.display='flex';
      document.getElementById('outingActionBtns').style.display='flex';
      document.getElementById('kioskLunchEntry').style.display='block';
      const punch = ['.btn-checkin','.btn-checkout','.btn-outing','.btn-return'].map(selector => {
        const el=document.querySelector(selector), r=el.getBoundingClientRect();
        return { selector, top:r.top, bottom:r.bottom, width:r.width, height:r.height, disabled:el.disabled };
      });
      const auxiliary = ['kioskLunchEntry','kioskLeaveEntry','kioskMakeupEntry'].map(id => {
        const el=document.getElementById(id), r=el.getBoundingClientRect();
        return { id, width:r.width, height:r.height, disabled:el.disabled };
      });
      const cancel=document.querySelector('#stepEmployee .btn-cancel'), cr=cancel.getBoundingClientRect();
      return { width:innerWidth, height:innerHeight, punch, auxiliary, cancel:{width:cr.width,height:cr.height,disabled:cancel.disabled} };
    });
    const outputDir = path.join(root, 'output', 'playwright');
    fs.mkdirSync(outputDir, { recursive:true });
    const screenshot = path.join(outputDir, 'attendance-outing-kiosk-360x640.png');
    await page.screenshot({ path:screenshot, fullPage:false });
    const fourVisible = layout.punch.every(item => item.top >= 0 && item.bottom <= 640 && item.width > 0 && item.height >= 40 && !item.disabled);
    const auxiliaryUsable = layout.auxiliary.every(item => item.width > 0 && item.height > 0 && !item.disabled)
      && layout.cancel.width > 0 && layout.cancel.height > 0 && !layout.cancel.disabled;
    check('Chromium 360×640：四顆打卡鍵同屏可見可按', layout.width === 360 && layout.height === 640 && fourVisible, JSON.stringify(layout.punch));
    check('Chromium：取消、便當、請假、補卡仍為可用控制項', auxiliaryUsable);
    check('Chromium：已保存 360×640 截圖', fs.existsSync(screenshot), path.relative(root, screenshot));
  } finally {
    if (browser) await browser.close();
  }
}

async function main() {
  console.log('\n=== 171 外出／返回前端契約 ===');
  verifyStaticContracts();
  if (!mutation) {
    await runOptionalGpsHarness();
    await runMobileHarnesses();
    await runRpcRetryHarness();
    await runKioskHarness();
    runOverviewXssHarness();
    await runChromiumLayout();
    const mutations = ['mobile_rpc','mobile_gps','mobile_log','kiosk_action','overview_escape','cache_version'];
    for (const name of mutations) {
      const result = spawnSync(process.execPath, [__filename], {
        env:{...process.env, OUTING171_MUTATION:name}, encoding:'utf8'
      });
      check(`突變反向對照 ${name} 會被攔下`, result.status !== 0);
    }
  }
  console.log(`\n結果：${pass} 通過，${fail} 失敗`);
  process.exit(fail ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
