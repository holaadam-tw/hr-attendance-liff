# 架構詳細筆記

## 檔案結構
| 檔案 | 用途 |
|------|------|
| index.html | 員工首頁（功能格子 + 編輯模式） |
| fieldwork.html | 外勤打卡 + 業務週報 + 客戶管理（三 tab） |
| admin.html | 管理後台（地點/員工/排班/薪酬/系統設定） |
| checkin.html | 打卡頁 |
| common.js | 共用函數（saveSetting, loadSettings, applyFeatureVisibility 等） |
| modules/auth.js | 登入驗證、頁面路由、公司切換 |
| modules/settings.js | INDUSTRY_TEMPLATES, LINE推播, 公告, 客戶, 外勤, 公司管理 |
| modules/index.js | ES module → window 綁定（所有 onclick 入口） |
| modules/employees.js | 員工 CRUD, QR Code, 部門管理 |
| modules/leave.js | 請假/排班/午餐管理 |
| modules/store.js | 商店/預約（餐飲業）/會員 |
| booking_service.html | 消費者預約頁（服務業，不需登入，?store=company_id） |
| booking_service_admin.html | 服務業預約後台（4 tab：預約列表/技師/服務項目/時段） |
| modules/payroll.js | 薪資計算 |
| modules/schedules.js | 班表管理 |

## 請假順延後的遲到讀取口徑（172，2026-12-16 已上線：PR #49）

- `attendance.is_late` 是打卡當下事實，172 不更新資料、不改 trigger 或打卡 RPC；所有排除都發生在讀取／統計層。
- DB helper `attendance_is_late_after_leave` 僅接受原 `is_late=true`，班別來源依序為排班、固定班、公司預設；全日假直接排除，上午假到 13:00，時數假必須從班別起點連續銜接，結束落在午休內再順延到午休結束。
- helper 為 `STABLE SECURITY DEFINER`、固定 `public, pg_temp` search path，僅 `service_role` 可直接執行；公開／管理 RPC 由 definer 內部呼叫。無法判斷班別、跨夜班或缺資料時保留原旗標。
- 前端 `isLateAfterLeave` 與 DB 逐分鐘比對；薪資／年終只在排班資料足夠時修正，避免把未知班別誤判為準時。migration 172 已於 2026-12-16 套用。
- 全年或可能超過 PostgREST 單頁上限的查詢必須以唯一穩定排序逐頁讀取，offset 依實收筆數推進，空頁才結束；任一頁失敗不得使用部分資料。

## 外出／返回憑證（171，2026-12-16 已上線：PR #48、line-push 第 23 版）

- `attendance_outings` 是獨立憑證表，僅由 `service_role` 可執行的 verified RPC 存取；RLS 開啟且不建立前端政策。
- 手機由 `attendance_outing_punch`、公務機由 `kiosk_outing` 進入同一個 internal 函式；時間採伺服器 `now()`，工作日採台灣日期。
- 外出／返回不寫入 `attendance`，不改既有上下班、工時、遲到、請假、便當或薪資路徑。本人查詢與公司管理查詢分開，照片只顯示本專案 `selfies` 公開網址。
- migration、Edge、手機、公務機、紀錄與總覽已於 2026-12-16 上線（PR #48、line-push 第 23 版）。

## saveSetting 模式
```javascript
async function saveSetting(key, value, description) {
    // 1. 查 existing by key + company_id
    // 2. existing → update, else → insert
    // 3. invalidateSettingsCache() + loadSettings(true)
}
```

## 功能開關流程
1. `DEFAULT_FEATURES` (common.js) — 全域預設
2. `INDUSTRY_TEMPLATES` (settings.js) — 產業別覆蓋
3. `companies.features` — 平台管理員允許的功能
4. `feature_visibility` (system_settings) — 公司管理員微調（只能關不能開）
5. `applyFeatureVisibility()` — DOM 顯示/隱藏

## 常見陷阱
- 獨立頁面初始化必須先 `initializeLiff()` 再 `checkUserStatus()`，順序不能反
- `checkUserStatus()` 依賴 `liffProfile`（由 `initializeLiff()` 設定），不能直接呼叫
- 獨立頁面不要自行查 employees 覆蓋 `currentCompanyId`，用 `checkUserStatus()` 統一設定
- `toISOString()` 會轉 UTC，台灣 UTC+8 日期會偏移
- **new Date("YYYY-MM-DD") 是 UTC 00:00**：在台灣（UTC+8）與本地 `new Date().setHours(0,0,0,0)` 比較時，「今天」會被誤判為 future。日期比較一律用字串（`ds > getTaiwanDate()`），不用 Date 物件
- **SELECT 指定欄位必須覆蓋所有消費端**：改 SELECT * 為指定欄位時，必須 grep 所有用到回傳資料的地方，確認每個欄位都有列出（已踩坑 3 次）
- **有 RLS 的表不能直接用 anon key SELECT**：前端用 anon key 時 JWT 沒有 line_user_id，`get_my_employee_id()` 回傳 NULL → RLS 擋住查詢。必須透過 `SECURITY DEFINER` RPC 繞過（041_fix_get_monthly_attendance.sql）
- **order.html currentStoreId vs company_id**：`currentStoreId` = `store_profiles.id`，但 `system_settings`/`loyalty_*` 表用 `companies.id`。須用 `window._storeCompanyId`（= `store.company_id`）查詢這些表
- SQL RPC 存入 TIMESTAMPTZ 欄位時必須用 `now()`（UTC），不能用 `now() AT TIME ZONE 'Asia/Taipei'`（會變無時區 TIMESTAMP 被當 UTC 存入，導致 +8 偏移）；日期/時間判定另用 `(now() AT TIME ZONE 'Asia/Taipei')::date/::time`
- system_settings company_id 是 NOT NULL
- sessionStorage 快取需手動清除
- CORS：瀏覽器不能直接呼叫 LINE API，需 Edge Function
- admin.html 系統設定 tab 名稱是 'setting'（不是 'feature'）
- Supabase JS 的 `.maybeSingle()` 回傳 PromiseLike（非標準 Promise），不能直接 `.catch()`，必須用 try/catch 或 `Promise.resolve()` 包裝
- **PostgreSQL RECORD IS NOT NULL 陷阱**：`RECORD IS NOT NULL` 要求所有欄位都非 NULL，若有任何欄位是 NULL 整個 RECORD 被判定為 NULL。永遠用 `.id IS NOT NULL` 取代 `IS NOT NULL`（例如 `v_existing.id IS NOT NULL` 而非 `v_existing IS NOT NULL`）
- **時區規則**：所有 `toLocaleTimeString` / `toLocaleString` / `toLocaleDateString` 必須加 `timeZone: 'Asia/Taipei'`；不能用 `getHours()`/`getMinutes()` 處理 DB 回傳的時間（只有顯示「現在時間」的即時時鐘例外）
- **LIFF 環境檢查 — 頁面四分類**：
  - 員工頁面（index/checkin/records/requests/fieldwork/salary/services/schedule/booking_service_admin）：`initializeLiff({ requireLineApp: true })`
  - 管理頁面（admin via auth.js/platform）：`initializeLiff()` 不帶參數 → 允許瀏覽器 OAuth
  - 消費者頁面（booking/booking_service/order/loyalty）：完全不走 LIFF SDK
  - **loyalty.html 特殊**：不載入 LIFF SDK，LINE 登入改跳 `liff.line.me/{LIFF_ID}?goto=loyalty&store={id}` → index.html handleGotoParam 存 userId 到 sessionStorage → 跳回 loyalty.html 讀取
- **LIFF OAuth 跳轉**：`liff.login()` 不帶 `redirectUri`（避免非 endpoint URL 被 LINE 拒絕 400）；非 index.html 頁面登入前存 `sessionStorage('liff_redirect_page')`，登入成功後自動跳回
- **QA 腳本**：`bash scripts/qa_check.sh`（7 項檢查），commit 前必跑，FAIL 必修
- **回歸測試清單**：CLAUDE.md 末尾有核心頁面開啟測試 + 修改影響範圍對照表，commit 前必確認

## 最近修改記錄
- 2026-03-10: 權限分級 + 薪酬密碼鎖
- 2026-03-11: 首頁直接編輯功能開關，移除 admin 功能管理頁面
- 2026-03-11: 員工視角修復（隱藏 toggle/編輯按鈕）
- 2026-03-11: 地點管理 UI 改善（卡片式+地址+可編輯座標）
- 2026-03-11: 功能格子直接 toggle 開關（platform_admin），移除編輯模式
- 2026-03-12: 統一功能開關架構（9 key），精簡 index.html 為 7 格，platform.html 分組 toggle
- 2026-03-12: 移除 admin.html 底部導航設定（改由 platform admin 統一控制）
- 2026-03-12: 修復 index.html loadActiveOrders() null reference（activeOrdersItem/Badge 已移除）
- 2026-03-12: 完全移除底部導航列（initBottomNav/ALL_NAV_ITEMS/CSS/所有頁面呼叫/admin靜態DOM）
- 2026-03-12: 修復功能開關錯層（toggle改寫companies.features、移除skipFilter、feature_visibility預設全true）
- 2026-03-13: 修復 toggleFeatureSwitch companyId 取值（用 let 變數非 window）、舊 feature_visibility 偵測跳過
- 2026-03-13: 修正 index.html toggle 開關架構：業主 toggle 控制第二層 feature_visibility（saveSetting），非 companies.features；業主視角顯示所有第一層允許的格子
- 2026-03-13: 修正員工流程 loadSettings 時序（必須在 currentCompanyId 設定後）；移除 isLegacy 跳過邏輯；toggleViewMode 不再清快取；renderFeatureToggles 非業主時移除 toggle
- 2026-03-13: 新增申請管理入口（index.html 格子 + common.js requests:true + platform.html toggle）；admin.html 預約管理加「（餐飲業）」；修復 salary_settings employee_id=null 查詢
- 2026-03-14: 新建 fieldwork.html（外勤打卡+業務週報+客戶管理三tab）；services.html 精簡為便當訂購；admin.html 移除客戶管理；clients 表加 employee_id/company_id
- 2026-03-15: booking 格子連結改為 admin.html#booking；auth.js 新增 EMPLOYEE_ALLOWED_HASHES 讓一般員工可存取預約頁；名稱統一為「預約系統（餐飲業）」
- 2026-03-15: 新建服務業預約系統（booking_service.html + booking_service_admin.html）；SQL 018_booking_service.sql；功能 key booking_service；platform.html 新增服務業 preset
- 2026-03-15: booking_service_admin.html 預約列表 UI 改為餐飲業同風格（日期橫向捲軸+統計卡片+狀態膠囊+時間軸分組卡片）；loadBookings 一次抓15天→renderBookingList 前端切換；移除舊 from/to input
- 2026-03-15: booking_service_admin.html 時段設定 tab 改為三區塊（基本設定/時段管理/預約連結+QR Code）；基本設定存 system_settings key=booking_service_settings（interval_minutes, advance_days, auto_confirm）；時段卡片含星期格子+啟停用
- 2026-03-18: service_time_slots 加 slot_end_time（023_service_time_slots_range.sql）；消費者端 expandSlots() 依 interval_minutes 自動切割區間時段；後台 modal 加結束時間 input
- 2026-03-18: 餐飲業預約管理加開放星期格子（store.js toggleBkDayBtn）；儲存到 localStorage + system_settings key=booking_open_days；booking.html 消費者頁讀取後非開放星期灰底不可點
- 2026-03-18: 薪資查詢從 index.html 移至 admin.html（DEFAULT_FEATURES salary=false）；platform.html 移除 salary toggle；新建 loyalty.html（集點會員：點數卡片+記錄+兌換即將推出）；index.html 加 loyalty 格子
- 2026-03-16: checkin.html 相機錯誤分類（showCameraError：NotAllowedError/NotFoundError/NotReadableError 各自 UI 卡片+錯誤代碼）
- 2026-03-16: 打卡改為 LIFF 內雙模式：openCamera() 先試 getUserMedia（電腦/iOS），失敗 fallback 到 input[capture="user"] 觸發系統相機（Android LINE）；handleCapturePhoto() 壓縮+上傳+GPS+RPC；移除外部瀏覽器方案（liff.openWindow/window.open/eid+cid 全移除）
- 2026-03-17: admin.html 便當管理新增「訂餐截止時間」設定（system_settings key=lunch_deadline）；services.html 改用動態截止時間取代寫死 LUNCH_DEADLINE_HOUR=9；saveLunchDeadline/loadLunchDeadline 在 modules/leave.js
- 2026-03-17: checkin.html 相機多重 getUserMedia 重試（4 種 constraints）；captureInput fallback 改 accept="image/jpeg,image/png" capture="user" + showToast 提示；進入打卡頁即檢查 GPS 權限，未開啟顯示步驟提示
- 2026-03-18: quick_check_in RPC 遲到+早退判定（021→022_add_early_leave.sql）：上班→is_late（排班/default_work_start/late_threshold_minutes）；下班→is_early_leave（排班/default_work_end/early_leave_threshold_minutes）；admin.html 考勤設定卡片含上下班時間+遲到早退容忍分鐘；records.html 月曆顯示早退標記
- 2026-03-18: index.html 加入 ?goto= URL 參數跳轉（handleGotoParam），支援 Rich Menu 直接跳轉到 records/leave/attendance/requests/salary/checkin/services/fieldwork/admin
- 2026-03-17: index.html 骨架屏 + 載入優化 + ?goto= URL 跳轉：skeleton 在 LIFF init 後立即顯示；首頁不等天氣/公告載完就顯示；bindPage 預設不加 active；handleGotoParam() 支援 Rich Menu 直接跳轉（records/leave/attendance/requests/salary/checkin/services/fieldwork/admin）
- 2026-03-21: 全頁面時區修正 + initializeLiff requireLineApp 參數 + scripts/qa_check.sh + liff.login() 移除 redirectUri 改 sessionStorage 跳轉（修 admin.html 400）+ CLAUDE.md 回歸測試清單
- 2026-03-21: 025_loyalty.sql — 集點會員系統 4 表（loyalty_members/transactions/rewards/settings）；members: company_id+phone UNIQUE, available_points GENERATED；transactions: source(order/booking/manual)+source_id
- 2026-03-21: loyalty.html 消費者頁（LINE 登入查點數/兌換）+ loyalty_admin.html 後台（4 tab：會員/送點/商品/設定）+ admin.html 加集點格子
- 2026-03-21: 026_loyalty_line_user.sql — loyalty_members 加 line_user_id + UNIQUE(company_id, line_user_id)；識別改用 LINE userId（取代手機）
- 2026-03-21: order.html 加 LIFF SDK（可選 LINE 登入集點）+ awardLoyaltyPoints 改用 line_user_id + system_settings order_mode=dine_in_only 支援；index.html 線上點餐連結加 ?store=currentCompanyId
- 2026-03-21: order.html loadStoreFromSupabase 支援 UUID(company_id) 和 store_slug 雙格式查詢（isUUID 偵測）
- 2026-03-21: admin.html 餐飲設定新增點餐模式（all/dine_in_only/takeout_only）+ 集點開關 + 幾元得1點；儲存到 system_settings key=order_mode/loyalty_enabled/loyalty_points_per_amount；order.html 支援三種模式
- 2026-03-21: admin.html 餐飲設定 tab 重排 → 再改為 5 tab（訂單/菜單/報表/🕐營業/⚙️設定）；營業時間獨立 rdHoursTab；設定 tab 保留點餐設定+LINE群組+基本資料；外帶模式隱藏桌號；QR URL 用 company_id
- 2026-03-21: store.js 移除不存在的 rdLoyalty* DOM 引用；order.html 新增 _storeCompanyId（store.company_id）用於 system_settings/loyalty 查詢
- 2026-03-21: loyalty.html 改為 LINE 登入為主+手機查詢為輔（三 view：loginView/memberView 含兌換碼/phoneView 唯讀）；兌換碼 6 碼數字 24h 有效
- 2026-03-21: 統一集點設定（餐飲設定只保留開關+連結到 loyalty_admin）；loyalty_members 支援 LINE+手機雙識別；LINE 登入後可綁定手機
- 2026-03-21: 028_loyalty_redemptions.sql + 029_loyalty_consolidated.sql（整合 phone/expiry_date/redemptions/trigger）；兌換碼系統（pending→used→expired）+ 店員核銷
- 2026-03-21: 預約集點：餐飲 updateBookingStatus completed→awardBookingLoyalty；服務業 updateBsStatus completed→awardServiceBookingLoyalty；system_settings key=booking_loyalty_points；報表匯出加集點會員+集點異動 CSV
- 2026-03-21: loyalty_admin.html 會員詳細 modal（showMemberDetail）：LINE 綁定狀態+手機可編輯+點數+日期+最近記錄
- 2026-03-21: loyalty_admin.html 設定頁加 QR Code（qrcode.min.js）+ 列印功能（printLoyaltyQR）
- 2026-03-21: salary.html 從 2 tab 改 3 tab（明細/試算/年終）；年終 tab 改為內嵌（import payroll.js）；platform_admin 直接通過密碼驗證
- 2026-03-21: loyalty.html 移除 LIFF SDK，LINE 登入改跳 liff.line.me URL → index.html handleGotoParam(loyalty) 存 userId 到 sessionStorage → 跳回 loyalty.html 讀取
- 2026-03-21: 030_loyalty_phone_nullable.sql — phone DROP NOT NULL（LINE 會員不一定有手機）；loadLineMember 加 null 防護
- 2026-03-21: order.html loginLineForLoyalty 改用 LIFF URL 跳轉（移除 liff.login redirectUri）；initApp 加 sessionStorage fallback 讀 LINE userId；index.html handleGotoParam 加 goto=order
- 2026-03-23: 031_fix_quick_check_in_exception.sql — INSERT 移入 BEGIN...EXCEPTION 子區塊；unique_violation 時重新查詢自動下班
- 2026-03-24: 032_fix_record_null_check.sql — 修正 RECORD IS NOT NULL 陷阱 + GPS 地點驗證（有設定打卡地點但不在範圍→拒絕打卡）；checkin.html「處理中」10 秒安全逾時
- 2026-03-24: 集點架構變更：消費者端（order.html）不再集點，改由店家端在訂單 completed 時用手機號碼集點；兩條路徑：store.js `awardOrderLoyalty`（admin.html）+ kds.html `kdsAwardLoyalty`（獨立廚房系統）
- 2026-03-25: kds.html 有獨立 `updateStatus` 函數（不走 store.js），需獨立處理集點；init 時取 company_id 存 kdsCompanyId
- 2026-03-25: 集點設定統一只讀 loyalty_settings 表（移除 system_settings loyalty_points_per_amount fallback）；033 SQL 清除舊 key
- 2026-03-25: order.html 點數查詢全面改用 loyalty_members（phone）+ loyalty_transactions（member_id），移除所有 loyalty_points 表引用
- 2026-03-25: checkin.html 打卡成功改為顯示結果畫面（時間+地點+返回/關閉按鈕），不再自動跳轉 index.html（LIFF 環境跳轉會卡 loading）
- 2026-03-25: order.html 確認訂單 modal 可刪除品項（removeConfirmItem）+清空購物車（clearCartFromConfirm）；品項全刪自動關閉 modal
- 2026-03-25: order.html 集點提示改用 loyalty_rewards 表動態讀取（loadLoyaltyRewards + buildRewardHintHtml + buildRewardsListHtml），移除所有 points_to_redeem/discount_amount 硬編碼；我的點數 tab 加可兌換商品列表
- 2026-03-25: order.html 我的點數 tab 加兌換功能（redeemReward）：6碼兌換碼→loyalty_redemptions(pending,24h)+used_points+loyalty_transactions(redeem,-N)→showRedeemCodeOverlay 大字顯示；用手機識別會員
- 2026-03-25: index.html 集點格子連結加 ?store=currentCompanyId；loyalty.html 加 sessionStorage('loyalty_company_id') fallback 防參數遺失
- 2026-04-03: v2.5 集點完善+考勤修正+DevOps（OpenSpec 歸檔 archive/2026-04-03_v2.5）
- 2026-04-03: loyalty_admin.html 核銷改善（Enter 鍵+核銷後自動 loadMembers）；手動送點改為搜尋會員下拉+消費金額自動計算點數（依 loyalty_settings.points_per_amount）+直接輸入點數雙模式
- 2026-04-03: store.js 餐飲訂位 confirmed 狀態按鈕從「報到入場→checked_in」改為「確認到店→completed」直接觸發 awardBookingLoyalty 集點
- 2026-04-03: 035_fix_early_leave_overnight.sql — 早退判定修正：一般班只在 shift_end-2h 到 shift_end 之間判定（凌晨不誤判）；跨日班用 is_overnight 正確處理
- 2026-04-03: checkin.html 新增 stopCamera() helper；安全計時器 10s→30s；closeLiff 非 LIFF 環境改為導回 index.html
- 2026-04-03: 034_add_benmi_office_location.sql — 本米土城店 GPS 24.976995,121.442323 半徑 300m
- 2026-04-03: 全部 19 個 HTML 加 <link rel="icon" href="data:,"> 消除 favicon 404
- 2026-04-03: .github/workflows/ci.yml — push main/dev 或 PR 自動跑 npm test
- 2026-04-04: 程式碼品質優化（OpenSpec 歸檔 archive/2026-04-04_code-quality）：common.js 98 var→let/const、5 處 innerHTML 加 escapeHTML、5 個空 catch 加 console.error、9 處 SELECT * 改指定欄位、11 個 console.log 清除、admin.html 4 img 加 alt
- 2026-04-06: 考勤月曆 bug 連修 5 輪：①RPC 欄位不完整→重建 041 SQL ②直接 SELECT 被 RLS 擋→改回 RPC ③日期比對 substring(0,10) ④UTC vs 本地時區→字串比較 ⑤getStatus _todayStr 提升+RPC error log
- 2026-04-06: 薪資模擬測試工具 tests/payroll-simulation.js：大正(月薪)+本米(時薪) 8 項自動驗證 16/16 通過
- 2026-04-06: v2.7 薪資系統強化 — 時薪制/月薪制完整支援：040 SQL employees 加 salary_type/hourly_rate；批次薪資設定 UI（可編輯表格）；報表增強（制度/工時/合計列）；SheetJS Excel 匯出（雙 Sheet）；salary.html 制度顯示優化
- 2026-04-05: 036_fix_overnight_checkout.sql — 跨日打卡修正：RPC 查 2 天內未下班記錄（今天→昨天）；跨日下班不判定早退；前端 _pendingCheckout 顯示下班按鈕+🌙提示；checkin.html 用 rpcData.type 判斷顯示
- 2026-04-05: index.html 打卡狀態返回刷新：加 visibilitychange + pageshow 事件自動重查 checkTodayAttendance + loadTodayStatus

- 2026-07-12: attendance_public.html 月度分頁新增「請假月曆」：leave_requests 以 employees!inner(company_id) 關聯隔離查整月（approved+pending），每位員工固定專屬色（14 色盤，姓名排序取色）名字直接標在日期格；半天假標「·上/·下」、待審虛線、假日/週末/今日底色；月度 Excel 匯出加「請假明細」sheet。注意：formatYMD() 回傳斜線格式（農曆用），日期 key 一律用 fmtDate()（dash）。另：月度三查詢改 Promise.all 並行、visibilitychange 背景暫停 30s 自動刷新。
- 2026-07-14: 缺卡稽核系統（migration 092 + attendance_public.html）：attendance_anomalies 追蹤表（RLS 無 anon policy）＋自動結案 trigger（attendance 補 check_out_time→resolution=makeup；leave_requests 核准涵蓋當日→leave）＋ scan_missing_checkouts()（近3天、排除跨日班+6h窗口/no_checkin/is_kiosk/已核准請假、僅 attendance_audit_enabled=true 公司=大正）＋ run_daily_attendance_audit()（pg_net 直推 LINE API：員工 DM 依 preferred_language zh/vi 每日一次＋管理群組彙總拖延≥3天標⚠️；REVOKE anon）＋ pg_cron 01:10 UTC。前端打卡總覽「⏰缺卡追蹤」卡片僅大正+管理員模式，get_attendance_anomalies 附 pending_action（補卡待審/請假待審/待員工處理），可手動結案。決策：不自動判斷補卡vs補請假（員工自選+主管審核）；用 pg_net 取代新 Edge Function（部署只需一支 migration）。素食提醒文案改情境化完整句（今天→確認改訂素食；未來→提前提醒）。
- 2026-07-12: B46 系統性修復 — leave_requests/overtime_requests/schedules 對 employees 有雙外鍵（approver_id/created_by），`employees!inner` 內嵌一律 PGRST201 靜默失效；16 處改指定 `employees!<table>_employee_id_fkey!inner`。鐵則：對這三張表做 PostgREST 內嵌必須指定 FK 名稱；新表若加 approver/reviewer 欄位也會觸發同問題。annual_bonus 無 FK（B47 待補 migration）。JS 快取版本升 20260712-leavefk。
- 2026-07-15: 外勤里程表起訖登錄（migration 093 + fieldwork.html + settings.js）：field_work_trips 每日行程表（出發/收工讀數+照片+GPS，partial unique index 同員工同日僅一筆 open；隔天自動 close 舊 open trip）；field_work_logs 加 trip_id/odometer_reading/odometer_photo_url/segment_km/gps_distance_km。segment_km=本站讀數−上一讀數點（trip 起點或前站），gps_distance_km=haversine(前站 leave→arrive→出發 GPS, 本站 arrive)。警示門檻（settings.js fwOdoWarnings，列表/明細/CSV 共用）：segment<gps×0.8 或 >gps×3+5 或缺里程表照片。有 open trip 時到達表單讀數必填且隱藏手填 mileage；無 trip 走舊流程。補貼金額計算（元/km 費率）未做，另案。注意：showFieldWorkForm() 會重設 fwCurrentLogId/fwPhotoUrls/fwOdoPhotoUrl，resume 類函數必須先呼叫它再回填狀態。
- 2026-07-16: 外勤行程地圖＋追蹤模式（migration 094 + fieldwork.html + settings.js/index.js/admin.html）：field_work_trackpoints（BIGINT identity PK，SELECT/INSERT only）。**鐵則：Supabase default privileges 自動給新表 anon 全權限，「只給部分權限」必須 GRANT 後再明確 REVOKE**（094 也補收回 trips 的 DELETE）。追蹤模式僅前景有效（LIFF 限制，LINE 無任何 API 可持續取用戶位置）：60s 間隔低精度取位、批次上傳（滿3點/3分鐘）、失敗 buffer 保留重試（上限30丟最舊）、visibilitychange 停續、多分頁重複點由地圖端「同分鐘取第一點」去重。地圖：Leaflet unpkg lazy load＋文字版 fallback；分段規則相鄰點 >5 分鐘=虛線；circleMarker 不用預設 icon（避免 CDN 圖檔路徑問題）。pg_cron purge-fw-trackpoints 每日 18:30 UTC 清 90 天。
- 2026-07-16(補強): field_work_trackpoints 改 RLS deny-all＋3 支 SECURITY DEFINER RPC（insert_fw_trackpoints/get_fw_trackpoints/count_fw_trackpoints，092 驗證模式：employees.line_user_id+role 檢查+platform_admins fallback）。insert 由 DB 依 trip 認定 employee_id/company_id（防偽造）、行程 closed 拒收、單次 ≤50 點。前端 fwEndTrip 必須先 flush 軌跡再 update closed（順序反了最後一批會被 RPC 拒）。實測證據：anon 直讀/直寫 42501、假身份 P0001、收工後寫入 P0001。
- 2026-07-16: 請假天數排除休假日（migration 095 + common.js）：submit_leave_request 天數從純日曆天改為只計工作日。**休假日認定統一沿用 083 規則**：排班優先（is_off_day）→無排班平日=工作日、週末看公司 default_weekend_work_start/end（本米有=週末工作、大正沒有=週末休）。新增 count_employee_workdays() helper（REVOKE anon）。全休假日擋下「所選日期都是休假日」。get_company_daily_attendance：無排班週末（無週末班公司）有請假涵蓋也回 off_day 不再 on_leave（前端 filter !=='off_day' 自然消失）；週末真打卡仍顯示 working/completed。get_company_monthly_attendance leave_days 只計工作日。既有錯誤資料不回溯（簡杏如假單另修）。
- 2026-07-30: 缺卡追蹤卡片移植到 attendance_overview.html（舊版打卡總覽，admin.html「打卡總覽」按鈕的目標頁）：與 attendance_public.html 同一套 get_attendance_anomalies/resolve_attendance_anomaly RPC，前端 gate 為 window.currentCompanyId===大正＋liffProfile.userId（頁面本身已限 admin），zh-only 無 i18n。注意：系統有兩個打卡總覽頁（attendance_overview.html=admin 後台入口、attendance_public.html=LIFF goto=attendance_public 多語言版），新增管理端功能兩頁都要評估。
- 2026-07-16: 午休不計工時（migration 096 + payroll.js）：公司層級 system_settings lunch_break_start/end（僅大正 12:00–13:00；本米餐飲尖峰不啟用）。**單一計算點=calc_work_hours() trigger（010 建的 trg_calc_work_hours）**——quick_check_in(073)/kiosk_check_in(082)/approve_makeup_request(086)/080 補卡下班的 total_work_hours 寫入全被此 BEFORE trigger 覆蓋，改 RPC 內計算式無意義，改 trigger 一處即全路徑生效。扣除規則：只扣與工作區間「重疊」部分（半天班不扣、12:30 下班扣 0.5h、跨日班檢查翌日視窗）。lunch_overlap_hours() helper 吃台北牆鐘 timestamp（REVOKE anon、GRANT service_role——trigger 在 service_role 直改 attendance 時也要能執行）。calc_payable_work_hours 夾限後再扣。大正歷史 touch update 回溯（092 anomaly trigger 有 OLD.check_out_time IS NULL 保護不誤觸）。技術債：calc_payable_work_hours 077 起 GRANT anon 無 company 過濾，011 部署時收回。
- 2026-08-03: 補打卡期限 2 天→7 天＋跨公司管理員導向修復。①補打卡回溯期間統一由 common.js `MAKEUP_PUNCH_WINDOW_DAYS = 7`（含當天，最早 today−6）控制，records.html initMpDate 讀 `window.MAKEUP_PUNCH_WINDOW_DAYS` 設 date input min/max，並改用 getTaiwanDate() 取代裝置本地 new Date()（原本前端 min 與送出驗證時區來源不同，跨午夜可能差一天）。**限制純前端**：submit_makeup_punch(085) 與 approve_makeup_request(086) 本來就沒有日期窗口驗證，改天數不需 migration；反過來說想硬性限制必須另做 RPC 驗證。②**子頁面公司選擇導向鐵則**：只有 index.html 有 showCompanySelector overlay，其他頁遇到多公司員工未選公司時會導回首頁。原本導回後就停在首頁，現改成 `index.html?next=<原頁>`，index.html 在 checkUserStatus 成功、handleGotoParam 之後檢查 next（白名單 `/^[A-Za-z0-9_-]+\.html([?#]...)?$/`，防開放轉址）並 location.replace 回原頁。③modules/auth.js 一般管理員路徑原本只讀不寫 sessionStorage.selectedCompanyId，且多公司時隨機取 activeAdminRows[0]；改為驗證後寫入，並在「跨公司管理員且本次未選過公司」時先導回 index.html?next=admin.html 明確選擇。**防迴圈條件**：判斷式必須是 `!savedAdminCompanyId`（完全沒選過）而不是「saved 不在 adminRows 裡」——後者在管理員於 A 公司、員工於 B 公司且選了 B 時會 admin↔index 無限跳。既有缺口：跨公司管理員 session 內無切換公司 UI（只有平台管理員有 renderAdminCompanySwitcher）。
- 2026-08-03: migration 097 補打卡日期窗口後端驗證（已套正式庫）：submit_makeup_punch 加上與前端一致的窗口 `(now() AT TIME ZONE 'Asia/Taipei')::date` 往回 7 天（含當天），超出回 punch_date_out_of_window、未來回 punch_date_in_future。**鐵則：DB 端算「今天」一律用 `(now() AT TIME ZONE 'Asia/Taipei')::date`，不可用 CURRENT_DATE**（CURRENT_DATE 是 UTC，台灣時間 08:00 前整整差一天）。天數常數 v_window_days 與前端 common.js MAKEUP_PUNCH_WINDOW_DAYS 必須同步。日期檢查刻意放在員工查詢之前，驗證時不會產生寫入。只擋送出不擋審核（approve_makeup_request 未動，舊的 pending 仍可核准）。改既有 RPC 用 CREATE OR REPLACE 不用 DROP+CREATE，避免正式站在套用瞬間打不到卡。**驗證手法（無副作用）**：①用不存在的 line_user_id 打 RPC，窗口內會走到 employee_not_found、窗口外會被日期擋，可分辨兩種結果且零寫入；②真實員工的 happy path 用 `BEGIN; ... ROLLBACK;` 包起來丟 `supabase db query --linked -f`（CLI 只回最後一個 SELECT，要看每個案例就先寫進 TEMP TABLE 再一次 SELECT），事後再查一次確認殘留 0。技術債：submit_makeup_punch / get_my_makeup_requests 用 line_user_id LIMIT 1 認定員工、無 company_id 條件，跨公司員工會隨機落在其中一家（目前只有兩位管理員跨公司，影響低，另案）。
- 2026-08-03: 切換公司入口（index.html + modules/auth.js + i18n.js）：原本只有平台管理員有公司下拉，跨公司的一般員工／管理員選定後整個 session 換不了。index.html 把首次登入用的 showCompanySelector 重構成共用 `pickCompanyFromOverlay(options, cancelable)`（options = {id,name,role}；cancelable 才掛取消鈕，close 時一併移除避免下次殘留），首頁 `mountCompanySwitchEntry()` 只在身份 ≥2 家時掛「切換公司」鈕；common.js checkUserStatus 員工路徑新增 `window.myCompanyOptions` 供其取用（平台管理員用既有 managedCompanies）。**切換一律採「寫 sessionStorage.selectedCompanyId + location.reload()」而非即時抽換資料**——即時切換要重跑 currentEmployee/功能開關/該頁所有查詢，任何一處漏掉就會殘留前一家公司的畫面；reload 讓所有頁面走同一條既有的啟動路徑。auth.js renderAdminCompanySwitcher 擴充成雙分支：平台管理員維持 switchCompanyAdmin 即時切換（原路徑不動），一般跨公司管理員用 window.myAdminCompanies（checkAdminPermission 以 companies.select('id,name').in('id', 自己的 company_id 清單) 帶名稱）+ reload。**鐵則：改 common.js / i18n.js / modules/*.js 一定要同步升 HTML 裡的 `?v=` 快取版本**（本次 20260803-companyswitch；前一個 commit 1f5cdf2 就漏升，LIFF webview 會拿到舊 JS 讓修正看起來無效）。驗證手法：專案沒有前端測試框架，但 `npm install jsdom --no-save` 後可用 jsdom 把「真實 index.html 的 inline script」與「真實 modules/auth.js（無 import、只依賴全域，可直接 import 測）」載進來跑真互動測試（點擊、sessionStorage、reload 計數用 VirtualConsole 攔 jsdomError 的 navigation 訊息，因為 jsdom 的 location.reload 不可覆寫），比純 code review 可靠得多。
- 2026-08-03: migration 098 補打卡 RPC 加公司範圍（已套正式庫）：submit_makeup_punch / get_my_makeup_requests 新增 `p_company_id UUID DEFAULT NULL`，有帶就 `AND (p_company_id IS NULL OR company_id = p_company_id)` 限定、沒帶維持舊行為；前端 common.js（submitMakeupPunch/loadMakeupHistory）與 checkin.html GPS 待審都改傳 window.currentCompanyId。**鐵則：PostgREST RPC 改參數數量必須 DROP 舊簽章再建，不能只 CREATE OR REPLACE**——新舊 overload 並存時 PostgREST 會報 Could not choose the best candidate function，整支 RPC 掛掉；套完要查 pg_proc 確認只剩一個簽章。**用 DEFAULT NULL 讓新參數向後相容**，DB 可以先上、前端後上，中間不會斷（實測舊 6 參數呼叫仍正確解析）。安全性：company_id 由前端傳但查詢是「line_user_id = 自己 AND company_id = 傳入值」，只能縮小到本來就有身份的公司，傳別家只會 employee_not_found。**JS 快取版本鐵則的補充：modules/index.js 內部 import 是每支子模組各自帶 `?v=`（`from './auth.js?v=...'`），只升 admin.html 裡 modules/index.js 的版本沒有用，改哪支子模組就要升那支 import 的版本**（本次踩過：675428c 改了 auth.js 但子模組 import 版本沒動，f841207 才補）。
- 2026-08-03: 【最嚴重缺口修復】三支公司層級 RPC 無呼叫者驗證（migration 099+100，已套正式庫）：get_company_daily_attendance/get_company_monthly_attendance(095)、get_weekly_schedules(063) 都是 SECURITY DEFINER＋GRANT anon 但只收 p_company_id，任何人用公開 anon key＋company_id 就能 dump 別家公司出勤班表。**鐵則：SECURITY DEFINER＋GRANT anon 的 RPC，只要參數裡有 company_id/store_id 這種「指定要看誰的資料」的欄位，就必須收 p_line_user_id 並在函式內驗證呼叫者屬於該租戶——它繞過所有表層 RLS，表層鎖得再緊都沒用。** 修法：新增 has_company_access(line_user_id, company_id, require_manager) helper（EXISTS employees 同公司在職 ∪ platform_admin_companies；**helper 本身要 REVOKE anon，否則變成「某人是否屬於某公司」的探測 API**），三支 RPC 前置呼叫。權限層級要對齊前端既有 gate：出勤總覽=admin/manager/is_kiosk，週班表=同公司任何在職員工。**三步部署順序不可顛倒：先 migration 加參數但可選（NULL 放行）→ 前端上線傳參數 → 再 migration 改必填。** 先改必填會擋掉所有舊前端；前端先傳則 PostgREST 找不到函式（參數不符）整頁壞掉。第三步前要等過 GitHub Pages HTML 的 Cache-Control: max-age=600。**改既有 RPC 的技巧**：用 pg_get_functiondef 把正式庫現行定義撈下來、腳本插入 guard 再重建，比手抄 140 行本體可靠；注意 (a) pg_get_functiondef 輸出**不含結尾分號**，接 GRANT 會 syntax error；(b) 不同年代的 migration 寫入的本體換行可能是 CRLF（063）或 LF（095），比對 `\nBEGIN\n` 前要先正規化。
- 2026-08-03（續）: 同型漏洞全庫排查與 migration 101/102/103。掃描條件（可重複使用）：`select proname, pg_get_function_identity_arguments(oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where nspname='public' and prosecdef and has_function_privilege('anon',p.oid,'EXECUTE') and args ~ '(company_id|store_id|employee_id)' and args !~ 'line_user_id'`。找到：四支審核清單 RPC（101/102 加驗證）＋ calculate_monthly_payroll（anon 可算任一員工實領薪資，前端根本沒在用 → 103 REVOKE）＋ generate_binding_code（任何人可為任一員工編號取得綁定碼且函式直接回傳 code＝帳號冒用破口，前端沒用、verification_codes 0 筆 → 103 REVOKE）。**upsert_schedule/delete_schedule 未修**：它們有檢查 p_scheduler_id 的排班權限與同公司，但 scheduler_id 由前端傳，employees 表 anon 可全讀 → 冒用管理員 id 即可增刪排班（寫入）。**⚠️ 必須理解的限制：p_line_user_id 驗證只是提高門檻，沒有封死——employees 表目前 anon 可全讀且 line_user_id 也讀得到（實測可撈出 role=admin 的 LINE ID），攻擊者先撈身分再帶進 RPC 仍可通過。它擋掉的是「只知道 company_id 就能 dump」與「A 公司使用者存取 B 公司」。真正封死必須連 employees 一起鎖，卡在身分自舉（common.js:311/346、auth.js:121/160/192/360 直讀 employees 判斷你是誰）需要 bootstrap RPC。** 另：欄位級 REVOKE 救不了——前端 `.eq('line_user_id', ...)` 的 WHERE 條件同樣需要該欄位的 SELECT 權限。
- 2026-08-04: 管理員代補打卡不限日期（migration 104 + attendance_overview.html）。業主政策：員工限 7 天內自助補打卡、管理員不限時間。盤點後發現**後半原本做不到**——管理端只有 approve_makeup_request(086，不看日期但前提是員工有送出)、缺卡追蹤手動結案(092，不寫 attendance)、直接改 DB 三條路，全庫無任何 admin 補登 RPC。新增 `admin_makeup_punch(p_company_id, p_line_user_id, p_employee_id, p_punch_date, p_punch_type, p_punch_time, p_note)` SECURITY DEFINER：兩層租戶隔離（①操作者驗證綁 p_company_id＋role admin/manager，092 模式，帶別家 company_id 會查不到人而被擋；②目標員工再驗一次 company_id）；**無回溯下限但擋未來日期**；寫 attendance 比照 086；額外 INSERT 一筆 status='approved' 的 makeup_punch_requests 當軌跡（reason=管理員補登、approver_id=操作者），並把同員工同日同類型仍 pending 的申請改 rejected（否則之後被核准會再覆寫一次）。**鐵則：不要在 RPC 內自算 total_work_hours**——010 建的 trg_calc_work_hours（096 改為含午休扣除）是工時單一事實來源，BEFORE INSERT/UPDATE OF check_in_time,check_out_time 會覆蓋你算的值。**Edge case：092 的 trg_resolve_anomaly_on_checkout 是 AFTER UPDATE，補下班卡時它會「先」把缺卡結成 resolution=makeup 但 resolved_by 留空（trigger 不知道操作者）**，所以 104 的結案條件必須寫成 `status='pending' OR (status='resolved' AND resolution='makeup' AND resolved_by IS NULL)` 才記得到誰處理的，靠 UNIQUE(employee_id,date,anomaly_type) 保證只命中一筆。前端只做在 attendance_overview.html（業主指定；attendance_public.html 未動）：頁頭「代補打卡」通用表單＋缺卡追蹤每筆「補登下班」快捷鍵，日期欄只設 max 不設 min（與員工端 records.html 的 min=today−6 刻意不同）。部署順序：104 必須先套正式庫再合併 main，否則按鈕打到不存在的函式。
- 2026-08-04: 打卡失敗記錄（migration 105 + checkin.html + attendance_overview.html）。調查「有打卡但系統說沒打卡」根因：**GPS 失敗的打卡不寫 attendance，只送待審申請**，員工看到「✅已送出待審核」以為成功，主管核准平均拖 53–75 小時（最長 504 小時），這期間所有統計都算他沒打卡。近 120 天大正 113 筆 GPS 轉待審 vs 21 筆真忘打卡（84%）。延遲根因：checkin.html 送待審時沒呼叫 sendAdminNotify，主管不會收到通知。**鐵則發現：上班／下班的 GPS 規格不一致——quick_check_in 的下班分支處理完就 RETURN，地點範圍比對寫在其後，所以下班完全不驗打卡範圍（資料佐證：43 筆超範圍全是上班卡、下班 0 筆）；且 check_out_location = COALESCE(v_matched_location, check_in_location) 中 v_matched_location 在該時點必為 NULL，等於下班地點永遠複製上班地點、不可信（真實座標在 checkout_latitude/longitude）**。下班打不了卡的主因是時間牆：checkout_time_limit_hours 未設定→程式預設 4 小時，23 人 fixed_shift_end 全是 17:00→截止 21:00，而 E824/E814/E812 常態加班到 20:40 只剩十幾分鐘緩衝；已寫入 checkout_time_limit_hours=8（截止 01:00），並移除「打卡測試」打卡地點。105 新增 checkin_failures（deny-all RLS＋兩支 RPC：log_checkin_failure 由 DB 依 line_user_id 認定 employee/company 防偽造、查無員工不寫入；get_checkin_failures admin/manager 限定 092 模式）。outcome 刻意分 blocked（完全打不進去）與 pending_review（有送出但轉待審）。**鐵則：失敗記錄呼叫一律 fire-and-forget 不 await＋內部包 try/catch，絕不可影響打卡主流程；待審錯誤加 _logged 旗標避免外層 catch 重複記錄。**
- 2026-08-10: B48 iPhone／LINE WebView 相機截圖逾時與重試修復。**相機預覽可見不等於已成功產生照片**：`canvas.toBlob()` 在 WebView 可能 callback 空值、丟錯或完全不回應；一律透過 `canvasToJpegBlob()`，3 秒後改以 `toDataURL()` 轉 Blob。打卡前用 `hasUsableCameraFrame()` 同時檢查 srcObject、readyState、videoWidth/videoHeight 與 live/enabled video track；逾時關閉串流後再次打卡會由 `ensureCameraReadyForCapture()` 自動重開並等待第一個有效 frame。每次操作有 attempt id；總逾時先取消 attempt，所有長 await 後呼叫 `ensureCaptureAttemptActive()`，避免舊操作在使用者重試後繼續改 UI 或送 RPC。失敗記錄 stage 固定區分 camera/photo/upload/gps/rpc，之後可從 checkin_failures 直接判斷卡點。`tests/checkin-photo-retry.test.js` 抽取真實 helper 執行並納入 `npm test`，不得再把 raw `new Promise(canvas.toBlob)` 寫回兩種拍照流程。
- 2026-08-10: B49 打卡頁裝置自我檢查。`runCheckinHealthCheck()` 只做 LIFF／員工脈絡、正式站 no-store GET、有效相機 frame＋記憶體 JPEG 與專用短時 GPS 探測；禁止呼叫 `quick_check_in`、Storage upload、失敗記錄或任何 DB 寫入。診斷摘要只保留粗略平台、版本、狀態碼與耗時，不得包含姓名、ID、User-Agent 原文、照片或座標；`input[capture]` fallback 的測試照處理後必須 revoke URL 並清空 input。Android／LINE 實測後，定位自我檢查不得再呼叫正式 `resolveGpsLocation()`：改用 `getHealthGpsLocation()` 最多 0.5 秒查權限＋7 秒取一筆全新座標，禁止讀寫 `cachedLocation`／`localStorage`，避免定位關閉時累積約 30 秒；正式打卡仍維持完整定位與精度規則。錯誤結果必須用深紅總結、紅色問題卡與黃色處理步驟，並依 Android／iPhone 顯示設定路徑。
- 2026-08-11: B50 今日上班補卡待審時的首頁下班入口。migration 107 已是業務規則來源：今日有 pending／approved 上班申請即可先打下班；前端 `updateCheckInButtons()` 必須讀 `todayPendingMakeups` 與 `getTodayPendingPunchState()`，不可只看正式 attendance。無 attendance 時優先序固定：昨日跨日班 → 今日下班待審 → 今日上班待審 → 昨日一般班漏下班 → 未上班。上班待審時停用上班、開放下班；下班也待審時兩者停用。昨日一般班漏卡提醒可與今日上班待審並存，不得關閉今日下班。`get_my_makeup_requests` 必須傳 `p_company_id` 限目前公司。修改 `common.js` 後所有 HTML 引用一律同步升 `?v=20260811-pendingcheckout`。
- 2026-08-14: 時數假與缺時稽核。時數假新資料必須保存 `leave_start_time/leave_end_time`，限定同一天，由 DB 以時間差自動算 `leave_hours/days`；舊時數假仍可用 `leave_hours` fallback 顯示。核准上午半天的遲到基準固定 13:00；時數假只有從班別開始時間連續覆蓋時才延後遲到基準，待審假不影響考勤。整日假報表必須使用 `leave_requests.days`（095 已排除休假日），不可再用日曆日期差。隔日缺時以 `attendance_anomalies.anomaly_type='missing_work_hours'` 保存，`details` 記錄缺時／晚到／早退分鐘，並以 `group_notified_date` 保存主管彙總每日冪等標記；沿用 `late_threshold_minutes`、`early_leave_threshold_minutes`，排除 off day/no_checkin/is_kiosk/overnight、待審補卡及 pending missing_checkout。排程只建異常與 LINE 通知，不得自動寫 attendance 或 leave_requests。113/114 採 migration-only 交付，本次不得套正式庫。
- 2026-08-15: 113/114 已在獨立 Free Plan Supabase 測試專案 `vtlvjbwqrvhfgivbmmaa` 實際套用並用全虛構資料驗證，正式 Project Ref `nssuisyvlrqnqfxupklb` 全程未存取。實測補出主管群組重跑會重複通知的缺口，因此 114 以 anomaly `details.group_notified_date` 保存每日群組通知標記，scan upsert 必須保留該欄位。假 LINE Token 驗證員工／群組各排入一筆並回 401，第二次同日執行為 0/0；測後移除 LINE 設定並 unschedule 測試 cron。
- 2026-08-15: 缺時 LINE 正式上線採獨立安全閘門。`attendance_audit_enabled` 只控制 anomaly 掃描，不得兼作發訊開關；新設定 `missing_work_hours_line_notifications_enabled` 必須明確為 true 才能讀 LINE Token 與呼叫 pg_net，缺少設定一律 false。主管上線流程固定為「公司限定人工掃描（不通知、不改 attendance／leave_requests）→核對 anomaly 名單→二次確認開啟→下一次 09:15 才通知」。設定讀寫與人工掃描一律走 migration 115 的 SECURITY DEFINER RPC，透過專屬 `has_missing_work_hours_notification_access` 驗同公司 admin／manager 或受派平台管理員，且明確排除 `is_kiosk=true`；精簡測試 schema 沒有平台管理員表時用 `to_regclass` 安全退讓。前端不得直接寫 system_settings。隔離測試庫實況的 `system_settings` 僅有 id/company_id/key/value，唯一鍵為 `(company_id,key)`；migration 不可假設 description／updated_at 存在。正式維護必須在非 09:15 時段連續套用 113/114/115，避免 114 與安全 gate 之間留空窗。
- 2026-08-15: migrations 113/114/115 已於正式專案 `nssuisyvlrqnqfxupklb` 在 11:26 以單一 `BEGIN/COMMIT` 交易依序套用；RPC 舊定義已備份於本機 `.codex/production_rpc_backup_before_113_115_20260815_1124.sql`。部署後 3 欄位、2 NOT VALID 約束、14 RPC 安全屬性/權限、cron job 8 唯讀驗證通過；`missing_work_hours_line_notifications_enabled` 仍 0 筆且 pg_net queue 0。cron 每日 09:15 會掃描 anomaly，但 gate 關閉時不得讀 Token 或通知。
- 2026-08-15: B53 補打卡導引。員工月曆判斷不得以「存在 attendance」直接視為正常：過去日期有 check_in 無 check_out=`missing_out`，反向=`missing_in`；今日只有上班卡仍是進行中，不列待補。補卡頁的待補清單只是既有月曆資料的 UI 導引，RPC 仍是規則事實來源；pending/approved 同日同類型不得顯示可重送按鈕。下班補卡尚未手動輸入時讀 `default_work_end`，無有效值才 fallback 17:00，並明示下午 5:00。若已載入的上班時間晚於等於所填下班時間，前端先擋並引導主管用管理端代補覆寫；migration 106 的 DB 驗證不得移除或放寬。既有 `get_monthly_attendance` 無公司參數，補卡導引只能在「非平台管理員＋恰一個啟用公司身分＋目前員工/公司一致」時呼叫；多公司帳號必須停止載入並清空既有月資料，直到另案獲授權建立公司隔離 RPC。
- 2026-08-15: B53 補卡錯誤提示。共用 `style.css` toast 預設單行省略，`records.html` 必須用局部 `.toast` 規則改為 `white-space: normal`、手機寬度內換行、左右 16px 與 safe-area 底距；不要為單頁需求改壞其他頁面版面。`common.js showToast()` 超過 32 字顯示 6 秒，短訊息維持 3 秒，動畫淡出時間與 DOM 移除時間必須一致。
- 2026-08-15: B54 補打卡實機回歸。Android 原生 `type=time` 會依裝置地區格式把 17:00 畫成 5:00，補卡時間改用 `inputmode=numeric` 的文字欄位固定顯示 `HH:mm`，`1700` 可正規化為 `17:00`，RPC 前必須驗證 00:00–23:59。平台管理員不能因舊 `get_monthly_attendance` 無公司參數就永遠看不到待補日期；改用既有 `get_company_daily_attendance`，帶 `p_company_id + p_line_user_id` 並只取 `currentEmployee.id`，沿用 migration 100 的公司／主管驗證，禁止回退為無租戶範圍查詢。
- 2026-08-15: B55 免打卡待補清單規則。`records.html` 只在 `currentEmployee.no_checkin === true` 時排除 `absent`（整日無紀錄）的上下班待補；`missing_in`／`missing_out` 一律保留，讓已有單邊打卡的免打卡人員仍能補齊不完整紀錄。不得用 `admin`／`manager` 角色推定免打卡，避免需要打卡的管理員被錯誤排除。
- 2026-08-15: B55 實機補強。`get_company_daily_attendance` 不得以 `no_checkin=true` 無條件排除整名員工，否則平台管理員補卡導引會連既有單邊 attendance 一起看不到。migration 116 的篩選固定為：一般員工照常回傳；免打卡人員只有在上下班時間都為空時排除，只要任一側已存在就回傳。RPC 的 `has_company_access(p_line_user_id,p_company_id,true)`、`e.company_id=p_company_id`、簽章與回傳欄位不得改弱。
- 2026-08-15: B56 補打卡時間時鐘入口。B54 為固定顯示 `17:00` 將可見欄位改為文字輸入，Android 不再把下午 5 點顯示成易誤解的 `5:00`，但原生時鐘也隨之消失。`records.html` 保留可編輯的 `HH:mm` 文字欄位，旁邊新增明確時鐘按鈕與隱藏的原生 `type=time` 選取器；優先呼叫 `showPicker()`，LINE WebView 不支援時回退 focus/click。選取後必須正規化回可見欄位、標示為手動輸入並立即呼叫 `onMpFormChange()`，因此原有「下班不得早於上班」防呆與送出停用規則不會被繞過。未新增 RPC、資料庫、LINE 或排程副作用。
- 2026-08-31: 同時請假人數改為警告門檻。相容性設定鍵仍為 `max_concurrent_leave`，但不得再當成前端硬上限；`checkLeaveAvailability()` 在「既有重疊人數 + 申請者 > 門檻」時回傳 `thresholdExceeded=true` 與人力警告，同時固定 `ok=true`，`records.html` 必須保持送出按鈕可用。申請仍只走既有 `submit_leave_request` RPC 並進入待審，由主管決定；日期反向、半天／時數假跨日、時數不足等資料有效性規則仍可硬擋。管理端沿用 1–10 人設定與公司隔離查詢，所有畫面只可描述為「警告門檻／主管審核」，不可宣稱自動駁回。
- 2026-09-01: LINE 推播 helper 統一回傳 `{ok,status,code,message}`，同時檢查 Edge Function HTTP status 與舊版包裝內的 LINE status，避免 HTTP 200／內層 401 被誤顯示成功。`sendAdminNotify`／`sendUserNotify` 必須傳遞結果，員工 LINE 綁定查詢同時限定 employee_id 與 company_id；請假送出／審核資料成功後，通知失敗只顯示獨立警告，不回滾業務資料。管理端測試推播只有 `ok=true` 才顯示成功。本機 `line-push` 原始碼同步改為沿用 LINE HTTP status，但尚未部署 Edge Function；前端保留對正式站舊回傳格式的相容判斷。
- 2026-09-04: migration 117 請假重疊防呆＋移除正式庫殘留 `calculate_leave_days_trigger`（repo 從未納管、把 RPC 算好的工作日數覆寫成日曆天，是「六日被算進請假天數／半天假存 1.0」的真正根因，095 部署時沒驗 INSERT 後的 days 所以漏掉）。新增 `find_overlapping_leave()`（REVOKE anon）；`submit_leave_request` 送出前、`approve_leave_request` 核准時都查同員工 pending/approved 日期交集，**同一天一律擋**（業主決策，含上午＋下午）；approve 只處理 pending 並在 UPDATE 再限 status='pending'。前端 `submitLeave` 先跑 `findMyOverlappingLeave` 自查（employee_id＋company_id）。教訓：**部署 RPC 後要驗「寫入後的資料」而不只是驗函式回傳值**；正式庫 trigger 清單要納入 rls_audit 一併盤點。
- 2026-09-04: migration 118 公司假日納入計算：`holidays` 表改為 `company_id/holiday_date/holiday_name/type`（原空表欄位 date/name，114 與 attendance_public 一直查錯欄位→缺時稽核從未成功）；`is_company_holiday()` 只在「無排班日」排除假日（排班優先）；`count_employee_workdays`／`get_company_monthly_attendance`／payroll.js `computeEmployeeExpectedDays(…, holidaySet)` 三處同規則。缺時通知門檻 `missing_work_hours_min_minutes`（預設 60）進 scan 與 preview 兩處。月統計缺工分鐘走 `get_company_monthly_missing_minutes`（逐日呼叫 `calculate_missing_work_hours`，單一來源）。前端讀假日一律走 `get_company_holidays` RPC，不開 anon 政策。2026 假日只匯入大正（本米假日營業）。
- 2026-09-04: migration 119 假日維護走 RPC（upsert/delete_company_holiday，has_company_access manager）＋ admin.html 地點管理頁假日卡片；2027 假日已種子。approve_leave_request 改新簽章含 p_company_id/p_line_user_id，approver_id 由 RPC 解析，舊簽章只回 deprecated_signature（沿用 113 對舊簽章的做法）。缺時 LINE 提醒 9/4 起開啟（大正，門檻 60 分）。
- 2026-09-09: migration 120 月統計 leave_days／absent_days 改 double precision（PostgREST 回 JSON 數字，前端加總不必改），半天 0.5、時數假 hours/8、同日多張上限 1；新增喪假 bereavement（薪資只對 personal 扣款，喪假不扣）。後台補登假單的正確路徑＝以員工 line_user_id 呼叫 submit_leave_request 再以管理員 approve（classifier 會擋多列直接 INSERT leave_requests，且 RPC 路徑有重疊防呆與 days 計算）。加班若主管未按確認就是 0，補救走 confirm_daily_overtime。
- 2026-09-09: migration 121 補登不算遲到／早退——以 check_in_location／check_out_location 是否為補登標記（makeup punch／admin makeup／補打卡）做**側別**判斷，不用 is_manual（整列旗標分不出哪一側）。四處同步：calculate_missing_work_hours 歸 0、月統計次數排除、兩支補登 RPC 覆寫時清旗標、既有旗標資料修正。大正 late_threshold_minutes 改 0。部署大檔用 `supabase db query --linked -f`。
- 2026-09-09: migration 122 早退＝下班卡早於班表結束（扣容忍），不再限 2 小時窗口（035 的窗口是為凌晨誤判，跨日班另有分支保留）。月統計遲到次／早退次前端改讀 get_company_monthly_missing_minutes 的 late_count／early_count（請假、補登、容忍一致處理），打卡旗標只當 RPC 失敗的退路。業主規則：中午走人有請假＝半天假、沒請假＝早退。
- 2026-09-12: migration 123 quick_check_in 遲到／早退比較前先 date_trunc('minute')（容忍 0 分時 08:00:47 不得算遲到）。規則：08:01:00 起遲到、16:59:xx 早退。calculate_missing_work_hours 原本就 FLOOR 分鐘，兩邊現在一致。
- 2026-09-12: RLS 階段 1 employees（migration 124）：寫入一律走 admin_create/update/delete_pending_employee（has_company_access manager＋欄位白名單＋role 需 is_company_admin_caller）、register_employee（公開但伺服器強制 pending/user）、set_my_preferred_language（本人）。common.js 提供 rpcUpdateEmployee/rpcCreateEmployee/rpcDeletePendingEmployee 回 {data,error} 讓既有 throw 寫法沿用。anon 的 employees 寫入 grant 與全開政策撤掉，讀取不動。之後新增 employees 寫入功能一律用這組 RPC；rls-locked-tables.test.js 的 WRITE_LOCKED 會抓多行鏈式直接寫入。
- 2026-09-27: migration 125 LINE 推播減量（免費方案 200 則/月）。所有推播記 line_push_log（DB 端 pg_net 非同步，request id 由 reconcile_line_push_log 每 10 分鐘回填；前端經 line-push Edge Function 用 service role 呼叫 line_push_reserve/complete）。只有 LINE 2xx 才 notify_count+1。月份以 Asia/Tokyo 切（LINE 額度重置點）。每日 09:10 run_daily_attendance_audit＝兩種掃描＋line_daily_notify（工作日、員工第 1/3 工作天、一則主管彙總）；09:15 排程已移除。前端 sendAdminNotify(msg, {category, priority})：沒給 category＝舊行為推群組；leave/makeup/gps_review/overtime/shift_swap/request 預設 digest。新增推播一律帶 category，關鍵訊息才標 priority high。#待辦 走 line-webhook reply（免費），必須驗 X-Line-Signature。
- 2026-10-13: RLS 階段 1 `leave_requests` 寫入鎖（migration 148，待業主套用）：正式庫唯讀盤點確認唯一寫入者 `submit_leave_request`／`approve_leave_request` 皆為 owner=postgres 的 SECURITY DEFINER，前端／Edge／cron 無直接寫入。148 只撤三條公開寫入政策與 anon/authenticated 表寫入權，保留 SELECT 與讀取政策；149 讀取 RPC 另案。rollback 必須按正式快照顯式還原 DELETE/INSERT/REFERENCES/SELECT/TRIGGER/TRUNCATE/UPDATE 七項，不可 `GRANT ALL` 以免新版 PostgreSQL 多授 MAINTAIN。
- 2026-10-13: RLS 階段 2 `leave_requests` 讀取 RPC 第一批（migration 149-A，未套正式庫）：管理端 `get_company_leave_requests` 必須以 `is_company_manager_caller` 驗權且查詢固定 `e.company_id=p_company_id`；本人 `get_my_leave_requests` 只由 `p_line_user_id+p_company_id` 唯一解析在職員工，不接受 employee_id 作授權依據；一般員工的同時請假警告改由 `get_company_leave_overlap` 查同公司、排除本人、approved／pending 且重疊的最小五欄，區間最多 62 天／200 筆；公開 `get_public_today_leave_employees(uuid)` 不接受日期，只用 `(now() AT TIME ZONE 'Asia/Taipei')::date` 回當日 approved／pending 的 DISTINCT `employee_id/employee_name`。四支皆 SECURITY DEFINER＋固定 search_path，前三支日後須加入 migration 141 wrapper 產生器；149-A 不撤既有 SELECT／讀取政策，前端切換留待 149-B/C。
- 2026-10-13: RLS 階段 2 管理端前端第二批（149-B，未部署）：8 個管理端 `leave_requests` 讀取點統一改呼叫 `get_company_leave_requests`，管理員識別沿用各模組既有 `currentAdminEmployee.line_user_id`（頁面既有 fallback 才使用 LIFF profile），並保留 149-A 的 `employees` JSON 巢狀物件、`days`、`leave_period`、`leave_hours` 契約。薪資與報表 RPC 失敗一律中止並顯示既有錯誤訊息，避免失敗被當成零請假；排班失敗會清空請假覆蓋，避免沿用舊週期資料。149-C 的 `common.js`、`records.html`、`attendance_public.html` 未納入本階段。
- 2026-10-13: RLS 階段 2 員工端與公開頁第三批（149-C，未部署）：`common.js`／`records.html` 的本人請假讀取改走 `get_my_leave_requests`，同時請假提示改走只回最小欄位且由伺服器排除本人的 `get_company_leave_overlap`；可送假提示在查詢失敗時採「警告但不阻擋」，最後仍由 `submit_leave_request` 的伺服器端規則裁決。`attendance_public.html` 僅在查看台灣今日時呼叫 `get_public_today_leave_employees`，畫面只顯示「請假」；非今日不查請假 RPC。日出勤 RPC 若在非今日回傳 `on_leave`，有打卡仍顯示 `working`／`completed`，無打卡則轉為中性 `not_shown`（畫面及 Excel 為「—」），且從應出勤、未打卡／缺勤及請假統計排除；禁止把隱藏的請假改判成缺勤。前端不得再直接 `from('leave_requests')`，所有 HTML 的 `common.js` cache-buster 統一為 `20261013-leaverpc149c`。
- 2026-10-14: 公務機請假／補卡（migration 151＋B 包；已上線，PR #17／#18）。身分鏈固定為 `kiosk.html callVerifiedAction` → `line-push` 驗 LIFF token → service-role 呼叫 `kiosk_submit_leave_verified`／`kiosk_submit_makeup_verified`；公司只由 `kiosk_resolve_verified` 決定，目標員工再以 employee_id＋company_id＋在職鎖定，支援未綁 LINE 員工。151 把員工自助送單規則抽成不可由 Data API/service_role 直接執行的 internal，兩條 kiosk 路徑只加 `[公務機送出]` 稽核前綴並固定 pending。Edge action=`kiosk_leave`／`kiosk_makeup` 採欄位白名單，拒絕 status／approver／company_id，缺 151 回 db_not_migrated；不新增即時推播，pending 由既有 09:10 LINE 待辦彙總涵蓋。前端申請不拍照，30 秒閒置回首頁，成功結果 3 秒後清除員工與表單。部署順序不可顛倒：151 → line-push → kiosk 前端；回滾反向。`i18n.js` kiosk 快取版本為 `20261014-kioskrequests`。
- 2026-11-19: 管理員代員工請假（migration 153；已上線，PR #20）。身分鏈固定為 `admin.html` → `callVerifiedAction('admin_proxy_leave')` → `line-push` 驗 LIFF token → service-role 呼叫 `admin_submit_leave_for_employee_verified`；DB 以 `is_company_manager_caller` 驗 admin／manager／platform_admin，目標員工鎖同公司、在職、非公務機，再委派 151 的 `submit_leave_request_internal`，所以狀態一律 pending 並沿用重疊／工作日／半天／時數規則。稽核姓名只由 DB 查詢，reason 前綴固定 `[管理員代送：姓名] `；前端不得傳 status／approver，員工下拉查詢必帶 currentCompanyId。上線順序：153 → line-push → 前端；回滾反向。
- 2026-11-19: 管理員補訂當天便當（migration 154；已上線，PR #21）。身分鏈固定為 `admin.html` → `callVerifiedAction('admin_lunch_today')` → `line-push` 驗 LIFF token → service-role 呼叫 `admin_order_lunch_today_verified`；DB 以 `is_company_manager_caller` 驗權並鎖同公司、在職、非公務機目標，日期只取台灣今日，regular／vegetarian／none 以同員工同日 upsert 成 ordered 葷／ordered 素／cancelled，notes 的管理員姓名只由 DB 決定；RPC 只限伺服器端執行，部署順序為 154 → line-push → 前端。
- 2026-11-19: 公務機截止前重選當天便當（migration 155；已上線，PR #21）。`kiosk_lunch_today_verified`／status 只由 service-role 經 line-push 呼叫，公司由 `kiosk_resolve_verified` 決定，DB 台灣今日與 `lunch_deadline`（`10:00`／`9`／數字，無效預設 10:00）共同裁決；截止後 `deadline_passed` 零寫入。kiosk 的按鈕與打卡後彈窗都走 verified action，不再直接 upsert `lunch_orders`；154 管理員截止後補訂行為不變。部署順序為 154、155 → line-push → 前端。
- 2026-11-27: migration 156 新增 `employees.default_lunch`（NULL／regular／vegetarian／none）與僅 service-role 可執行的 `kiosk_lunch_apply_default_verified`；公務機上班後依 DB 台灣日期、截止、三層 lunch 開關及「今日任何列都不覆蓋」規則自動套用，前端 result 彈窗不可略過且 60 秒零寫入回首頁，上線順序固定為 156 → line-push → 前端 → 後台設定 E001。
# 2026-11-27 Storage 權限決策

- selfies 維持 public bucket，前端只以時間戳新路徑 upload 並以 getPublicUrl 讀取。
- migration 157 僅允許 anon/authenticated INSERT；不允許 UPDATE/DELETE。若未來需要替換或刪除物件，必須新增具身分與物件歸屬驗證的伺服器端流程，不可恢復公開政策。
- 2026-11-27: employees 前端讀取改為明確欄位清單（`modules/employee-read-columns.js`，37 欄），admin 6 處 `select('*')` 已移除；新增掃描測試保證所有直接與嵌入查詢欄位都在清單內。之後 employees 新增欄位若前端要讀，必須同步加進清單。
- 2026-11-27: 乙案第一批（migration 161；已上線，PR #33）把薪資讀寫、薪資設定與請假核准的 12 個前端呼叫統一改為 `callVerifiedAction` → `line-push` 驗 LIFF token → service-role 呼叫六支 `*_verified` wrapper。wrapper 把已驗證身分委派給 2026-11-27 現行函式，為 SECURITY DEFINER、只授 service_role，並固定 `pg_catalog, public, pg_temp` search_path，以相容未自行固定 search_path 且使用未限定表名的三支正式唯讀舊函式；`pg_temp` 明列最後避免遮蔽。請假核准 wrapper 委派前沿用 `is_company_manager_caller`，避免公務機帳號因舊 `has_company_access(..., true)` 例外取得審核權。161 不撤七個舊簽章權限；撤權是私有、需另行授權的第二階段。上線順序固定：161 → Edge → 前端 → 觀察一工作天 → 私有 revoke；薪資 unlock token 仍只控制 UI 短效解鎖，不得被誤當這六支資料 RPC 的授權參數。
- 2026-11-28：乙案第二批採「一個 Edge action + 嚴格函式/參數白名單」擴充管理 RPC。migration 162 的 29 支 `*_verified` 只做固定 `public, pg_temp` search_path 的直接委派，瀏覽器無執行權；`line-push/admin_rpc` 驗證 LIFF 後注入 `p_line_user_id`，瀏覽器相容層 `modules/verified-rpc.js` 模擬 Supabase `{data,error}`。舊 RPC 撤權是獨立、延後且須另行授權的私有封包，不隨 162 執行；上線順序固定為 162 → Edge → 2a → 2b/2c/第三方盤點 → 一個工作日觀察 → 撤權。
- 2026-11-28：`attendance_public.html` 不載入 `common.js`，因此乙案 2c 在頁面內實作同契約的 `callVerifiedRpc`，複製參數、移除前端自報 `p_line_user_id`，再交給既有 `callAttendanceVerifiedAction('admin_rpc')`。verified 讀取缺 LIFF token 時不得觸發多個 confirm：上方提示列只顯示一次，各區塊顯示可讀錯誤；使用者按「重新登入」才轉往 LIFF，且以公司＋LINE userId 的 sessionStorage 冷卻鍵避免重複轉址。verified 寫入仍維持原 confirm。`get_public_today_leave_employees` 不在 ADMIN_RPC_SPECS，維持直接 RPC。**（2026-11-30 已退回：會計以電腦查看、不登入 LINE，2c 改版讓該頁讀不到資料，PR #43 將 `attendance_public.html` 還原為 2c 前版本；此頁目前不走 `admin_rpc`，日後收斂須另設計不依賴 LINE 登入的作法。）**
- 2026-11-28：乙案第三批採 `line-push/self_rpc` 作為員工本人 RPC 的 generic verified boundary。Edge 以嚴格簽名白名單驗證 payload，拒絕前端提供 `p_line_user_id`，再注入 LIFF token 驗證身分；只有簽名不含 `p_company_id` 時才允許省略 company，且此例外不得影響其他 action。migration 163 僅建立 15 名／17 簽名的 service-role wrapper，不改舊 ACL。`submit_makeup_punch` 與 `get_my_makeup_requests` 已確認存在自動打卡路徑，連同三支 quick/log RPC 延至第四批真人手機驗證；第三批前端全部換完並觀察一工作日前不得撤舊權。
- 2026-11-28：乙案第三批 C0＋C1 前端採 `modules/verified-rpc.js` 的 `callSelfRpc`。讀取預設 `autoRelogin=false`，缺 token／Edge 回 `unauthenticated` 時只回 Supabase 相容錯誤並同頁提示一次；只有主動寫入明確指定 `true` 才委派既有 `callVerifiedAction`。是否帶公司由 SELF_RPC_SPECS 對應的六函式清單控制，無公司簽名會移除多餘 `p_company_id`。salary／schedule／fieldwork 六個呼叫點已換版；外勤軌跡維持失敗保留 buffer，後續每次呼叫重新取 LIFF token。註冊頁不載 common，使用本地最小 self_rpc helper，只採當下 `liff.getAccessToken()`，缺 token 引導重掃公司 LINE QR Code。打卡五支第四批函式、common 與所有受保護頁均未修改。
- 2026-11-28：乙案第三批 C2 把 `common.js`、`records.html`、`index.html`、`i18n.js` 工作單指定的本人／管理 RPC 改走 `self_rpc`／`admin_rpc`，前端不再自報 `p_line_user_id`。`common.js` 自帶與 `modules/verified-rpc.js` 同契約的最小 adapter，確保未載 helper 的員工頁仍可運作；helper 若後載不得覆寫既有全域實作。讀取固定 `autoRelogin=false`，請假、加班、語言與假日維護等使用者主動寫入才明確啟用表單保留重登。請假送出與歷史查詢的舊多載 fallback 已移除；同時請假查詢失敗仍保守放行到送出 RPC。C2 只升 `admin/index/records/services` 的 common 快取及 `index/records/services` 的 i18n 快取；打卡、補卡三函式與其他 common 消費頁保留第四批，不可提前整站升版。
- 2026-11-28：乙案第四批以 migration 164 為 5 支打卡／補卡 RPC 建立 service-role-only verified wrapper，舊函式與 ACL 保留。前端用每公司 `system_settings.punch_verified_rollout` JSON 控制 `off/pilot/on`，設定不進 session cache，缺值或錯值 fail-safe 為 `off`；`pilot_employee_ids` 使用目前公司的 employee UUID。verified transport 只在 `unauthenticated`、`network_error`、`service_unavailable`、`db_not_migrated` 時允許同一 operation 退回舊 RPC 一次並寫非遞迴稽核；DB 成功、業務拒絕、`rpc_failed`、`invalid_response` 與未知錯誤一律不重送。撤舊 ACL 前必須先完成真機上／下班與補卡試點、至少一個完整工作日零 fallback 觀察，並先部署移除 fallback 的前端版本；164 已上線（PR #41），開關全公司仍為 `off`，試點待重新排期。
- 2026-12-07：便當訂單寫入改走 LINE 驗證（本機交付包，未部署）。migration 166 新增 `lunch_order_self_save_verified`，只由 service_role 執行，員工身分固定由 LINE ID＋公司解析，前端不傳目標 employee_id。台灣今天受 `lunch_deadline_passed` 限制，過去日期拒絕、未來日期可操作；`order` 建立／覆寫本人訂單、`modify` 要求本人既有訂單、`cancel` 可建立不訂購紀錄。`services.html` 三個與 `checkin.html` 兩個寫入點統一走 `callSelfRpc(..., {autoRelogin:true})`，讀取與打卡後跳轉流程不變。私有 167 才撤回 anon/authenticated 的 lunch_orders I/U/D 並保留 SELECT；公開 migration 不包含該權限收斂，部署必須依私有 drill 驗證後分步執行。

# 乙案：LINE 驗證呼叫架構（2026-12-07 狀態整理）

> 本節整合上方 2026-11-27～11-28 各批次條目，作為現況總覽；細節仍以各條目為準。

## 呼叫鏈

```
前端頁面
  ├─ callVerifiedAction(action, payload)          ← 單一用途 action（薪資、請假核准、公務機、代請假、便當…）
  ├─ callVerifiedRpc(fn, args)  → action='admin_rpc'  ← 管理功能（ADMIN_RPC_SPECS 白名單）
  └─ callSelfRpc(fn, args)      → action='self_rpc'   ← 員工本人功能（SELF_RPC_SPECS 白名單）
        │  附 LIFF access token；前端不帶 p_line_user_id（帶了會被拒）
        ▼
line-push Edge Function（supabase/functions/line-push/handler.ts）
  1. 以 LIFF token 向 LINE 驗證，取得呼叫者身分
  2. 依白名單檢查函式名稱、參數名、型別、列舉、長度上限
  3. 注入已驗證身分 → 以 service_role 呼叫 <fn>_verified
        ▼
DB：<fn>_verified（SECURITY DEFINER、固定 search_path、只授 service_role）
  → 直接委派既有函式（業務規則不變；公司／角色由 DB 再驗）
```

- `callVerifiedRpc`／`callSelfRpc` 回傳模擬 Supabase `{ data, error }`，呼叫端改動最小。
- `common.js` 內建同契約的最小 adapter（員工頁不必另載 helper）；`modules/verified-rpc.js` 給後台等模組使用，後載時不覆寫已存在的全域實作。兩邊的 `SELF_RPC_COMPANY_FNS` 須與 handler 中需要 `p_company_id` 的函式集合一致（有契約測試把關）。
- 讀取預設 `autoRelogin=false`（失敗只提示一次、不轉頁）；使用者主動送出的寫入才明確啟用「保留表單＋重新登入」。
- 全站 `common.js`／`verified-rpc.js` 快取版本已於 C3（PR #40）統一；上方 C2 條目「不可提前整站升版」的限制已不適用。
- 新增要走驗證的 RPC：建 `*_verified` migration（只授 service_role）→ 加入對應 SPECS 白名單 → 前端改用 helper → 補契約測試（禁止前端直接呼叫已受驗證的 RPC）。

## 各批次現況

| 批次 | migration | 範圍 | 狀態 |
|------|-----------|------|------|
| 第一批 | 161 | 薪資讀寫、薪資設定、請假核准（單一用途 action） | 已上線（PR #33） |
| 第二批 2a／2b | 162（`admin_rpc`） | 後台模組、打卡總覽（管理後台） | 已上線（PR #34／#35） |
| 第二批 2c | — | 打卡總覽（會計查看） | 11/30 退回（PR #43），維持舊版 |
| 第三批 C0～C3 | 163（`self_rpc`） | 員工本人：班表、薪資、外勤、註冊、請假、加班、出勤紀錄、假日 | 已上線（PR #37～#40） |
| 第四批 | 164 | 打卡／補卡 5 支，經 `callPunchRpcWithRollout` | 已上線，開關 `off` |
| 開關保護 | 165 | `punch_verified_rollout` 只限管理員修改、格式與名單檢查 | 已上線（PR #42） |

## 打卡試點開關

- 每公司 `system_settings.punch_verified_rollout`：`{ mode: off | pilot | on, pilot_employee_ids: [...] }`；缺值或格式錯誤一律視為 `off`，改設定即可回滾、不需部署。
- 165 起只有管理員能改此設定，名單限本公司在職、非公務機員工，最多 50 人。
- 驗證路徑僅在 `unauthenticated`／`network_error`／`service_unavailable`／`db_not_migrated` 時退回舊路徑一次並記錄；資料庫已處理、業務拒絕或未知結果一律不重送，避免重複打卡。

## 收尾順序（未完成，皆需業主授權）

1. 欄位讀取權限收斂（158、159b、160）。
2. 打卡試點重新排期 → 真人手機驗證 → 觀察零退回 → 評估 `on`，再部署移除退回路徑的前端。
3. 便當訂單寫入改走 LINE 驗證（準備中）；換班申請讀取改走伺服器端函式後再收斂讀取權限。
4. 全部切換並觀察至少一個工作天後，才撤除舊版函式權限（撤權腳本不進公開 repo）。
5. 每段調整前後都要跑每日自動檢查同一套（打卡、照片、後台、員工頁），全數通過才往下。

## 時數假計算口徑（170，2026-12-16 已上線：PR #48、line-push 第 23 版）

- 淨分鐘＝起訖 − 與公司 `lunch_break_start/end` 重疊；時數＝分鐘÷60、天數＝分鐘÷480，各取小數兩位。DB 用 `hourly_leave_net_minutes`，前端用 `common.js` 的 `getHourlyLeaveMinutes/Days`，會計查看頁另有同口徑函式，改一處要三處一起改。
- 計薪工時在讀取時才扣已核准時數假（`calc_payable_work_hours`、`calcCappedWorkHours`），不改打卡 trigger，核准先後不影響結果。

## 會計查看連結（唯讀）（migration 173，2026-12-25 已上線：line-push 第 24 版、PR #51）

- 採方案 A：管理員經 LINE 驗證建立隨機 token；資料庫只存 SHA-256，明文只在建立後回傳一次。
- `report_access_tokens` 啟用 RLS 且不授權 anon／authenticated；管理與解析函式只授權 service_role。
- `line-push` 的 `report_rpc` 不驗 LIFF，但只接受 `report_token`、五支固定報表與嚴格參數；`company_id` 一律由 token 解析結果注入，呼叫端不能指定。
- **算法單一來源**：主管日報／月報的計算本體在 `attendance_company_daily_core`／`attendance_company_monthly_core`（service_role only、不驗身分）；`get_company_*` 只做 has_company_access 後呼叫本體，`report_*` 也呼叫本體。以後改日報／月報規則**只改 *_core**，兩邊自動一致；tests/accountant-report-parity.pglite.test.js 會擋分岔。
- 前端月報的公司設定與月遲到分鐘也共用 `applyMonthPolicySettings`／`computeMonthLateMinutes`。
- 五支報表只回傳出勤畫面需要欄位，不回傳 GPS、照片、裝置、聯絡、身分證或薪資資料。
- `attendance_public.html` 以 `?rt=` 進入唯讀模式；不讀 LINE 快取、不執行 Supabase 直接查詢或寫入，非 `rt` 路徑維持原流程。
- 速率限制固定為每 token 每分鐘 60 次；失效方式為到期或管理員撤銷。
- 上線順序固定為 migration 173 → Edge → 前端 → 建立實際連結 → 觀察一個工作天；rollback 先使 token 失效／回退前端與 Edge，再套 173 rollback（rollback 會把 get_company_* 還原為 172 原文再移除 *_core）。
