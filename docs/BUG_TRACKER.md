# RunPiston Bug 追蹤 & 測試清單

> 更新日期：2026-12-16
> 每次修改後更新此檔案

---

## 🧾 2026-12-25 會計查看連結（唯讀）（173，**2026-12-25 已上線：line-push 第 24 版、PR #51**）

- 狀態：2026-12-25 業主授權上線。正式庫演練（交易內 ROLLBACK，大正 12/1–12/25 日報、10–12 月月報一致）→ 套用 173（主管函式輸出雜湊前後相同）→ line-push 第 24 版 → 合併 PR #51。
- 上線後驗證：臨時連結經 v24 實呼叫五支報表，12/24 日報 19 人、12 月月報 20 人與主管函式逐筆相同；錯誤／撤銷 token 401、白名單外與夾帶公司 400；臨時連結已撤銷並刪除。每步打卡底線＋後台檢查通過（12/25 國定假日，外出演練的假單步驟以交易內暫移假日方式驗證）。
- 待辦：業主在後台產生正式連結給會計，觀察 1 個工作天；之後另案撤會計頁舊函式權限。
- migration：173（原預定 168，因須排在 170／172 之後改號）建立雜湊 token、到期／撤銷管理及五支最小欄位報表函式；另附 rollback。
- 🐞 12/25 搬到新 main 時發現：12/7 版會計日報／月報是複製當時的舊算法，缺 170（時數假扣午休）、172（請假內到班不算遲到），會計看到的遲到次數／請假天數會和主管畫面不同。
  - 修法：主管 `get_company_daily_attendance`／`get_company_monthly_attendance` 的計算本體逐字抽成 `attendance_company_daily_core`／`attendance_company_monthly_core`（只給 service_role），主管函式驗身分後呼叫本體，會計報表也呼叫同一本體只挑安全欄位。正式庫兩支原文 12/25 唯讀比對與 172 一致。
  - 前端：月報公司設定（午休、遲到容忍、週末）與月遲到分鐘，主管／會計兩條路線共用 `applyMonthPolicySettings`／`computeMonthLateMinutes`。
  - 測試：`tests/accountant-report-parity.pglite.test.js` 用 172 原文驗「套 173 前後主管結果相同」「會計＝主管逐欄相同」「rollback 還原」，含 2 個反向突變。
- Edge：`report_rpc` 僅允許五支報表，公司只能由 token 解析結果注入；每 token 每分鐘最多 60 次。
- 前端：管理員可建立／列出／撤銷連結；`attendance_public.html?rt=...` 不要求 LINE，且只顯示報表與匯出。
- 測試：token PGlite 19、一致性 PGlite 44、Edge 23、前端 23 項均通過，含反向測試；qa_check 0 FAIL（WARN 未增加）。
- 正式環境：未驗證；須依 migration → Edge → 前端順序上線後，正式庫演練改用私有 `drill_with173.sql`（內嵌 173、交易內 ROLLBACK；比對大正 12 月每日日報與 10–12 月月報），再觀察一個工作天。

---

## 📌 2026-12-16 已核准請假順延不計遲到（172，**2026-12-16 已上線（PR #49）**）

- `attendance.is_late` 保持原始打卡事實，不改資料或 trigger；讀取／統計時由 `attendance_is_late_after_leave` 依核准全日、上午與銜接班別起點的時數假排除遲到。
- 公司月統計、每日總覽、個人月曆與年終統計共用同一判斷；薪資與年終前端在可判斷日班排班時套用，資料不足或跨夜班保留原旗標。
- pending／rejected／cancelled 不抵遲到；秒數捨去到分後再套 `late_threshold_minutes`，且 false 永遠不會變 true。
- migration 172、rollback、前端與 PGlite／薪資突變測試已於 2026-12-16 上線（PR #49，line-push 不需部署）。
- 查看頁（`attendance_public.html`）只改展開月曆的遲到標記；月遲到分鐘維持原算法（本來就會扣核准假單）。
- ✅ 已修、待授權部署：年終獎金頁的全年 `attendance`／`schedules` 已改為穩定排序完整分頁；任一頁失敗不再用部分資料計算，年度切換的舊請求也不會覆蓋新結果。員工自己的年度統計仍走既有 RPC。
- 已知未處理：`tests/smoke-test.js` 的 `error_logs` 清除在 RLS 下刪 0 筆仍回 204，會誤報「已清除」。

---

## 📌 2026-12-15 外出／返回憑證（171，**2026-12-16 已上線（PR #48、line-push 第 23 版）**）

- 新增員工中途外出與返回憑證，手機與公務機都保留伺服器時間、照片及可取得時的定位；定位失敗不擋送出。
- 外出資料獨立存放，不改 `attendance`，也不參與工時、遲到、請假或薪資；扣工時仍只採已核准假單。
- 員工紀錄與管理總覽可查看外出區間、假單狀態及提醒；照片連結只接受本專案 `selfies` 公開路徑。
- migration、Edge、前端及自動測試已於 2026-12-16 上線（PR #48、line-push 第 23 版）。

---

## 📌 2026-12-15 時數假扣午休與天數精度（170，**2026-12-16 已上線（PR #48、line-push 第 23 版）**）

- 業主決定：午休不算請假時數；天數四捨五入到小數兩位（2 小時＝0.25 天、1 小時 20 分＝0.17 天）。
- 🐞 `leave_requests.days` 為 `NUMERIC(3,1)`，2 小時被存成 0.3 天，薪資頁事假扣款多扣兩成 → 欄位放寬，前端改由起訖分鐘換算（舊假單計算也一併修正，資料列不改）。
- 🐞 中途請假未從計薪工時扣除 → 月統計、薪資頁、彙總 CSV 扣除已核准時數假；打卡 trigger 與 `attendance` 不動，單日工時仍是上下班卡之間的時間。
- 假單銜接午休（08:00–12:00、13:00–17:00）不把午休算成遲到／早退。
- 測試：`tests/hourly-leave-net-lunch.pglite.test.js`（DB／前端／查看頁同案例比對）。
- 2026-12-16 已上線（PR #48、line-push 第 23 版）；薪資頁遲到次數未扣核准假單的後續問題由 172 處理。

---

## 📌 2026-12-07 狀態總覽（11/27～11/30 上線內容與待辦）

### 已上線（PR 已合併 main，對應 migration 已套用、Edge／前端已部署）

| PR | 合併 | 內容 |
|----|------|------|
| #23 | 52049d0（11/27） | 公務機員工固定便當＋打卡後便當彈窗防跳過＋🍱 按鈕移位（156） |
| #24 | 3923dfd（11/27） | 打卡照片儲存權限收斂（157） |
| #25 | 63accbf（11/27） | 後台員工資料讀取改為明確欄位清單（欄位權限收斂前置） |
| #26／#27／#29 | 11/27 | 文件：上線狀態、CLAUDE.md 測試套件與 allowlist、Git 流程改「功能分支 → PR → 授權合併」 |
| #28 | af90f7f（11/27） | 便當頁統計只算本公司（`loadLunchSummary` 公司隔離） |
| #30 | 300e911（11/27） | 正式站移除 `checkin-debug.html`，診斷改用打卡頁內建環境檢查 |
| #31 | 6d80f68（11/27） | 後台員工聯絡等欄位改經 LINE 驗證取得（159） |
| #32 | 22799fb（11/27） | 出勤報表匯出改為明確欄位清單（欄位權限收斂前置） |
| #33 | c33c31b（11/27） | 乙案第一批：薪資讀寫與請假核准改走 LINE 驗證（161） |
| #34 | ffc396e（11/28） | 乙案第二批 2a：後台管理功能改走 LINE 驗證（162，`admin_rpc`） |
| #35 | a23b602（11/28） | 乙案 2b：打卡總覽（管理後台）改走 LINE 驗證 |
| #36 | 9b17e6b（11/28） | 乙案 2c：打卡總覽（會計查看）改走 LINE 驗證——**已於 11/30 以 #43 退回** |
| #37 | 03feec6（11/28） | 乙案第三批後端：員工本人功能改走 LINE 驗證（163，`self_rpc`） |
| #38 | 6dd9c73（11/28） | 乙案第三批 C0＋C1：班表、薪資、外勤、註冊 |
| #39 | aed4a19（11/28） | 乙案第三批 C2：`common.js` 主段（請假、加班、出勤紀錄、假日） |
| #40 | 8482b0d（11/28） | 乙案第三批 C3：全站快取版本統一＋歷史測試改為長期條件 |
| #41 | 9d9d100（11/28） | 乙案第四批：打卡改走 LINE 驗證的試點開關（164，**預設 off，尚未開試點**） |
| #42 | 6c9e1c4（11/28） | 打卡試點開關只限管理員修改＋格式／名單檢查（165） |
| #43 | 82e5469（11/30） | hotfix：打卡總覽（會計查看）退回 2c 改版前——會計用電腦查看、不登入 LINE |
| #44 | 95be5cc（11/30） | 公務機打卡被拒時顯示伺服器實際原因（已打過卡會說明先前已成功） |

- 乙案目前進度：第一～三批（161／162／163）與 2a、2b、C0～C3 均已上線；舊版函式權限**尚未撤除**（依設計須全部切換並觀察後另行授權）。
- 打卡相關（第四批）：後端與前端開關已上線，但開關全公司仍為 `off`，打卡行為與改版前相同。
- 已有每日自動檢查（打卡、照片、後台、員工頁），每段權限調整前後均須全數通過才往下。

### 待辦（未上線，皆需業主授權）

- [ ] 欄位讀取權限收斂 158、159b、160：已準備、已演練，待授權套用（前置 #25／#31／#32 已上線）。
- [ ] 打卡改走 LINE 驗證：重新排定試點日期（先少數員工 `pilot`，真人手機上／下班＋補卡驗證，觀察零退回後再評估 `on`）。
- [ ] 便當訂單寫入改走 LINE 驗證：準備中。
- [ ] 換班申請讀取改走伺服器端函式，之後再收斂該表讀取權限。
- [ ] 全部切換並觀察至少一個工作天後，另行授權撤除舊版函式權限。
- [ ] 公務機固定便當：現場確認 🍱 按鈕位置與固定便當實際寫入（見下方 156 節）。

## 🟢 2026-11-28 乙案第四批打卡 RPC LINE 驗證（**已上線：164 已套用、PR #41 合併 9d9d100；開關預設 off，尚未開試點**）

- **2026-12-07 更新：** 164、165（試點開關只限管理員修改，PR #42）均已上線；所有公司開關維持 `off`，試點待重新排期。以下為當時準備紀錄。

- migration 164 新增 5 支只授 `service_role` 的直接委派 wrapper：`quick_check_in`、`quick_check_out_after_clock_in_makeup`、`log_checkin_failure`、`submit_makeup_punch`、`get_my_makeup_requests`；舊函式與 ACL 不變。
- `line-push/self_rpc` 的嚴格白名單已納入這 5 支，LINE ID 只由 LIFF token 驗證結果注入；照片只接受本專案 `selfies` 公開網址，座標、型別、長度與公司參數均先驗證。
- 前端七個呼叫點改由公司設定 `punch_verified_rollout` 控制，缺值／錯值預設 `off`，支援 `pilot` 員工 UUID 名單與 `on`。只有 `unauthenticated`、`network_error`、`service_unavailable`、`db_not_migrated` 可退回舊路徑一次；DB 成功、業務拒絕、`rpc_failed` 與未知結果均不重送。
- 本機 `npm.cmd test` 80 套件全過；QA `0 FAIL / 1 WARN`，第 8 項仍是既有 97 條寬鬆政策與 `field_work_trips` 基線，沒有新增。尚未做真人 LINE 手機試打、正式 migration／Edge／前端部署或 ACL 撤銷；狀態維持「本機準備完成、未部署」。

## 🟢 2026-11-28 乙案第三批 C3 快取與歷史測試整理（**已解除阻擋並上線：PR #40 合併 8482b0d**）

- **2026-12-07 更新：** 全站 `common.js`／`verified-rpc.js` 快取版本已於 PR #40 統一，下列「BLOCKED」為當時狀態，已不適用。

- 已將依賴 `origin/main`／`HEAD` 差異、批次允許檔清單、產品檔數上限與固定快取字串的歷史測試，改為打卡直連、RPC 白名單／參數、載入順序、必要快取參數與延期補卡路徑等長期內容契約。
- 新增集中契約：前端 29＋15 支受驗證 RPC 不得直接呼叫；`common.js` 與 `modules/verified-rpc.js` 的 `SELF_RPC_COMPANY_FNS` 必須彼此一致，且等於 handler 內需要 `p_company_id` 的本人 RPC 集合。
- 原有 73 套測試均通過；新增契約揭露快取版號尚未全站一致：`admin.html`、`index.html`、`records.html`、`services.html` 仍為 C2，工作單既有 9 頁為 C3。因本工作單禁止再改產品檔，完整測試仍有 1 套失敗，狀態維持 BLOCKED。
- QA 為 0 FAIL、1 個既有 RLS 靜態 WARN；未連正式庫、未 commit、未 push、未部署。完整證據與刪改清單見私有 `planB/batch3c3/REPORT.md`。

## 🟢 2026-11-28 乙案第三批：員工本人 RPC LINE 驗證（**已上線：163 已套用、PR #37／#38／#39／#40**）

- 狀態（2026-12-07 更新）：163 已套用、`line-push` 已部署 `self_rpc`、C0～C3 前端已合併上線；舊版函式權限尚未撤除。
- migration 163 為 15 個第三批函式名稱建立 17 個 `*_verified` 簽名，只授 `service_role`；舊函式與 ACL 不變。
- `line-push` 新增嚴格白名單 action `self_rpc`，LINE ID 只採 LIFF token 驗證結果；帶公司／無公司多載會精確選擇。
- `modules/verified-rpc.js` 新增 `callSelfRpc`；讀取預設不自動重登，同頁只提示一次，明確指定 `autoRelogin: true` 才沿用既有表單保留與重登流程。
- `salary.html`、`schedule.html`、`fieldwork.html` 的六支 C1 呼叫已改走 `self_rpc`；外勤軌跡失敗仍保留 buffer 並在後續呼叫重新取 token。`employee_register.html` 只採當下 LIFF token，不再以 sessionStorage LINE ID 備援送出。
- C2 已把工作單指定的 `common.js`、`records.html`、`index.html`、`i18n.js` 呼叫改走 LINE 驗證；`common.js` 自帶 adapter，後載 `verified-rpc.js` 不覆寫。本人／管理讀取不自動轉頁，主動送出請假、加班、語言與假日異動才啟用表單保留重登；舊請假多載 fallback 已移除。
- C2 專屬測試共 76 項，涵蓋白名單參數、無 token、adapter 載入順序、重疊查詢退讓、快取分批、產品檔上限、第四批逐字保護及 3 組反向突變；完整 `npm.cmd test` 與 `bash scripts/qa_check.sh` 的最終結果另見私有 `planB/batch3c2/REPORT.md`。
- `quick_check_in`、`quick_check_out_after_clock_in_makeup`、`log_checkin_failure`、`submit_makeup_punch`、`get_my_makeup_requests` 因位於自動打卡路徑，保留至需真人手機驗證的第四批。
- C2 未修改 `checkin.html`、`kiosk.html`、attendance 頁、Edge、migration 與既有模組；`services.html`、`admin.html` 僅升工作單指定快取字串。token 失效防護與撤權門檻見私有 `planB/batch3/DESIGN.md`。
- 正式狀態（2026-12-07 更新）：已上線；舊版函式權限依設計保留，須全部切換並觀察後另行授權撤除。

## 🟢 2026-11-28 乙案第二批管理 RPC（**已上線：162 已套用、2a PR #34、2b PR #35；2c PR #36 已於 11/30 以 PR #43 退回**）

- **2026-12-07 更新：** 162＋`admin_rpc` 與 2a、2b 已上線。2c（`attendance_public.html` 會計查看頁）因會計以電腦查看、不登入 LINE，11/30 退回改版前版本；該頁日後須另行設計不依賴 LINE 登入的作法。以下為當時準備紀錄。

- 已準備 migration 162：29 支既有管理 RPC 各新增一支只允許 `service_role` 的 `*_verified` 包裝函式；既有函式、既有 ACL 與 `quick_check_in` 均未變更。
- `line-push` 已準備單一白名單 action `admin_rpc`，LINE 身分僅採 LIFF token 驗證結果；前端另以 `callVerifiedRpc` 維持原 `{ data, error }` 呼叫契約。
- 2a 已替換 `schedules.js`、`leave.js`、`audit.js`、`payroll.js`、`settings.js`；2b 的 `attendance_overview.html` 與 2c 的 `attendance_public.html` 已於本機改走 LINE 驗證並通過自動測試，尚未 commit／push／部署；`common.js`、`records.html`、fieldwork 與第三方呼叫仍待後續批次。
- 2c 在公開出勤頁新增本地 `callVerifiedRpc` 相容層，13 支名單函式的 16 個靜態呼叫式均經 `admin_rpc`；讀取缺 token 時整頁只顯示一次非互動提示，各資料區塊保留可讀錯誤，按鈕轉址有一分鐘 sessionStorage 冷卻鎖；新增白名單、無 token、多區塊、防迴圈、存檔 confirm 與反向突變測試。
- 狀態：本機準備與自動測試完成，不代表已套用 migration、部署 Edge/前端或撤除舊 ACL；本次未碰正式庫、未 commit、未 push。
- 未來 rollout 固定順序：162 → line-push → 2a → 2b/2c/第三方盤點 → 至少一個工作日觀察 → 另行授權執行 `revoke_old.sql`。每一步均須重新跑 punch guard 與正反向驗證。

## 🟢 2026-11-27 薪資與請假核准改走 LINE 驗證（**已上線：161 已套用、PR #33 合併 c33c31b**；舊權限撤除待授權）

- 六支薪資／請假核准入口新增只授權 `service_role` 的 verified wrapper；wrapper 以 `SECURITY DEFINER`、固定 `pg_catalog, public, pg_temp` `search_path` 委派現行函式，以相容三支未自行固定 `search_path` 的正式唯讀舊函式，並把暫存 schema 放最後。請假核准委派前另以既有主管 helper 排除公務機帳號；161 本身不撤舊函式權限。
- `line-push` 新增六個嚴格白名單 action，LINE userId 只取自 LIFF access token 驗證結果；12 個前端呼叫點已改走 `callVerifiedAction`，不再傳前端自報 LINE ID，薪資解鎖 UI 與短效狀態流程未改。
- 私有撤權、ACL 還原與全交易 drill 放在交接目錄，不進公開 repo。正式上線順序固定為：套 161 → 部署 `line-push` → 合併前端 → 觀察 1 個工作天 → 取得明確授權後才套私有撤權；每一步前後須跑 punch guard。
- 本輪只建立本地 migration、Edge／前端程式、離線測試與私有 SQL；未連線或寫入正式庫、未部署，且未執行 git add／commit／push。`checkin.html`、`index.html`、`common.js` 與打卡 RPC 均未修改。

## 🟢 2026-11-27 attendance 明確列出欄位（**前端已上線：PR #32 合併 22799fb**；後續欄位權限 160 待授權）

- 權限收緊前置：出勤明細 CSV 的 attendance 查詢改為只讀實際使用欄位，既有公司隔離與員工嵌入欄位不變。
- 新增共用 19 欄清單、產品讀點靜態掃描與本機 PGlite 欄位授權／回滾測試；新測試已接入 `npm test`。
- `modules/audit.js` 與 `modules/index.js` 快取版本已同步更新；`checkin.html`、`index.html`、`common.js` 未修改。
- 上線順序固定：先合併前端，觀察 1 個工作天後，再由具授權者執行後續權限調整；本輪不套用資料庫變更。

## 🟢 2026-11-27 管理端員工敏感欄位改走驗證（**已上線：159 已套用、PR #31 合併 6d80f68**；159b 待授權）

- `employees` 的一般前端讀取清單由 37 欄縮為 31 欄；保留 `salary_type` 給既有薪資 fallback，手機、Email、緊急聯絡、身分證後四碼則改由 `line-push` 驗證 LINE 身分後呼叫只授 `service_role` 的 `admin_get_employee_sensitive_verified`。
- verified 讀取會在 DB 再驗同公司 admin／manager／platform_admin，指定員工最多 500 筆，跨公司 ID 不回傳；RPC 可繼續回傳無害的 `salary_type`，但不回 `hourly_rate` 與其他驗證、裝置、GPS 欄位。
- verified 暫時失敗時，員工基本資料仍照常顯示，敏感欄位顯示「—」且只提示一次；編輯畫面未取得敏感原值時，儲存 payload 不帶該欄位，避免空值覆寫。
- **2026-11-27 急救修正：** 本米 E010、E012 等員工可能沒有 `salary_settings.is_current`，因此薪資稽核的 employees select 與 `(salaryMap[emp.id]?.salary_type) || emp.salary_type || 'monthly'` fallback 已逐字還原為 `origin/main`；不得再只依賴 salaryMap。
- 私有 159b 只在 158 已完成的前提下，把 anon／authenticated 的 37 欄再收斂為 31 欄；只撤 `phone, email, emergency_contact, emergency_phone, id_card_last_4, hourly_rate` 六欄，rollback 回到 158 的 37 欄狀態，交易內 drill 最後固定 `ROLLBACK`。
- **上線順序固定：套 159 → 部署 line-push → 合併前端 → 等 1 個工作天 → 取得授權後套 159b。** 回滾依反向順序處理；不得先套 159b。
- 本機驗證：`npm.cmd test` 61/61 套件全過；`qa_check.sh` 0 FAIL／1 個既有 WARN；159b 私有 apply／rollback／drill PGlite 48/48 通過；薪資 fallback、欄位讀取、敏感寫入與 RPC 權限四組反向突變均如預期失敗。
- 本輪只建立本地 migration／程式／測試與私有 SQL，未連線或寫入正式庫、未部署，且未執行 git add／commit／push。

## 🟢 2026-11-19 公開出勤頁請假月曆顯示修正（**已上線：PR #22 合併 71f5ef8**）

- 問題：`attendance_public.html` 的請假月曆原本把 full-day 假單的所有日曆日都畫出，週末／公司假日也計入右上圖例；半天與時數假也一律以每格 1 天累計，與 DB 已扣除休假日的 `leave_requests.days` 不一致。
- 修正：只在完整假單區間的非休假日數等於 DB `days` 時排除週末／公司假日；若 `days` 缺值或數字顯示該員工可能在休假日有排班，則保守維持全部畫出。上午／下午半天與時數假仍照原日期顯示。
- 圖例改用本月實際畫出的 full-day 格數，加上半天 0.5 與 hourly 的 DB `days`，總數四捨五入到一位小數；pending 仍納入，chip title 與「請假(h)」欄不變。
- 新增 `tests/leave-calendar-display.test.js` 並接入 `npm test`：真實案例、保守退回、公司假日、週末工作公司、跨月、`days=null` 共 12 項通過；移除休假日過濾的反向 mutation 會有 6 項失敗。
- 本輪只改前端顯示與離線測試，未連線或寫入正式庫、未操作 Supabase Dashboard、未部署，且未執行 git add／commit／push。

## ✅ 2026-11-27 便當頁統計未做公司隔離（common.js `loadLunchSummary`，已修）

- `services.html` 便當頁呼叫 `loadLunchSummary()`，以日期查 `lunch_orders`（`limit 500`）沒有公司條件，總數／葷／素統計會把其他公司的訂單一起算進去。
- 發現方式：2026-11-27 重新驗證 `check-multitenant.sh` 警告（common.js:1171）時確認，不屬於員工自查，**不可列入 CLAUDE.md allowlist**。
- 修法：select 加 `employees!inner(company_id)`、`.eq('employees.company_id', window.currentCompanyId)`；沒有公司時不查詢。14 個 HTML 的 `common.js?v=` 同步為 `20261127-lunchsum`。新增 `tests/lunch-summary-company.test.js`（原樣抽出函式執行；舊版 4 通過 3 失敗）。正式庫 11/27 驗證：新查詢大正 ordered 17 筆，與 DB 依公司彙總一致。

## ✅ 2026-11-27 公務機固定便當＋彈窗防跳過＋入口移位（156）

- **狀態：2026-11-27 已上線（156 已套用並唯讀驗證、line-push v15（部署前備份 v14）、PR #23 合併 52049d0、E001 已設固定葷食）。待辦：E001 下一個上班日（11/30）唯讀查 lunch_orders notes＝`[公務機][固定]`；現場確認公務機 🍱 按鈕位置。** `employees.default_lunch` 支援不固定（NULL）／葷／素／不訂；`admin_update_employee` 只增加此欄位白名單與三值驗證，其餘以 2026-11-27 正式庫唯讀定義為準。
- 公務機上班打卡成功後先走 `kiosk_lunch_default` → `kiosk_lunch_apply_default_verified`；公司與員工由 verified 身分鏈及 DB 鎖定。DB 以台灣日期、截止時間與三層 lunch 功能開關裁決，今日已有任何 `lunch_orders` 列（含 cancelled）都不覆蓋；新列以 `[公務機][固定]` 標記，競態以 `ON CONFLICT DO NOTHING` 收斂。
- 沒有固定設定或自動套用服務失敗才回到原本詢問流程；result 模式移除「稍後再決定」，選項放大，60 秒無操作只關閉並回首頁、不寫資料。employee 模式保留關閉鈕。🍱 入口移到上下班按鈕下方整行顯示，固定套用成功的結果頁提供大顆「🍱 改便當」。
- 後台員工編輯新增固定便當下拉，保存仍只走 `rpcUpdateEmployee`；員工清單顯示「🍱固定葷／素／不訂」，公務機帳號隱藏欄位。
- **上線順序不可顛倒：套用 156 → 部署 `line-push` → 合併前端 → 後台把 E001 設為固定葷食。** 回滾時先回退前端，再回退 Edge，最後由具授權者套用 `156_employee_default_lunch_rollback.sql`；不得直接改正式資料。

## ✅ 2026-11-19 管理員補訂＋公務機截止前重選當天便當（154／155）

- **狀態：2026-11-19 已上線（154、155 已套、line-push v14、PR #21 合併 08d7428）。** 本輪只建立本地 migration／程式／測試，未連線或寫入正式庫，未操作 Supabase Dashboard，未部署。
- `admin_order_lunch_today_verified` 只給 `service_role`：先用 `is_company_manager_caller` 驗 admin／manager／platform_admin，再鎖定同公司在職、非公務機目標員工；日期固定由 DB 取台灣今日，不接受前端日期，也不受一般訂餐截止時間限制。
- `regular`／`vegetarian` 寫成 `ordered`，`none` 寫成 `cancelled`；同員工同日以 upsert 更新既有訂單。稽核 `notes` 固定為 `[管理員補訂：<DB 查得姓名>]`，不採信前端姓名。
- `line-push` action=`admin_lunch_today` 只接受 `company_id`／`employee_id`／`choice` 白名單，呼叫者 LINE userId 取自 LIFF token 驗證。便當統計卡新增補訂對話框，員工下拉限定目前公司、在職並排除公務機，並以同一份今日訂單查詢顯示葷／素／不訂／未選。
- migration 155 新增公務機 `kiosk_lunch_today_verified`／`kiosk_lunch_today_status_verified`：公司只由已驗證的公務機 LINE 身分解析，目標鎖同公司在職、非公務機；日期只取 DB 台灣今日。`lunch_deadline` 支援 `"10:00"`、`"9"` 或 JSONB 數字，無設定／格式錯誤預設 10:00；截止後回 `deadline_passed` 且零寫入。
- `kiosk.html` 在請假／補卡同排加入只於 lunch 功能開啟時顯示的「🍱 便當」，先讀 server status，截止前可把今日葷／素／不訂重選，截止後只提示找管理員；打卡後既有自動彈窗也改走 155，不再從公務機前端直接 upsert `lunch_orders`。`services.html`、`checkin.html` 與第一部分 154 行為不變。
- 上線順序不可顛倒：154、155 → `line-push` → 前端；回滾時先回退前端，再回退 Edge，最後由具授權者依序套用 155、154 rollback。`lunch_orders` 既有政策不撤除。

## 🟢 2026-11-19 管理員代請假（153）

- **狀態：2026-11-19 已上線（153 已套、line-push v13、PR #20 565a493）。**
- `admin_submit_leave_for_employee_verified` 只給 `service_role`：先用 `is_company_manager_caller` 驗 admin／manager／platform_admin，再鎖定同公司在職、非公務機目標員工，委派 151 的 `submit_leave_request_internal`，固定建立 `pending`。
- 稽核前綴固定為 `[管理員代送：<DB 查得姓名>] `，不採信前端姓名；`line-push` action=`admin_proxy_leave` 只接受假別／時段／日期／時間／原因白名單與必填 `company_id`，呼叫者 LINE userId 取自 LIFF token 驗證。
- 審核中心請假分頁新增「＋ 代員工請假」對話框；員工清單限定目前公司、在職並排除公務機，成功後關閉對話框、顯示「已代送，等待審核」並重載 pending 清單。
- 上線順序不可顛倒：153 → `line-push` → 前端；回滾時先回退前端，再回退 Edge，最後由具授權者套用 `153_admin_proxy_leave_verified_rollback.sql`。

## 🟢 2026-10-14 公務機代送請假／補卡（migration 151＋Edge＋前端，**已上線：151 已套用、PR #17／#18 合併 bf03c6c／27311e7**）

- **migration 151 已套用正式庫（2026-10-14，業主授權；SHA256 29e836e3…a9830）**：套用前五支目標函式與當日參考原文 md5 逐支相同（無漂移）。員工自助 6 情境（成功、重複、時段錯、非員工、補卡逾 7 天、未來日期）套用前後回應逐字相同；三支自助函式 ACL 不變；internal 只有 postgres；兩支公務機 RPC 只有 postgres／service_role，anon 帶完整參數呼叫回 42501。service_role 交易內實測（最後回復，0 殘留）：公務機替 E001（未綁 LINE）送假與補卡皆 success 且為 pending、請假原因與補卡備註帶「[公務機送出]」；本米員工、離職員工被拒；非公務機 LINE 帳號回 access_denied。Edge Function 與前端尚未部署。

- 公務機辨識仍走既有 LIFF access token → `line-push` → service-role verified RPC；新增 `kiosk_leave`／`kiosk_makeup`，公司與公務機身分都由 DB 決定，不採信前端公司、狀態或核准人。
- migration 151 的 `kiosk_submit_leave_verified`／`kiosk_submit_makeup_verified` 只建立 `pending`，同公司在職員工（含未綁 LINE）才能送；請假／補卡沿用員工自助共用規則，補卡仍限 7 天並保留時間合理性檢查，來源以 `[公務機送出]` 標記。
- `kiosk.html` 員工確認頁新增「📝 請假」「🔧 補卡」與中越雙語精簡表單；申請不拍照，不傳 `status`／`approver`，成功顯示「已送出，等待主管審核」後自動回輸入畫面，30 秒閒置計時涵蓋新表單。
- 沒有新增即時 LINE 推播；pending 申請沿用既有每日 09:10 主管待辦彙總。Edge 對型別、真實日期、假別／時段白名單、時間與欄位白名單 fail-closed；DB 未套 151 時回 `db_not_migrated`。
- 離線測試涵蓋 PGlite 權限／跨公司／離職／pending／7 天／重疊／員工自助一致性，Edge 參數與未驗證裝置，及 kiosk 靜態／jsdom 互動；反向對照會在缺少 B 包時失敗。
- **上線順序固定：套 151 → 部署 `line-push` Edge Function → 合併前端。** 不可先上前端；回滾則反向操作：先回退前端，再回退 Edge，最後由函式擁有者套用 151 rollback。

## 🟢 2026-10-13 RLS 收斂第二階段 149-C／員工端與公開頁 leave_requests 改走 RPC（**已上線：PR #16 合併 30545ac**）

- 員工端 `common.js` 的同時請假提示改呼叫 `get_company_leave_overlap`，本人重疊檢查、月請假天數與 `records.html` 月曆改呼叫 `get_my_leave_requests`；所有本人 RPC 都沿用 `currentEmployee?.line_user_id || liffProfile?.userId` 並傳 `p_company_id`。
- `checkLeaveAvailability` 改讀頂層 `employee_name`；RPC 失敗時顯示「暫時無法確認」警告但不禁用送出，`findMyOverlappingLeave` 失敗則回到送假 RPC 的伺服器端重疊防線，不會無提示阻擋正常送假。
- `attendance_public.html` 只有查看台灣今日時呼叫 `get_public_today_leave_employees`；今日只顯示「請假」，不顯示假別、時段或待審狀態。非今日不呼叫任何請假 RPC；既有日出勤 RPC 若帶回 `on_leave`，有打卡者仍依卡片顯示工作中／完成，無打卡者改為中性 `not_shown`（畫面與 Excel 顯示「—」），並排除於應出勤、未打卡／缺勤及請假統計。
- 前端（排除 `tests/`）已無 `sb.from('leave_requests')`；14 個 HTML 的 `common.js?v=` 已機械式同步為 `20261013-leaverpc149c`。
- 新增 `tests/leave-requests-employee-public-rpc.test.js` 並納入 `tests/run-all.js`，涵蓋靜態範圍、參數、版本一致、VM 衝突人數新舊行為、錯誤退路、公開頁非今日零 RPC、`not_shown` 顯示／統計／Excel 與還原成 `absent` 的反向突變，共 **51/51 通過**。
- `npm.cmd test` 僅剩業主事先允許的 21:00 後既有 `attendance-schedules-write-lock` **84 通過／3 失敗**：兩項下班操作回 `checkout_time_expired`，另一項因第一項未完成而無法自動結案；與 149-C 無關。
- 本輪未連線正式庫、未寫入 DB、未操作 Supabase Dashboard、未部署，且未執行 git add／commit／push；前端正式可用仍取決於 149-A migration 已在目標環境套用。

## 🟢 2026-10-13 RLS 收斂第二階段 149-B／管理端 leave_requests 改走 RPC（**已上線：PR #15 合併 878359b**）

- 管理端 8 個讀取點（`attendance_overview.html` #1、`modules/audit.js` #6/#7、`modules/leave.js` #8/#9、`modules/payroll.js` #10/#11、`modules/schedules.js` #12）已改呼叫 `get_company_leave_requests`，並傳入 `p_company_id`、`p_line_user_id` 與各頁原有日期／狀態條件。
- RPC 回傳沿用 149-A 的欄位契約，包含 `days`、`leave_period`、`leave_hours` 與 `employees` 巢狀物件；呼叫端不需擴張資料形狀。
- 薪資與報表讀取若 RPC 失敗會丟出錯誤並中止，不會把失敗誤當成零請假；概覽與排班則沿用既有錯誤處理，排班會先清空請假覆蓋狀態，避免顯示前一週舊資料。
- 產品檔共 7 個、產品差異 102 行（+72/-30），未超過 8 個產品檔或 300 行門檻；未修改 `common.js`、`records.html`、`attendance_public.html`、migration 或 schema。
- 新增 `tests/leave-requests-admin-rpc.test.js`：靜態範圍、參數、RPC 欄位契約、錯誤中止、薪資兩處行為與反向突變共 **50/50 通過**；`attendance-overview` **136/136**、`payroll-overtime` **23/23**、`attendance-schedules-frontend` **29/29** 通過。
- `npm.cmd test` 僅剩使用者事先允許的 21:00 後既有 `attendance-schedules-write-lock` **84 通過／3 失敗**（`checkout_time_expired`）；`qa_check.sh` 0 FAIL／1 既有 WARN，兩支 hook 無新警告，`git diff --check` 通過。
- 本輪未連線正式庫、未寫入 DB、未操作 Supabase Dashboard、未部署，且依指示未執行 git add／commit／push；前端正式可用仍取決於 149-A migration 已在目標環境套用。

## 🟢 2026-10-13 RLS 收斂第二階段 149-A／leave_requests 讀取 RPC（**已套用正式庫**；前端 149-B／C 已於 PR #15／#16 合併）

- **套用**：2026-10-13 業主授權「授權套用 migration 149 到正式庫（PR #14）…」後套用（SHA256 ac62eb13…a6659bd7）。四支函式 SECURITY DEFINER、STABLE，ACL 僅 postgres／service_role／anon／authenticated。
- **套用後實測（anon 金鑰打 REST，唯讀）**：大正 admin 查 2026 年 → 88 筆＝直接 SQL 計數 88；一般員工、無身分呼叫管理員 RPC → 42501 access_denied；E809 本人 → 4 筆＝SQL 4、只含本人；E809 帶本米公司 → 0 筆；重疊 RPC 10 月 → 8 筆＝SQL 8、不含本人、只 5 欄；區間 90 天 → 22023 date_range_too_large；公開今日 → 1 人＝SQL 1、只 2 欄；公開 RPC 帶日期參數 → 函式不存在（無法查歷史）。

- 新增 `get_company_leave_requests(text,uuid,date,date,text[],uuid,integer)`：限 `is_company_manager_caller` 通過的同公司管理者，所有資料列以 `p_company_id` 隔離。
- 新增 `get_my_leave_requests(text,uuid,date,date,text[],integer)`：由 `p_line_user_id + p_company_id` 唯一解析在職員工，只回本人資料；同公司重複身分時不猜測。
- 新增 `get_company_leave_overlap(text,uuid,date,date)`：同樣只允許該公司唯一在職員工身分，排除本人後只回同公司 approved／pending 重疊假單的員工、姓名、日期與狀態；最長 62 天、最多 200 筆，不揭露假別或原因。
- 新增 `get_public_today_leave_employees(uuid)`：不接受日期參數，只以伺服器 `Asia/Taipei` 當日查 approved／pending，`DISTINCT` 且只回 `employee_id`、`employee_name`。
- 四支皆為 `STABLE SECURITY DEFINER SET search_path=public`，先 `REVOKE PUBLIC`，只授予 anon／authenticated；本批不撤 `leave_requests` SELECT grant 或讀取政策，不改前端（149-B/C 另批）。
- PGlite **45/45 通過**，涵蓋非管理員、一般跨公司與跨公司管理員身分、本人隔離、重疊查詢排除本人／最小欄位／62 天上限／200 筆上限、固定測試時鐘、公開固定兩欄、rollback 與重套；`MIGRATION149_EMPTY=1` 作反向對照。
- 提醒：含 `p_line_user_id` 的前三支 RPC 日後須加入 migration 141 wrapper 產生器清單；公開 RPC 不加入。

---

## 🟢 2026-10-13 RLS 收斂第一階段／leave_requests 寫入鎖定（migration 148，**已套用正式庫**）

- 問題：正式庫的 `Allow RPC access leaves`（ALL true）、`允許新增請假單`（INSERT true）與 `允許更新待審核請假單`（pending、無 WITH CHECK），加上 anon／authenticated 全部 table grant，使公開 anon key 可直接偽造、核准或刪除假單，並影響薪資。
- 正式庫唯讀盤點：唯一寫入函式 `submit_leave_request`／`approve_leave_request` 均為 `SECURITY DEFINER`、owner=`postgres`；前端、Edge Function、pg_cron 無直接寫入，觸發器亦無會被鎖壞的 invoker 寫入路徑。
- 148：只 DROP 三條寫入政策並撤 anon／authenticated 的表寫入權；`允許查看請假單` 與 SELECT grant 保留。第二階段 149 讀取 RPC 本輪未做。
- 回滾：`148_leave_requests_write_lock_rollback.sql` 依 2026-10-13 正式庫快照原文還原三條政策與全部 grant；回滾會重新暴露直接寫入漏洞，只供故障時使用。
- 測試：PGlite 19/19（套用前漏洞與 RPC 基線、套用後 anon/authenticated 三種直接寫入被拒、submit／核准／駁回 RPC 前後資料一致、跨公司拒絕、SELECT 保留、ACL 只剩 SELECT、rollback 精確還原七項 grant、可重套）；148 置空反向對照 4 項失敗。正式庫沒有獨立取消 RPC，故取消 RPC 為 N/A；原本可用直接 DELETE 取消／刪除的漏洞已納入正反向測試。`npm test` 41 套件全過；qa_check 0 FAIL（第 8 項改為不計 `*_rollback.sql`，回滾檔本來就要還原舊的全開政策）；兩支 hook 無新警告。實作：Codex；非作者審查：Claude。
- **狀態：2026-10-13 業主授權「授權套用 migration 148 到正式庫（PR #12）…」後套用（檔案 SHA256 b48fab84…ef81907；套用前唯讀盤點與 10/13 快照逐項相同，無漂移）。**
- 套用後驗證：anon／authenticated grant 只剩 SELECT、政策只剩「允許查看請假單」；anon 金鑰直接打 REST 的 PATCH／DELETE／POST 皆回 42501 permission denied，SELECT 正常。
- RPC smoke（以 anon 身分、整筆交易最後回復，正式庫 0 筆殘留）：E809 送兩張假皆 success → admin 核准一張（approved）、駁回一張（rejected）皆 success；同交易內 anon 直接 UPDATE 被拒。
- 套用前快照：`.codex/production_rls_backup_leave_requests_before_148_20261013.json`。

---

## 🟡 2026-09-28 shift_swap_requests 只能經伺服器端函式寫入（migration 139／140，**待業主套用／合併／部署**）

- 問題：正式庫唯一政策「Allow all for authenticated」實際套用對象是 PUBLIC（含 anon），anon／authenticated 有全部 grant → 前端可直接新增、修改（例如直接改成已同意／已核准）、刪除任何人的換班申請（目前 0 列）
- 139（純新增，service role only）：`shift_swap_request_create`（申請人＝LINE 驗證的本人；對象同公司、在職、非公務機、非自己；雙方當天都要有排班；班別名稱 DB 現查；同對象同日不重複）、`shift_swap_request_respond`（只有對象本人能同意／拒絕，且只處理 pending_target）
- 審查補強：同兩人同一天只能有一筆進行中的申請（不分方向，唯一部分索引＋事前檢查）、不能申請過去的日期、同一 LINE 帳號對到多位在職員工時拒絕、回覆以申請列的對象比對；handler 對不存在的日期回 400
- line-push：`shift_swap_create`／`shift_swap_respond`；schedule.html 三處直接寫表改呼叫它們（伺服器拒絕時照實顯示，不再誤報成功）
- 140（前端上線、舊快取過期後）：FOR ALL 政策換成 SELECT 政策（讀取不變）、anon／authenticated 只留 SELECT；檔尾自我檢查
- 測試：PGlite 75 項（139／140 換空檔 → 60 項失敗）、前端 16 項（舊頁面 → 11 項失敗）、Edge +16 項
- **狀態：PR 待審，未套正式庫、未部署。**

---

## 🟡 2026-09-28 P1 身分根治 Phase 1：LINE 驗證 → Supabase Auth session（migration 138＋line-auth，**待業主套用／部署**）

- line-auth Edge Function：LIFF access token 驗證（同 line-push）→ `line_auth_resolve`（只給在職員工／平台管理員）→ admin 建帳號（app_metadata.line_user_id）→ admin generate_link＋/verify 換 session（不需 JWT secret；/verify 被限流時回 token_hash 讓前端自己換）
- 138：`caller_line_user_id()`（只採信 authenticated JWT 的 app_metadata）、`line_auth_resolve`（service role）、`line_auth_whoami`
- 前端：登入後背景建立 session，放在獨立 client（storageKey hr-line-auth-v1）；現有 `sb` 仍是 anon → **零行為變更**；`CONFIG.LINE_AUTH_MODE='off'` 可關
- 測試：PGlite 27、Edge 26、jsdom 23、真 supabase-js 7；詳見 `docs/LINE_AUTH_PHASE1.md`（含 Dashboard 檢查清單、上線、回滾）
- **狀態：PR 待審，未套正式庫、未部署、未改 Dashboard。**

---

## 🟡 2026-09-28 薪酬密碼改伺服器端比對（migration 136／137，**待業主套用／合併／部署**）

### 問題
- `system_settings.payroll_password = {password: 明碼}`，前端整列讀出來在瀏覽器比對（common.js `verifyPayrollPw`、salary.html `submitPayrollPassword`）→ 拿到 anon key 就讀得到；127 套用前 anon 還能直接改掉別家公司的薪酬密碼。

### 修法
- 136（純新增）：`payroll_password_secrets`（bcrypt，anon/authenticated 無權限）＋回填既有明碼的雜湊；trigger 讓 `admin_save_setting` 寫入時同步雜湊、擋 anon/authenticated 直接寫／刪這一列；`payroll_password_unlock`（service role only：公司成員檢查、每人 15 分鐘 5 次／每公司 30 次錯誤上限、短效 unlock_token＝最多 12 小時且不跨台北午夜，DB 只存 SHA-256）；`payroll_unlock_check`（第二階段用）
- 137（前端上線、舊快取過期後）：system_settings 只留 `{configured}`，之後任何路徑都寫不進明碼
- line-push `action=payroll_unlock`；前端兩處改呼叫它，讀設定時丟掉明碼

### 驗證
- `tests/payroll-password-server.pglite.test.js` 68 項（反向對照：136／137 換空檔 → 48 項失敗）
- `tests/payroll-password-frontend.test.js` 25 項（反向對照：舊 common.js／salary.html → 10 項失敗）
- `tests/line-edge-functions.test.js` +10 項（舊 handler → payroll_unlock 失敗）

- **限制**：仍只是畫面鎖，薪資資料本身另有讀取路徑；要真正擋資料需 P1 身分根治之後讓薪資 RPC 檢查 unlock（同時要檢查角色）；解鎖是本機旗標、不綁人（同舊版）。
- **上線必做**：套 137 後兩家公司管理員立刻改薪酬密碼（舊密碼曾公開可讀，且明碼會留在舊資料列版本／WAL／PITR 直到保存期過）；不要用 4 位數字。

---

## 🟡 2026-09-27 LINE 推播減量＋推播紀錄＋月預算閘門（migration 125，**待業主套用／合併／部署**）

業主：「想辦法減少發送量」，維持 LINE 官方帳號免費方案（200 則/月）。9/11 額度用完，之後全部 429（9/27 正式庫 net._http_response 12 筆全 429）。

### 根因（正式庫唯讀實查）
- 09:10 `run_daily_attendance_audit` 沒過濾 anomaly_type：缺時被套成「下班補卡」文字、把 notified_at 蓋掉 → 09:15 正確版被跳過；主管群組每天兩則彙總（群組按人數計費 ×4）
- 每筆異常每天提醒（含週末）直到結案：8/10 那筆提醒 47 次
- 請假／補卡／GPS 待核認／換班每件即時推 4 人群組（9 月 68 件 ×4 ≈ 272）
- 429 仍 notify_count+1；沒有任何失敗紀錄

### 修法
- migration 125：`line_push_log`＋`line_push_reserve/complete`（月預算閘門，一般 180、高優先到 200；LINE 以日本時間月初重置）、`reconcile_line_push_log`（每 10 分鐘回填 pg_net 結果，失敗不算已通知）、`line_daily_notify`（工作日才發：週一到週五扣公司假日，或當天 ≥3 人打上班卡；員工只在第 1、3 工作天各提醒一次；主管一則合併彙總含缺卡／缺時／待審核／推播失敗）、09:15 排程移除、`line_pull_todo`、`get_line_push_status`
- line-push Edge Function：帶 company_id 時先預約額度、送完回寫 HTTP 狀態；DB 未套 125 時 fail-open
- line-webhook：新增「#待辦」（reply 免費），驗 X-Line-Signature（需設 LINE_CHANNEL_SECRET），群組內不回個資
- 前端：請假／補卡／GPS／加班／換班／一般報修 預設列入彙總（可改私訊審核人或回群組）；緊急公告、急迫報修、測試推播照舊即時；後台「LINE 省額度設定」；打卡總覽顯示本月用量與失敗

### 驗證
- `tests/line-push-reduction.pglite.test.js`（PGlite 實跑 70 項：舊版 bug 重現 → 套 125 → 工作日／提醒節奏／429 不算已通知／預算／合併彙總／#待辦／權限／排程 → 回滾 → 重套）；反向對照 4 個壞 migration 各掉 1–5 項
- `tests/line-edge-functions.test.js` 17 項；npm test 23 套件全過；qa_check 0 FAIL（WARN 同既有）

- **狀態：PR 待審，未套正式庫、未合併 main、未部署 Edge Function。**

---

## 🟡 2026-09-12 RLS 收斂階段 1 ／ employees 寫入鎖定（migration 124，**待業主授權部署**）

依 `docs/RLS_REMEDIATION_PLAN.md` §9，業主 9/12「開始 RLS 階段」。第一張表 employees：**只鎖寫入、不鎖讀取**，頁面不會壞。

### 現況風險
政策「Allow RPC access employees」（ALL, USING true/CHECK true）與「允許更新員工資料」（UPDATE, USING true）對 anon 全開；anon table grant 含 INSERT/UPDATE/DELETE。任何人拿公開 anon key 可把自己 role 改成 admin、停用他人、改別公司員工。員工自助登記頁雖然前端寫死 role=user，但直接打 REST 即可塞 role=admin、is_active=true（**真實提權漏洞，本次順手補掉**）。

### 修法
- 新 RPC：`admin_create_employee`／`admin_update_employee`（26 欄白名單，company_id 永遠以 p_company_id 為準；role 僅公司 admin 或平台管理員可改且限 user/manager/admin；同公司 LINE ID／工號重複檢查）／`admin_delete_pending_employee`（只能刪 pending）／`register_employee`（公開自助登記，伺服器端強制 pending/inactive/user）／`set_my_preferred_language`（員工自助，限本人）
- DROP 兩條全開寫入政策；REVOKE anon/authenticated 的 INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER；讀取政策不動
- 前端 13 處直接寫入全改 RPC：common.js（helper）、employees.js×9、schedules.js、attendance_public.html、employee_register.html×2、i18n.js
- `tests/rls-locked-tables.test.js` 加 WRITE_LOCKED 區（多行鏈式寫入偵測）；`tests/rls-employees-write-lock.test.js` 41 項

### 驗證
- npm test 21 套件全過；反向對照壞 migration 掉 2；qa_check 0 FAIL 1 WARN（既有 95 條，未變多）；Hook 6 筆既有（employees.js 601→588 純位移）
- rls-checker 六項 PASS。注意：(1) `has_company_access(…, true)` 讓 is_kiosk 裝置也拿得到 admin_update_employee（role 仍擋，其他欄位不擋），既有共用 helper 設計，記錄待議；(2) `generate_verification_code` 是 invoker-rights 且引用不存在的欄位，早已壞掉、無前端呼叫，建議另案 DROP
- 既有 SECURITY DEFINER RPC（bind_*、upsert_salary_setting、quick_check_in）以 owner 執行，不受 REVOKE 影響；protect_admin_trigger 仍在
- 備份／回滾：`.codex/production_rls_backup_employees_before_124_*.sql`（含兩條政策定義、grant 現況與還原 SQL）
- **部署後仍要做的手動回歸**（CLAUDE.md 對照表：common.js → 所有頁面）：admin 新增員工、編輯、設管理員、寬鬆定位、綁 LINE、審核／拒絕登記、離職／恢復；排班頁工時模式；公開版工時模式；QR 自助登記；員工切換語言

- **狀態：待業主結構化授權。**

---

## 🟢 2026-09-12 08:00 打卡被記遲到：判定改以「分」為單位（migration 123，**已套用正式庫**）

業主 9/11：「08:00 打卡出現遲到？8:01 才算遲到。」容忍改 0 後 `quick_check_in` 用 `v_tw_time > v_shift_start` 帶秒比較，08:00:47 被記遲到（9/10 豐豪、簡杏如，9/11 黃律瑋共 3 筆）。缺時計算本來就 FLOOR 到分鐘、算 0 分，只有打卡當下旗標錯。

- migration 123（以正式庫 122 版為基底只加一行）：`v_tw_time := date_trunc('minute', now() AT TIME ZONE 'Asia/Taipei')::time`，遲到／早退比較都吃分鐘。08:00:xx 不遲到、08:01:00 起遲到；16:59:xx 早退、17:00:xx 不早退。
- 回填：大正 9/9 起 is_late=true 且缺時計算 0 分、非補登上班卡 → false（4 筆：上述 3 筆＋林駿璋 9/9 12:56 有上午假）。
- 驗證：`tests/late-minute-granularity.test.js` 15 項（反向 3 失敗）；npm test 20 套件；部署後函式含 date_trunc、9/9 起仍為遲到的只剩真的 08:10 以後的 4 筆。
- 純資料庫，不需合併 main。

---

## 🟢 2026-09-09 早退判定不限「下班前 2 小時」＋月統計次數改以缺工計算為準（migration 122，**已套用正式庫；前端待合併 main**）

業主：「中午走人，有請假算請假半天，沒有請假算早退」。黃秀娟 8/21、8/27 12 點多下班且無請假，舊規則（035）只在下班前 2 小時內判早退 → 月統計早退次 0。

- migration 122：`quick_check_in` 一般班改為 check_out < shift_end − 容忍分鐘即早退（跨日班分支不動；以正式庫定義為基底只改一個條件）；回填大正 2026-06-01 起「完整上下班卡、下班側非補登、calculate_missing_work_hours 早退分鐘 > 0」的旗標，共 8 筆（→ 大正 6/1 起早退旗標 10 筆）。本米未回填（餐飲、容忍 9999，另議）。
- `attendance_overview.html` 月統計「遲到次／早退次」改以 `get_company_monthly_missing_minutes` 的 late_count／early_count 為準（已扣請假、補登、容忍），RPC 失敗退回打卡旗標；匯出同步。
- 驗證：`tests/early-leave-any-time.test.js` 18 項（反向 2＋1 失敗）；npm test 19 套件；qa_check 0 FAIL；Hook 6 筆既有；rls-checker PASS（注意：本米未回填為刻意限定）。部署後 quick_check_in 無 2 小時窗口、黃秀娟 8/21、8/27 is_early_leave=true。
- 大檔部署改用 `supabase db query --linked -f`。

---

## 🟢 2026-09-09 補登的打卡不算遲到／早退（migration 121，**已套用正式庫**）＋大正遲到容忍改 0

業主：「遲到容忍改 0 分」、「補登日不算遲到，因為沒有事實去確認他遲到」。

- 大正 `late_threshold_minutes` 3 → 0（system_settings，2026-09-09 00:05）。缺工分鐘即時重算；歷史 is_late 旗標不回溯。
- migration 121 採**側別**判斷：上班卡是補登（`check_in_location IN ('makeup punch','admin makeup','補打卡')`）→ 不算遲到；下班卡是補登 → 不算早退。上班卡是真實 GPS 打卡、只有下班卡補登 → 遲到是事實照算（黃秀娟 8/3、8/4）。
  - `is_makeup_location(text)`；`calculate_missing_work_hours` 補登側分鐘歸 0；`get_company_monthly_attendance` 遲到次／早退次排除補登側；`admin_makeup_punch`／`approve_makeup_request` 覆寫該側時清 `is_late`／`is_early_leave`；資料修正清掉既有 5 筆遲到＋2 筆早退旗標。
  - 四支函式以正式庫現況定義為基底各加 1～2 行（`.codex/production_rpc_backup_before_121_*.sql` 同時是基底）。
- 驗證：`tests/makeup-not-late.test.js` 21 項（反向 3 失敗）；npm test 18 套件；部署後補登側旗標 0 筆、黃秀娟 8/5（補登上班）遲到 0、8/3（真實上班）遲到 10。
- 部署注意：腳本超過 Windows argv 上限會 `Argument list too long`，改用 `supabase db query --linked -f <file>`。
- 修正後 8 月遲到分：黃秀娟 181（老闆 197，差 16）、邱順麟 399（老闆 170，扣的 193 不明）、黃律瑋 13（21）、豐豪 4（5）。

---

## 🟢 2026-09-09 115/08 手工出勤表對照：假單未進系統＋半天算整天＋加班未確認（migration 120，**已套用正式庫**）

業主 9/8 提供 115/08 手工出勤表（正確）對照系統月統計（紅字）。查證結果三個根因＋一個算法差異：

| 根因 | 內容 | 處理 |
|------|------|------|
| ① 假單沒進系統 | 黃秀娟 5 天（特休 4＋喪假 1）、湯煜騰 2.5、林駿璋 1.25（1 天特休＋2h 事假）、黃律瑋 2（8/19、8/21 特休）、Hoàng 1、范文林 5.5（8/3～8/7＋8/19 上午）＝17.25 天被算成缺勤 | 以各員工身分走 `submit_leave_request` 送出 19 張、再以 Adam 身分 `approve_leave_request` 核准（reason 註明後台補登） |
| ② 月統計半天算 1 天 | `get_company_monthly_attendance.leave_days` 是 INTEGER 數「有假的日子」：宗元 1.5→2、邱順麟 1.0→2 | migration 120：leave_days／absent_days 改 double precision，整天 1、半天 0.5、時數假 hours/8，同日多張上限 1 |
| ③ 加班完全沒進系統 | 8 月加班單 0 筆；打卡顯示謝秉夆 6 天、范文林 6 天、鄭世福 21 天下班卡 20:40 左右，與老闆記的 3hr×6／6／21 完全吻合，只是主管沒按「確認加班」 | 以 Adam 身分呼叫 `confirm_daily_overtime` 33 筆各 180 分（late_close_auto／approved） |
| 算法差異：遲到 | 老闆算分鐘、從 08:00 一分不讓；系統 3 分鐘容忍（豐豪 5 天 08:01 → 系統 0）；黃秀娟 358 vs 197（她 8 天補登卡的遲到 202 分可能未被老闆計入）；邱順麟 399 vs 363−193 | **未改**，容忍分鐘與補登日是否計遲到待業主決定 |

另：`valid_leave_type` 沒有喪假 → 120 加 `bereavement`，前端 leave.js／common.js／audit.js／attendance_public／attendance_overview 標籤＋records.html 選項＋i18n zh/vi。黃秀娟 8/10 一筆「補下班」卻寫進上班卡 17:00 且無下班卡的補登紀錄已刪除，當日改記喪假。

### 修正後 8 月統計 vs 老闆表格
范文林 請假 8.5 ✓、宗元 1.5 ✓（8/27 下午無打卡 → 缺勤 0.5，老闆表格無此項）、黃秀娟 請假 5 缺勤 0 ✓、湯煜騰 3.5 ✓、林駿璋 1.25 ✓、黃律瑋 3 ✓、Hoàng 1 ✓、邱順麟 1 ✓；加班 6／6／21 筆各 3 小時 ✓。

### 假設（業主可改）
- 黃秀娟 8/10 記為喪假、8/17、8/18、8/19、8/28 記為特休（老闆只寫 4＋1，未指明哪天）
- 老闆「請假」欄一律記為事假（personal，扣薪）；若實為病假／特休請告知改
- 林駿璋 2h 記為 8/13 15:00–17:00 時數事假

### 驗證
- `tests/leave-numeric-bereavement.test.js` 23 項；`npm test` 17 套件全過；qa_check 0 FAIL 1 WARN（既有）；Hook 6 筆既有、RLS bypass 0
- 部署：`.codex/deploy_migration_120_single_transaction_*.sql`、備份 `.codex/production_rpc_backup_before_120_*.sql`；部署後 `valid_leave_type` 含 bereavement、回傳型別 leave_days/absent_days double precision、proacl 不變
- hr_audit_logs 53 筆（19 核准＋33 加班確認＋1 刪除）

---

## 🟢 2026-09-04 假日維護畫面＋2027 假日種子＋核准請假呼叫者驗證（migration 119，**已套用正式庫、已合併 main**）

業主指示：(5)「2027 年國定假日匯入，或做一個假日維護畫面，不必每年找我」→ 兩個都做；(6)「核准請假的 RPC 沒有驗證呼叫者身分」→ 修。

### 修法
- A. 匯入 116 年（2027）政府行政機關辦公日曆表 24 筆到大正（含 2/9、2/10 春節補假、3/1、4/6、4/30、10/11、12/24 補假與 12/31 的 2028 元旦補假）
- B. `upsert_company_holiday` / `delete_company_holiday`（has_company_access(…, true)）；admin.html 地點管理頁新增「📅 公司假日」卡片（年度選單、清單、新增／修改／刪除），common.js 全走 RPC
- C. `approve_leave_request` 新簽章 `(p_company_id, p_line_user_id, p_request_id, p_status, p_rejection_reason)`：管理員驗證、假單限同公司、approver_id 由呼叫者解析；保留 117 pending／重疊檢查；舊 4 參數簽章只回 `deprecated_signature`。`modules/leave.js` 改新簽章
- 附：`docs/RLS_REMEDIATION_PLAN.md` 補上 2026-09-04 直接讀寫盤點與分階段計畫（第 5 節）

### 驗證
- `tests/holiday-admin-approve-auth.test.js` 51 項；反向對照壞 leave.js／壞 migration 皆有失敗
- `npm test` 16 套件全過；`qa_check` 0 FAIL 1 WARN（既有）；Hook 6 筆既有、RLS bypass 0
- SQL 未在資料庫實跑（Hard Block）；部署腳本 `.codex/deploy_migration_119_single_transaction_*.sql`，備份 `.codex/production_rpc_backup_before_119_*.sql`

- **狀態：2026-09-04 業主授權「授權套用 migration 119 到正式庫」＋「授權合併 dev 到 main」後完成。**
- 部署證據：大正 2027 假日 24 筆；舊簽章 PostgREST 呼叫回 `deprecated_signature`；新簽章假身分回 `access_denied`；`upsert/delete_company_holiday` 假身分回「需要管理員權限」；新 approve 定義含 `has_company_access(p_line_user_id, p_company_id, true)`；四支 RPC proacl 為 anon/authenticated。
- main 合併：`af94f07..38cc29f`（今天全部前端改動：117 重複請假預檢、118 月統計缺工分／薪資頁假日排除／公開版假日 RPC、119 假日畫面與核准新簽章）。
- 備註：platform_admin 核准時 `approver_id` 為 NULL（與 104 嚴格擋法不一致），另案討論。

---

## 🔴→🟢 2026-09-04 公司假日納入計算＋缺時通知門檻＋月統計缺工分鐘（migration 118，**已套用正式庫**）

業主指示三件事：(1) 請假跨國定假日不能算天數，要把整年假期算進去；(2) 早退／遲到的人要顯示、隔天要通知補請假（未滿 7 小時）；(3) 統計表要顯示缺工時間（遲到、早退分鐘）。

### 根因
| 問題 | 根因 |
|------|------|
| 國定假日被算進請假天數與應出勤 | 正式庫 `holidays` 表 2026-04-15 已匯入 22 筆 2026 假日，但欄位 `date/name/type`、無 `company_id`、`unique(date)`；RLS 只給 authenticated，anon REST 讀到 `[]`（我一度誤判為空表）；`count_employee_workdays`（095）與 `get_company_monthly_attendance`（100）從未查假日 |
| 缺時稽核從未成功跑過 | migration 114 查 `holidays.company_id`／`holiday_date`（不存在的欄位）→ 每次 42703 → 被 `EXCEPTION WHEN OTHERS` 吞掉；`attendance_public.html` 同樣欄位錯（allSettled 靜默） |
| 缺時通知門檻 | 114/115 是 `missing_minutes > 0`，大正早退容忍 0 分 → 早退 1 分鐘就會發 LINE |
| 月統計無缺工時間 | RPC 只回 `late_days`／`early_leave_days` 次數 |

### 修法（migration 118）
- A. `holidays`：`date→holiday_date`、`name→holiday_name`、加 `company_id`，既有 22 筆指派給大正（本米為餐飲、假日營業，不套用），`unique(date)` 改 `(company_id, holiday_date)`；RLS 維持、不加 anon 政策，前端改走 `get_company_holidays` RPC
- B. 115 年（2026）假日 22 筆種子（與既有相同，ON CONFLICT 不重複；供新環境）
- C. `is_company_holiday()`；`count_employee_workdays`／`get_company_monthly_attendance` 的「無排班日」加假日排除（有排班則排班優先）；114 因欄位修正後自動生效
- D. `get_missing_work_hours_min_minutes()`（`system_settings.missing_work_hours_min_minutes`，預設 60，大正寫入 60）；`scan_missing_work_hours`／`preview_company_missing_work_hours` 改用門檻
- E. `get_company_monthly_missing_minutes()`：逐人逐日呼叫 `calculate_missing_work_hours` 加總遲到分鐘／早退分鐘／整日缺勤；打卡總覽月統計新增「遲到分／早退分／缺工分」三欄＋Excel 匯出
- 前端：`payroll.js` 應出勤排除假日（`loadCompanyHolidaySet`＋`computeEmployeeExpectedDays` 第 5 參數，星期改由日期字串推算不受瀏覽器時區影響）；`attendance_public.html` 假日改走 RPC

### 驗證
- `tests/holidays-missing-minutes.test.js` 65 項；反向對照：壞 payroll 掉 2、壞 migration 掉 2
- `npm test` 15 套件全過；`qa_check` 0 FAIL 1 WARN（既有）；Hook 6 筆既有、RLS bypass 0
- SQL 未在資料庫實跑（Hard Block），四個覆寫函式由 095/100/114/115 原文程式化抽出後只改一行，降低轉寫錯誤

### 部署
- 備份：`.codex/production_rpc_backup_before_118_*.sql`（4 函式＋holidays 表狀態）；腳本：`.codex/deploy_migration_118_single_transaction_*.sql`
- 部署後：打卡總覽按「🔍 掃描但不通知」看名單 → 確認後才開 LINE 提醒（開關仍關閉）
- **2027 年假日要再匯入一次**（目前無維護畫面，另案）
- **狀態：2026-09-04 業主授權「授權套用 migration 118 到正式庫」後單一交易套用完成。**
- 部署證據：`holidays` 欄位 `holiday_date/holiday_name/company_id`、`company_id IS NULL` 0 筆、大正 22 筆、`holidays_date_key` 已卸、`holidays_company_date_uidx` 建立；`count_employee_workdays(E820, 2/16~2/20)=0`、`(2026-02 整月)=14`、`(9/21~9/30)=6`；`calculate_missing_work_hours` 回 `covered_by_full_day_leave`／`complete`／`company_holiday`（不再例外）；`is_company_holiday(大正, 9/25)=true`、`(本米, 9/25)=false`；門檻 60；內部函式 proacl 無 anon；月統計 2026-02 全員 `expected_days=14`；`get_company_monthly_missing_minutes(2026-08)` 21 列（E820 遲到 16 次 358 分／早退 2 次 567 分）。
- 順帶發現：E005 黃秀梅、E006 黃璿如 8 月 21 個工作日整日無打卡（6 月起 0 筆），非免打卡設定 → 缺時稽核與缺工分鐘會把她們列為每日整日缺勤，開 LINE 提醒前要先決定是否改為免打卡。

---

## 🔴→🟢 2026-09-04 請假天數被正式庫殘留觸發器覆寫 ＋ 同一天可重複請假（migration 117，**已套用正式庫**）

業主反映兩點：(1) 連續請假跨六日，六日不應算天數；(2) 同一個人同一天可以請假兩次，沒有阻擋。

### 根因（正式庫實查，非推測）
| 問題 | 根因 | 證據 |
|------|------|------|
| 六日被算進天數、半天假存 1.0 | 正式庫存在 **repo 從未納管**的觸發器 `calculate_leave_days_trigger`（BEFORE INSERT OR UPDATE OF start_date, end_date → `NEW.days := end_date - start_date + 1`），每次 INSERT 都把 095/113 RPC 算好的工作日數覆寫回純日曆天 | `pg_trigger` 查得；`count_employee_workdays(E820, 9/3~9/7)` 在正式庫回 3，但假單存 5.0 |
| 同一天可重複請假 | `submit_leave_request`（113）、`approve_leave_request`（053）從未查既有假單；DB 無 UNIQUE/EXCLUDE；前端 `checkLeaveAvailability` 用 `.neq('employee_id', 自己)` 主動排除申請者 | E814 8/12 上午＋下午兩筆各 1.0；E809 8/21 特休＋事假兩筆 |

095 部署時（7/16）驗證只跑了 `count_employee_workdays()` 本身，沒驗 INSERT 後的 `days`，所以觸發器一直沒被發現。

### 受影響資料（2026-07-01 起 approved/pending，大正）
15 筆 days 錯：13 筆半天假存 1.0（應 0.5：E819×5、E815×3、E814×2、TA-004×4）、E821 8/14~8/21 存 8.0（應 6）、E820 9/3~9/7 存 5.0（應 3）。
另 2 組重疊：E814 8/12 上午＋下午（修正 days 後合計 1.0，可不退件）、E809 8/21 特休＋事假各 1.0（**需業主決定退哪一筆**）。

### 修法（migration 117 `117_leave_overlap_guard.sql`）
- A. `DROP TRIGGER calculate_leave_days_trigger` ＋ `DROP FUNCTION calculate_leave_days()`；之後 days 唯一來源＝RPC。
- B. `find_overlapping_leave(employee, start, end, exclude_id, statuses)` 內部函式（REVOKE anon）＋ `leave_overlap_message()`。
- C. `submit_leave_request` 9 參數版：送出前查同員工 pending/approved 日期交集 → 一律拒絕（**決策：同一天一律擋**，含上午＋下午、兩段時數假；業主要求）。`approve_leave_request`：只處理 pending；核准時同員工同區間已有 approved → 拒絕。
- D. 資料修正：2026-07-01 起 approved/pending 且 days 與現行規則不符者重算（RETURNING 留證據）。不動 2026-07-01 前（095 前本就日曆天、薪資已結）。
- 前端 `common.js` `submitLeave` 加自查重疊預檢（`findMyOverlappingLeave`，employee_id＋company_id 隔離），立即提示不必等 RPC。

### 驗證
- `tests/leave-overlap-guard.test.js` 49 項（純函式 8 案例、前端接線、migration 四段結構、資料修正範圍）；反向對照：壞 common.js 3 失敗、壞 migration 5 失敗。
- `npm test` 14 套件全過；`qa_check` 0 FAIL 1 WARN（既有 RLS）；Hook 多租戶警告 6 筆與 HEAD 相同、RLS bypass 0。
- SQL 未在資料庫實跑（正式庫 DDL 屬 Guardrails §1 Hard Block，本機無 Postgres），已逐段 review：RECORD 判斷用 `v_req.id IS NULL`、jsonb 用 `IS NOT NULL`。

### 部署
- 事前備份：`.codex/production_rpc_backup_before_117_*.sql`（5 函式＋3 觸發器定義）
- 單一交易腳本：`.codex/deploy_migration_117_single_transaction_*.sql`（含 SHA256）
- 部署後驗證：觸發器應為 0 列；`find_overlapping_leave` proacl 無 anon；重跑 D 段子查詢比對應 0 筆不符。
- **狀態：2026-09-04 業主授權「授權套用 migration 117 到正式庫」後，以 `.codex/deploy_migration_117_single_transaction_20260904_1500.sql` 單一交易套用完成。**
- 部署證據：D 段 RETURNING 15 筆（13 筆半天 1.0→0.5、E821 8.0→6.0、E820 5.0→3.0）；部署後驗證 `calculate_leave_days_trigger` 0 列、`calculate_leave_days()` 0 個、`find_overlapping_leave` proacl 只有 postgres/service_role、`submit_leave_request` 含 guard、`approve_leave_request` 含 pending 檢查、7/1 起 days 不符 0 筆、`find_overlapping_leave(E809, 8/21)` 實測回「同一天已有請假申請（08/21，全日，已核准），請勿重複送出」。
- E809 8/21 重疊那組：業主 2026-09-04 決定「退事假、保留特休」，已以 SQL 直接將事假單 `f69cfffc` 改為 rejected（rejection_reason 註明重複申請）並寫 hr_audit_logs；未發 LINE 通知員工。年終獎金評等不分假別（payroll.js:363/402），此選擇只影響 8 月薪資不扣一日薪。

### 順帶發現（未修，另案）
- `holidays` 表在正式庫是空表、欄位為 `date`/`name`、無 `company_id`；`migration 114` 與 `attendance_public.html` 用 `holiday_date`/`company_id` 查它 → 114 缺時稽核在正式庫每次都會例外被吞。公司假日概念目前不存在於系統。
- 月統計 RPC `leave_days` 型別 INTEGER，半天假算 1 整天；請假欄位四套口徑（月統計／public 月表／payroll／audit）。
- `payroll.js` 整月 attendance/schedules 查詢無 `.limit()`，Supabase 預設 1000 筆會靜默截斷（大正 8 月 359 筆，目前安全）。

---

## 🟢 2026-08-06 歷史缺卡回補：追蹤啟用前的 21 天缺下班卡

健康檢查盤點發現：6/1 起有 **22 天**有上班卡卻沒有下班卡，而 `attendance_anomalies` **完全沒有對應記錄**——缺卡追蹤卡片顯示「0 待處理」是假的安心。

### 根因

缺卡追蹤（migration 092 的 `scan_missing_checkouts()` ＋ 每日 01:10 排程）最早的記錄是 **2026-07-13**，且只掃「昨天起算 `p_days_back` 天內」。在那之前的缺卡從來沒有被建立過追蹤記錄，也就沒有人被提醒、沒有人補登，工時一律算 0，**直接少算薪資**。

套上 `scan_missing_checkouts()` 的同一組排除條件（停用員工／免打卡／公務機／當日有已核准請假）後，實際待處理是 **21 天**（06-03 黃秀娟因當日有核准請假被排除）。集中在 E820 黃秀娟 6 天、E815 邱順麟 4 天，其餘 11 人各 1~2 天。

順帶查證：那 11 筆「有補卡申請」的紀錄**全部是 `clock_in`**（早上 GPS 失敗轉待審後被核准），解釋的是早上為什麼有卡，不是傍晚為什麼沒卡。

### 為什麼不回補 `attendance_anomalies`

`run_daily_attendance_audit()` 的邏輯是：只要該表有 `pending` 列，每天 01:10 就會 **DM 每一位當事員工**（訊息明寫「未處理前每天都會提醒」）並發管理群組彙總。回補 6 月的資料等於讓 8 位員工**每天**收到兩個月前的提醒，直到有人處理完為止。

所以改成**純前端現算的管理員清單**：不寫入任何記錄、不觸發任何通知。

### 改動（`attendance_overview.html`，無 migration、無 DB 寫入）

新增「🗂️ 歷史缺卡（追蹤啟用前）」卡片：

- 範圍 `2026-06-01` ~ `2026-07-13`（追蹤啟用日），與現行缺卡追蹤**不重疊**
- 排除條件與 `scan_missing_checkouts()` 逐項對齊：`is_active=false`／`no_checkin`／`is_kiosk`／當日有已核准請假
- 依日期分組，每列一顆「補登下班」直接開代補打卡（已預設帶入 17:00）
- badge 顯示「N 天 · M 人未補」
- **自清**：補登後 `check_out_time` 不再是 null，該列下次載入自動消失，全部補完卡片自動隱藏

### 驗證

`tests/attendance-overview.test.js` 新增第 11 節共 16 項（全檔 88 → **104 項**）：四種排除條件各一題、badge 文字、依日期分組、補登按鈕帶入正確的 employeeId 與 date、兩張表的多租戶 filter、`lt(date, 2026-07-13)` 不與現行追蹤重疊、`not(check_in_time,is,)` ＋ `is(check_out_time,)`、全部補完後自動隱藏、無 company context 時隱藏。

qa_check 0 FAIL 1 WARN（WARN 為已知 RLS 項，數字未變）、npm test 三套件全過、inline script `node --check` 兩段通過、hook 仍為既有 6 筆無新增。

### 待處理

這 21 天需要**業主逐筆決定實際下班時間**再補登——系統不會替他猜。補完後這些日子的工時才會從 0 變成實際值。

---

## 🔴 2026-08-05 RLS 形同虛設：公開 anon key 可讀寫幾乎整個資料庫（**未修復**）

健康檢查盤點時查證正式庫 metadata 得出（**沒有撈任何一筆業務資料**，全部靠 `pg_class` / `pg_policy` / `information_schema` 判定）。

### 規模

| 指標 | 數字 |
|------|------|
| public schema 資料表總數 | 64 |
| **RLS 完全未開啟** | **12** |
| **有 `USING (true)` 且套用到 anon／PUBLIC 政策的表** | **50** |
| 這類全開政策條數 | 101 |

也就是 64 張表裡有 **62 張** 不是 RLS 沒開、就是有一條政策把門全開。

### 為什麼 `Block direct access` 沒有用

`attendance` / `employees` 上都有一條 `Block direct access USING (false)`，但同表另有 `允許查看考勤記錄 USING (true)`、`允許更新考勤記錄 USING (true)`，角色明確是 `anon, authenticated`。**PostgreSQL 的 permissive policy 是 OR 起來的**——只要有一條 `true` 就全開，`false` 那條完全擋不住。

### 確認受影響的資料

- `employees`：SELECT／UPDATE 對 anon 全開 → 所有公司的員工個資可讀可改
- `attendance`：同上 → 所有考勤可讀可改
- `payroll_records`：`payroll_select` / `payroll_update` 皆 `USING (true)` 且角色是 **PUBLIC** → 薪資可讀可改
- `overtime_requests`：**RLS 完全關閉、0 條政策**
- 另外 RLS 未開的還有 `attendance_backup`（考勤全量備份）、`companies`、`clients`、`field_work_logs`、`field_work_trips`、`lunch_order_details`、`binding_attempts`、`booking_settings`、`insurance_brackets` 等

table-level 權限方面，anon 對 `employees` / `attendance` / `payroll_records` / `overtime_requests` / `system_settings` 全都有 `SELECT,INSERT,UPDATE,DELETE`——唯一防線就是 RLS，而 RLS 是上面這個狀態。

anon key 本身寫在 `common.js` 裡，任何人打開網頁原始碼就看得到，這是 Supabase 的正常設計，前提是 RLS 有在做事。

### 為什麼一直沒修（不是疏忽，是有結構性原因）

前端是 **LIFF 認證、沒有 Supabase auth session**。收緊成 `auth.jwt() ->> 'sub'` 型政策會讓所有頁面直接壞掉——現有大量頁面是拿 anon key 直接 `sb.from(...)` 讀表的（包含 2026-08-05 新增的加班確認卡片，它能運作正是因為 `overtime_requests` 沒開 RLS）。

正解是**全面改走 SECURITY DEFINER RPC**，再把 `USING(true)` 政策撤掉。這是架構級工程，需單獨排期，不是一次 commit 能收的。

### 已做的：讓它至少會被喊出來

- `scripts/qa_check.sh` 新增第 8 項 RLS 靜態檢查：新 migration 若又寫出 `USING(true)` 政策、或建表後沒 `ENABLE ROW LEVEL SECURITY`，會出 WARN
- 新增 `scripts/rls_audit.sh`：連線正式庫列出「RLS 未開的表」「全開政策」「RLS 開但 0 政策（走 RPC 的預期設計）」「anon 的 table 權限」四段，只讀 metadata

---

## 🔴→🟢 2026-08-05 薪資彙總報表加班基準錯誤（每次多算 30 分鐘）＋正常工時壓 17:00

業主確認實際規則：「**下班的計算薪水時間還是在 5 點，沒有多計算薪資；但是加班的人不能壓在 5 點。實際上 17:30–20:30 加班三個小時，17:00–17:30 算是休息時間**」。

對照程式後發現**加班時數算錯**：基準用 17:00 而非 17:30，`(outMin - 17*60)/60`，**每一次加班都多算 30 分鐘**。

### 2026-06 實測影響（正式庫真實資料）

| 員工 | 加班次數 | 舊值 | 新值 | 差 |
|------|---------|------|------|-----|
| 鄭世福 E824 | 21 次 | 76.8h | **66.3h** | −10.5h |
| 范文林 E814 | 12 次 | 43.9h | **37.9h** | −6.0h |

改後每次平均加班 **3.16 小時**，與業主手工表註記的「加班 3hr×N 次」吻合——這是規則正確的佐證。加班次數不變（門檻仍是 18:00，仍與手工表的 21 次／12 次一致）。

### 改動（`modules/audit.js`，純前端）

| 項目 | 舊 | 新 |
|------|-----|-----|
| 加班基準 | 17:00 寫死 | `OT_START_MIN = SHIFT_END_MIN + 30` |
| 班表時間 | 上班 08:00 寫死、無下班 | 讀 `default_work_start` / `default_work_end`，fallback 08:00 / 17:00 |
| 午休 | 依賴 DB 已扣 | 另讀 `lunch_break_start` / `lunch_break_end`（本米未設定→不扣）|
| 「總工時」欄 | `total_work_hours` 一欄 | 拆兩欄：**正常工時(至17:00)** 供計薪、**實際工時(打卡)** 供對照 |

報表由 16 欄增為 17 欄。cache-busting 版本號 `20260805-payrollsummary` → `20260805-otbase1730`（`modules/index.js` 與 `admin.html` 同步）。

### 驗證

把 `modules/audit.js` 第 59–164 行**原樣抽出**在 node 跑 2026-06 正式庫真實資料（attendance 381 筆／leave 13 筆／overtime 0 筆，與交付當時同一份），21 位員工全部產出：

- 欄位數 17，標題與程式一致
- 蔡朝文 18 天正常工時 143.1h → 7.95h/天，符合 08:00–17:00 扣午休 1 小時 = 8h
- 全公司「實際 − 正常」合計 156.0h，其中 104.2h 落在加班推估欄、51.8h 是 17:00–18:00 之間的零星晚打卡（依業主規則屬休息時間，不計薪也不算加班）

qa_check ALL PASS、npm test 52/52、`node --check` 兩個模組通過、hook 仍為既有 6 筆。

### 未做

「加班推估」不會排除**定位範圍外**的下班卡——湯煜騰 07-28 在工廠外 18.1km 打 18:18，按規則會被算成加班 0.8h。目前只在打卡總覽呈現距離讓業主自行判斷，**刻意不自動排除**（沿用「不替業主決定」的原則，同遲到兩欄的處理）。

---

## 🟢 2026-08-05 下班定位距離呈現於打卡總覽（純前端，三選一第三案）

「上下班 GPS 規格不一致」三選一的**第三案落地**：不擋人，但把下班的真實距離攤在業主眼前。前兩案的處置分別是「下班不驗範圍」（維持現狀）與「下班取消精度門檻」（今日稍早已上線），本案補上唯一缺的一塊——**看得到**。

### 為什麼是「呈現」而不是「擋」

下班真正的作弊型態是**早退後在家補打下班卡多賺工時**，對應的把關是距離而非精度。但直接擋會重蹈精度門檻的覆轍：擋到的是定位不準的誠實員工。座標一直都寫在 `attendance.checkout_latitude/longitude`，過去只是**沒有任何介面呈現**——所以本案不動任何驗證邏輯，只做呈現。

### 改動（`attendance_overview.html`，無 migration、無 DB 寫入）

| 位置 | 內容 |
|------|------|
| 每日表格「下班」欄 | 顯示距最近打卡地點的距離；超出半徑套 `.loc-hint.out-range` 標紅為「⚠️範圍外 1.2km」，範圍內顯示「📍工廠 120m」，`title` 帶完整說明 |
| 新卡片「下班定位範圍外」 | 預設收合，badge 顯示「當日 N 筆 · 近 30 天 M 筆」，展開列出日期／員工／下班時間／距離／該地點半徑 |
| `loadCheckoutDistances()` | 一次查 30 天，同時餵表格（僅選定日期）與卡片（整個窗期） |

距離用 `common.js` 既有的 `calculateDistance`，地點與半徑讀 `system_settings.office_locations`，半徑 fallback 100m **與 `quick_check_in` 的 `COALESCE(radius, 100)` 對齊**。

**為什麼卡片要看 30 天**：實測正式庫 4 個月 746 筆有座標的下班卡，只有 6 筆範圍外——只看單日的話業主幾乎永遠遇不到，功能等於沒做。

### 驗證（正式庫真實資料）

無法在瀏覽器實測，改用**把上線程式碼從 HTML 抽出來在 node 跑**（不是另抄一份，驗的是真的會上線的那段）：

- **距離公式對帳**：400 筆真實座標，JS 版與 SQL 版 haversine（`quick_check_in` 內同一條公式）最大差異 **0.005 公尺**，不一致 0 筆
- **端對端模擬**：餵 2026-07-07~08-05 共 342 筆真實資料，查詢送出的 filter 確認為 `eq employees.company_id`（多租戶隔離成立），卡片 badge 產出「近 30 天 2 筆」，內容為湯煜騰 07/28 18.1km（下班 18:18）與 07/13 11.6km
- **邊界**：無打卡地點設定→不顯示；座標 null/undefined/空字串→不顯示；座標為字串→正確轉數字；radius 未設定→fallback 100m
- **30 天窗期**：跨月、跨年、閏年、美國 DST 週共 8 個日期，span 皆為 29 天

qa_check ALL PASS、npm test 52/52、inline script `node --check` 兩段皆通過、多租戶 hook 仍為既有 6 筆無新增。

### 修掉的兩個陷阱（開發中發現）

1. `getTaiwanDate()` 收的是「距今天幾天」的**數字**不是 Date，一開始傳 Date 進去會得到 NaN
2. `Number(null)` 與 `Number('')` 都是 **0**，`Number.isFinite` 擋不掉——缺座標的列會被當成 (0,0) 算出一萬多公里的假「範圍外」。已加 `isUsableCoord()` 先擋 null/undefined/空字串

### 已知限制

- **沒有座標的下班卡無從計算**：全庫 854 筆下班卡有 108 筆（12.6%）沒有座標，來源是管理員代補與公務機打卡，這些不會出現在卡片裡
- **範圍外 ≠ 作弊**：湯煜騰 E822 三筆全是 11~18km，但下班時間 17:50/18:18 且工時 8.85h，比較像外務結束後在外地打卡而非早退；卡片只呈現數字，不下判斷
- 上班卡不列入——上班本來就擋範圍，能寫進 attendance 的必然在範圍內

---

## 🟢 2026-08-05 隔天主管確認加班（migration 108，**已套用正式庫**）

業主 2026-08-05 決定：加班改為**隔天由主管逐筆確認**，只有確認過的才計薪。原本薪資彙總的加班完全由打卡時間推估，沒有任何人把關。

### 開工前的發現：這個功能其實已經蓋好一半

`migration 072_late_close_overtime_approval` 的目標寫得跟業主的要求幾乎一樣（自動建立待核認加班、主管核認可全額／部分／不認列、薪資只吃核認後時數），而且**整條管線都在**：

| 元件 | 狀態 |
|------|------|
| `overtime_requests` 的 `late_close_auto` 來源欄位 | ✅ 072 已建 |
| 主管核認 UI（`modules/schedules.js:567` 起，有「系統自動」標籤、班表下班／實際下班／超時分鐘對照） | ✅ 已存在 |
| `approve_overtime_request` / `reject_overtime_request` | ✅ 已存在（101/102 再補呼叫者驗證） |
| 薪資彙總「加班時數(已核准)」讀 `overtime_requests` status=approved（不分 source_type） | ✅ 已存在 |
| **產生待核認記錄** | ❌ **缺這一環** |

`sync_late_close_overtime_request()` 是 RPC 不是 trigger，而且**前端從頭到尾沒有任何一處呼叫它**（全庫 grep 只有 `get_pending_overtime_requests` 有被呼叫）。所以從來沒有任何 `late_close_auto` 記錄被建立，核認清單永遠是空的——**2026-06 全月 0 筆核准、1 筆駁回就是這個原因**，不是主管不批。

### 為什麼不直接把 072 的 sync 接上去

072 的算法是 `late_minutes = 實際下班 − 班表下班(17:00)`，**沒有 18:00 門檻，也沒有扣 17:00–17:30 的休息時間**。直接接上，17:0x 正常收工的人會全部湧進待審清單（handover #78 已實測：以 17:00 為基準全公司會多出 1~9 小時的假加班）。業主規則是門檻 18:00、從 17:30 起算。

### 改動

| 檔案 | 內容 |
|------|------|
| `migrations/108_daily_overtime_confirm.sql`（新增） | `confirm_daily_overtime()` SECURITY DEFINER RPC：驗 admin/manager、驗目標員工同公司、該日必須有已完成下班打卡、confirm→approved／reject→rejected、員工自送的 manual 申請優先不覆蓋、依 072 的 `idx_ot_late_close_attendance_unique` 冪等 |
| `attendance_overview.html` | 新卡片「⏱️ 加班確認」：列出近 14 天未確認且下班 ≥18:00 的日子，每列可調整分鐘數後按「確認加班」／「不算加班」；badge 顯示「昨天 N 筆 · 待確認 M 筆」 |
| `modules/audit.js` | **不用改**——「加班時數(已核准)」本來就讀 `overtime_requests` status=approved 不分來源，確認過的會自動流進去 |

清單只看到**昨天**為止（今天還沒過完，不該叫主管確認今天），但回看 14 天，主管漏看幾天也不會掉件。

### 驗證

把 inline script 原樣載入 vm sandbox 執行，餵可鏈式呼叫的 supabase 替身（會記錄整條 filter 鏈），本次新增 33 項、全檔累計 91 項全通：

- **候選判定**：20:30 與 18:18 列入、17:05 不列入（門檻 18:00）；推估分鐘 180 / 48（從 17:30 起算）；`default_work_end` 改 18:00 時起算跟著變 18:30
- **不重複列出**：已確認過的（late_close_auto 任何狀態）、員工自送的 manual pending/approved 都排除；已確認者仍出現在「已核准加班」區塊
- **多租戶**：`attendance` 與 `overtime_requests` 兩張表的查詢都確認帶 `eq(employees.company_id, ...)`；無 company context 時不查詢
- **窗期**：只查到昨天（`lte(date, 2026-08-05)`）、回看 14 天（`gte(date, 2026-07-23)`）
- **送出防呆**：0 分鐘與 >720 分鐘都擋下且不送 RPC；合法值送出的 RPC 參數逐項比對；按取消不送出

qa_check ALL PASS、npm test 52/52、inline script `node --check` 兩段皆通過、多租戶 hook 仍為既有 6 筆無新增。

### 走查時補掉的兩個洞

1. **索引錯位會對錯人下確認**：原本按鈕帶的是陣列索引，但確認完會非同步重載清單、該列消失、後面的索引整個往前移——這時按第二列會送出**別人**的確認。已改為以 `employeeId|date` 為識別，找不到該列時明確提示「清單已更新，請重新確認一次」而不是靜靜沒反應
2. **重載空窗**：原本一進 `loadOvertimeConfirm()` 就把清單清空，主管確認完第一列馬上按第二列會撲空。改為先收在區域變數、資料到齊才換掉畫面上那份

### 正式庫實測（2026-08-05，migration 108 已套用）

前置確認：072 的 12 個欄位全部存在（`information_schema.columns` count = 12），確認 072 已部署。
函式建立後查 `pg_proc`：`prosecdef = true`，`proacl` 含 `anon=X` 與 `authenticated=X`，GRANT 未掉。

**防護路徑 8 項全過，且跑完 `overtime_requests` 仍為 2 筆（零意外寫入）**：

| # | 情境 | 回傳 |
|---|------|------|
| 1 | 一般員工（role=user）呼叫 | 需要管理員權限 |
| 2 | 空 line_user_id | 未提供身份驗證資訊 |
| 3 | decision 傳 'maybe' | invalid_decision |
| 4 | 未來日期 2099-01-01 | ot_date_in_future |
| 5 | confirm 但 0 分鐘 | minutes_not_positive |
| 6 | confirm 但 800 分鐘 | minutes_too_large |
| 7 | 用本米的 employee_id（跨公司） | 找不到員工（或不屬於本公司） |
| 8 | 2020-01-01（該日無下班卡） | no_checkout_record |

**寫入路徑 3 項全過**（對象：鄭世福 E824 2026-08-04，下班 20:39）：

- **建立**：confirm 189 分 → success、hours 3.15；DB 實際欄位 status=approved、source_type=late_close_auto、hours/approved_hours/final_hours 皆 3.15、late_close_minutes=189、scheduled_end_time=17:00、approval_reason_category=daily_confirm、reason「主管確認加班（Adam）」、approver_id 有值、attendance_id 正確連到那筆出勤
- **冪等**：同一筆再 confirm 180 分 → `updated_existing: true`，late_close_auto 仍只有 **1 列**、時數更新為 3.00（沒有長出第二筆）
- **改判**：同一筆 reject → status=rejected、final_hours=0、rejection_reason 記錄備註

**測試資料已清除**：DELETE 該列後 `overtime_requests` 回到 2 筆、late_close_auto 0 筆、該筆 attendance 完好未受影響。

⚠️ 未在正式庫實測的分支：`manual_request_exists`（員工自送 pending/approved 申請時跳過）。現有 2 筆 manual 都是 rejected，觸發不到；該段是 072 同款寫法，且前端測試已涵蓋排除邏輯。

### 一併處理：薪資計算頁也吃確認過的加班

業主指示「要一併吃」。`modules/payroll.js` 兩處 otMap（L184、L828）的 `late_close_auto` 排除已拿掉，改為不分來源加總。

- 安全性：查詢本來就 filter `status='approved'`，pending 與 rejected 不會進來；otMap 是 `calcEmployeePayroll` 加班時數的**唯一**來源，本頁沒有另一條從 attendance 推估的路，不會重複計算
- 追溯影響：查證正式庫 `overtime_requests` 全庫只有 2 筆、皆為 manual + rejected，**沒有任何 late_close_auto 資料**，所以這次改動對歷史薪資數字**零影響**
- 驗證：把兩處 otMap 區塊原樣抽出在 node 跑，餵四種來源資料，兩處各 3 項共 6 項全通

### 未完成 / 待決定

- 確認動作沒有 LINE 通知，主管需自己進打卡總覽看
- 072 的 `sync_late_close_overtime_request()` 仍是孤兒（沒人呼叫），維持原樣。日後若要恢復「員工打卡即產生待審」，必須先補上 18:00 門檻與 17:00–17:30 休息時間，否則會湧入大量假加班

---

## 🟢 2026-08-05 下班定位點統計（近 90 天分群，純前端）

上一節的卡片回答的是「**有沒有**範圍外」，這一節回答「**是不是同一個地方**」。單次落在工廠外可能是外務、送貨、臨時狀況；同一個座標反覆出現才代表有固定模式（例如每天都在住家附近打下班卡）。這個判斷靠翻清單看不出來，必須把座標分群。

### 改動（`attendance_overview.html`，無 migration、無 DB 寫入）

| 位置 | 內容 |
|------|------|
| 「下班定位查核」卡片 | 近 30 天無異常時**不再整張隱藏**，改顯示灰色空狀態＋「近 30 天無異常」badge |
| 「📊 定位點統計（近 90 天）」按鈕 | 點了才查，**刻意不進 30 秒自動刷新**——90 天資料量是 30 天的三倍 |
| `clusterPoints()` | 貪婪分群，100m 內視為同一地點；群心用累進平均 |
| `renderCheckoutClusters()` | 重複出現的地點排前面並標紅（「地點 A · 重複 3 次」），單次出現為灰色；列出人員、每次的日期時間、群心座標與群內最大偏移 |

**為什麼空狀態要保留卡片**：範圍外事件很稀疏（4 個月 6 筆），30 天內常常剛好是空的。若沿用原本「沒有異常就整張隱藏」，90 天統計的按鈕會**沒有地方按**，功能等於藏起來。

**為什麼是 90 天**：分群要看得出「重複」，窗期太短每個點都會是單次，分群本身就沒有意義。

### 驗證

同樣把 inline script **原樣載入 vm sandbox 執行**（只補 DOM／supabase 替身，`calculateDistance`／`escapeHTML` 直接從 `common.js` 取真本），44 項全通：分群邊界（3 群大小 [3,2,1]、群心落在成員之間、單點群 spread=0、空輸入）、渲染輸出（重複次數標示、排序、同群同一人不重複列名、XSS 逃逸）、90 天窗期跨月／跨年／閏年／DST 共 6 個日期 span 皆為 89、`fmtDistance` 邊界（999.5 不顯示成 1000m）。

**反向對照**：把下述兩個修正撤掉後重跑同一份測試，44 通過掉到 41，失敗的正是對應的三題——確認測試擋的是真的行為，不是空轉。

qa_check ALL PASS、npm test 52/52、inline script `node --check` 兩段皆通過、多租戶 hook 仍為既有 6 筆無新增。

### 走查時補掉的四個洞

1. **空狀態殘留舊清單**：空狀態只把明細 `display:none` 沒清 `innerHTML`，而標題列仍可點——從有異常的日期切到無異常的日期後點開，會看到**上一個窗期的舊資料**配著「無異常」badge。已補 `innerHTML = ''`
2. **換日期後 90 天快取不失效**：`clusterLoaded` 一旦為 true 就不再重查，但窗期是以「選定日期」往回推的，換日期等於換窗期。已在 `onDailyDateChange()` 重置，面板展開中則立即重查。**刻意不掛在 `loadDailyData()`**——後者每 30 秒自動刷新會呼叫，掛上去就變成每 30 秒重抓 90 天，正是要避免的
3. **`loadCheckoutClusters()` 缺 `currentCompanyId` 守衛**：與 `loadCheckoutDistances()` 不一致，補上後不會送出 `company_id` 為 null 的查詢
4. **`spread` 標示不誠實**：原本記的是「加入當下對**當時**群心的距離」，但群心會隨後續加入而移動，與畫面上顯示的最終座標對不起來。改為分群結束後對最終群心重算

### 已知限制

- 分群門檻 100m 是固定值，未隨地點半徑調整
- 群標籤用 A~Z 循環，超過 26 群會重複字母（實測 4 個月只有 6 筆範圍外，不會觸及）
- `limit(3000)`：90 天實際約 600 筆有座標的下班卡，遠低於上限；掃描筆數有顯示在面板抬頭，真的被截斷業主看得出來

---

## 🟢 2026-08-05 下班打卡取消 GPS 精度門檻（純前端）

107 上線當天下午 17:02:38 就出現反例：**E820 黃秀娟的下班卡因 GPS 精度 2000m 轉待審**，attendance 下班欄空白。她早上的上班卡（超範圍 888m）已被核准、當天有 attendance 列，所以她卡的不是 107 修的 `no_open_check_in_record`，而是前端 `checkin.html` 的 500m 精度門檻——**那道檢查跑在呼叫 `quick_check_in` 之前**。

### 為什麼拿掉精度門檻不降低防弊能力

**精度 ≠ 位置。**「精度 2000m」是手機自評的誤差範圍，不是人離公司 2000m：

| 情境 | 精度 | 500m 門檻 |
|------|------|----------|
| 人在工廠、iPhone 關了精確位置 | 2000m | ❌ 擋下 |
| 人在家、GPS 訊號良好 | 10m | ✅ 暢通 |

這道門檻擋的是「定位不準的誠實員工」，放過的是「在錯的地方的人」。下班真正該把關的是**距離**（作弊法是早退後在家補打下班卡多賺工時），而下班**本來就完全不驗打卡範圍**（`quick_check_in` 下班分支提前 RETURN）——所以該漏洞今天就已經是開的，精度門檻一分忙也沒幫上。拿掉它，防弊能力不變（本來就是 0），只是不再懲罰 E820 這類人。

### 改動

`checkin.html` 兩個拍照流程的精度判斷都加上 `currentCheckInType === 'in' &&`，並把後續的 `submitLowAccuracyReviewRequest` 參數由三元式改為寫死 `'check_in'`（該分支已不可能是下班）。**上班規格完全不變**，`gps_relaxed` 旗標（23 人中 3 人已開）行為也不變。

查證 `submitOutsideRangeReviewIfAllowed` 對下班本來就走不到：`canSubmitOutsideRangeReview` 要求 `rpcData.error === 'outside_allowed_location'`，而下班分支永遠不回這個錯。**改完後下班完全不會被送待審。**

### 下班打卡現行規格（改後）

| 檢查 | 下班 |
|------|------|
| 拍照上傳 | ✅ 要 |
| 取得 GPS（拒絕授權／抓不到）| ✅ **仍然擋** |
| 精度過於精確（模擬定位偵測，門檻 0）| ✅ 要（實務不觸發）|
| **精度 > 500m** | ❌ **本次取消** |
| 找不到當天上班記錄 | ⚠️ 107 已放寬 |
| 超過下班截止（17:00＋8h＝01:00）| ✅ 要 |
| 今天已打過下班 | ✅ 要 |
| 打卡範圍／距離 | ❌ 本來就不驗 |

### 驗證

無法在瀏覽器實測，依 CLAUDE.md 用 code review ＋ logic walkthrough 替代，6 情境全通：下班精度 2000m 放行／上班精度 2000m 仍待審／下班拒絕 GPS 授權仍擋／早上待審＋下午下班（疊加 107）成功／`gps_relaxed` 三人無副作用／下班超過 01:00 仍擋。`node --check` inline script PASS、qa_check ALL PASS、npm test 52/52、hook 無新警告。

### 未做（業主待決）

真正對應下班作弊的把關是「**記錄距離並在打卡總覽標紅範圍外**」——不擋人但業主看得到。真實座標本來就存在 `checkout_latitude/longitude`，只是沒有任何介面呈現。這就是 2026-08-04 那則「上下班 GPS 規格不一致」三選一的第三案，業主仍未決定。

另：`refineGpsIfNeeded` 未動——精度不足時下班仍會等最多 15 秒嘗試取得更好座標（`GPS_REFINEMENT_TIMEOUT_MS`）。保留是因為那個座標是下班唯一的稽核訊號，且頁面載入時已在背景先跑（`startBackgroundGpsRefinement`），多數情況不會真的等滿。若業主嫌慢可再拿掉。

---

## 🔴→🟢 2026-08-05 上班卡待審時下班卡被擋（migration 107）＋送待審通知主管

業主問「下班應該是沒問題的吧，因為沒有設定 GPS 範圍」。範圍確實不驗（`quick_check_in` 下班分支在 L262 就 `RETURN`，範圍比對寫在 L272-299，執行流程走不到），**但下班還有別的關卡，而且其中一道就是 E815 缺下班卡的真正原因**。

### 根因：早上的卡卡在待審，傍晚下班就打不進去

1. GPS 失敗（精度 >500m 或超出範圍）時 `checkin.html` **不寫 attendance**，只送一筆 `makeup_punch_requests` 待審，員工看到「✅ 已送出待審核」
2. 當天沒有 attendance 列 → 傍晚打下班卡，`quick_check_in` 走到 `ELSIF p_action = 'check_out'` 發現 `v_existing.id IS NULL` → 回 `no_open_check_in_record`
3. 員工打不了，隔天說「系統有問題」

**資料 100% 吻合，E815 九天 GPS 待審無一例外：**

| 日期 | 核准延遲 | 當天下班卡 |
|------|---------|-----------|
| 06-09 | 13 分鐘 | ✅ 17:09 |
| 06-10 | 13 分鐘 | ✅ 17:05 |
| 07-03 | 主管 17:18 核准 | ✅ **17:19（核准後 1 分鐘）** |
| 06-26 | 153h | ❌ 缺 |
| 06-24 | 201h | ❌ 缺 |
| 06-17 | 369h | ❌ 缺 |
| 06-16 | 393h | ❌ 缺 |

當天批得到就打得到，隔夜才批就缺卡。07-03 是決定性證據。

### 下班會被擋的五個地方（本次查證釐清）

| 關卡 | 位置 | 狀態 |
|------|------|------|
| 找不到當天上班記錄 `no_open_check_in_record` | `quick_check_in` L151-153 | 🔴 主因 → **107 已修** |
| GPS 精度 >500m 轉待審 | `checkin.html` L844-846（上下班共用）| ⚠️ 仍在，E815 6/4 中過 |
| 超過下班截止 `checkout_time_expired` | `quick_check_in` | ✅ 已放寬到 01:00 |
| 今天已打過下班 `already_checked_out_today` | `quick_check_in` L74 | ✅ 正常防呆 |
| 打卡範圍 `outside_allowed_location` | L292-297 | ✅ 下班走不到 |

附帶查證：`kiosk_check_in`（公務機打卡）不驗 GPS 精度（0 處）、不驗範圍（0 處）、不會回 `no_open_check_in_record`，直接 `INSERT INTO attendance`——E815 07-01 就是靠這個脫困的。

### migration 107 修正內容

`check_out` 分支：當天沒有 attendance 列時，**若該員工當天確實有 pending／approved 的「上班」補卡申請**，先建立當日空白列再讓下班寫入。之後主管核准上班卡，`approve_makeup_request` 的 `ON CONFLICT (employee_id, date) DO UPDATE` 會把 `check_in_time` 填回同一列，`trg_calc_work_hours` 重算工時。

**刻意不做**：沒有任何上班申請的人仍然擋著（避免幽靈下班卡）；昨天的待審上班卡不處理（下班截止已放寬到 01:00，窗口極窄）。

### checkin.html：送待審時通知主管

`submitGpsReviewRequest()` 原本**完全沒有呼叫 `sendAdminNotify`**——這是待審件躺 6~16 天的根因（handover #75 已查出，當時 Spec Lock 2 刻意先不修、等資料）。本次補上，fire-and-forget 不 await（`sendAdminNotify` 內部自帶 try/catch）。

### 正式庫實測（2026-08-05，測試資料事後全清、四項計數歸零）

用業主 admin 帳號（Adam，當天 0 出勤列 / 0 補卡申請）：

| # | 步驟 | 結果 |
|---|------|------|
| 1 | 套用 107 **前**呼叫 `check_out` | ✅ `no_open_check_in_record`（基準）|
| 2 | 套用 107 | ✅ `v_has_pending_checkin` 已在函式內，`anon` EXECUTE 權限未掉 |
| 3 | 無待審申請時呼叫 `check_out` | ✅ **仍擋**——沒開出幽靈下班卡的洞 |
| 4 | 建立 pending 上班補卡（08:00）| ✅ 仍無 attendance 列，重現 E815 處境 |
| 5 | 再呼叫 `check_out` | ✅ `success:true`，建立 `check_in=null` / 下班 14:30:37 / 工時 0.00 的列 |
| 6 | 核准上班補卡 | ✅ 上班 08:00 填回**同一列**，工時 **5.51**（6.51 扣午休 1 小時）|
| 7 | 清空 | ✅ Adam 出勤列 0、殘留測試申請 0、缺卡追蹤 0，未波及 E815 |

qa_check ALL PASS、npm test 52/52、`node --check` checkin.html inline script 通過、hook 警告與改動前逐筆比對仍為既有 6 筆無新增。

> ⚠️ **操作鐵則（本次踩到）**：Windows PowerShell 5.1 的 `Get-Content -Raw` **預設用 ANSI（Big5）解碼**，讀含中文註解的 UTF-8 migration 會吞掉換行（本次吞了 40 個），造成 PG 回報的行號與檔案對不上的假語法錯誤。必須用 `-Encoding UTF8`，或 `[System.IO.File]::ReadAllText(path, [System.Text.Encoding]::UTF8)`。

### 未做

`attendance_anomalies` 沒有 `missing_checkin` 類型，「只有下班卡」的日子不會被稽核標記。但 107 的放行條件保證那天一定有一筆待審申請躺在審核清單，加上本次補的 `sendAdminNotify`，不會無聲遺失。

---

## 🔴→🟢 2026-08-05 補打卡只驗日期不驗時間（migration 106）＋E815 打卡稽核

業主圈出畫面問「為什麼今天早上就能補今天 8/5 的下班紀錄」。

**根因：`submit_makeup_punch`（097/098）只驗日期三項（不得為空／不得未來／7 天窗口），`punch_time` 完全不驗；`records.html initMpDate()` 日期欄預設今天。**

E815 邱順麟 08-05 08:22 打完上班卡後，日期欄不用動就是 08-05，選「下班 17:00」→ 系統判定「08-05 不是未來日期」→ 通過，主管 09:49 核准，`approve_makeup_request` 立刻寫入 attendance → **人還在上班，工時 7.62h 就記完了**。更糟的是當天真的 17:00 打卡時 `quick_check_in` 會回 `already_checked_out_today`，**他反而打不了卡，隔天又會說系統有問題**。從理由「[忘記打卡] 應該是有打」的過去式語氣與 8/4 缺下班卡研判，他真正想補的是 8/4。

同一個缺陷造成的第二類壞資料：**下班時間填成上午**。E815 07-23 補「下班 05:00」（應為 17:00），上班 08:18 → `total_work_hours` **0.00h**，整天工時歸零。全庫同型 2 筆，皆為 05:00（另一筆是 2026-04-07 admin 測試資料）。

### migration 106 修正內容

| 檢查項目 | 修正前 | 修正後 |
|---------|-------|--------|
| 當天補卡時間不得晚於現在 | ❌ 無 | ✅ `punch_time_in_future` |
| 下班不得早於當日上班 | ❌ 無 | ✅ `checkout_before_checkin` |
| 上班不得晚於當日下班 | ❌ 無 | ✅ `checkin_after_checkout` |

`submit_makeup_punch`（員工自助）與 `admin_makeup_punch`（管理員代補）兩支都加。管理員「不限回溯日期」的政策不變。
前端 `common.js submitMakeupPunch()` 加同樣的未來時間即時提示，新增 `getTaiwanTimeHM()` helper（用 `hourCycle: 'h23'`，部分 WebKit 用 `hour12: false` 會把午夜輸出成 `24:xx` 導致字串比大小失效）。

**安全性查證：正式庫無跨夜班員工（`fixed_shift_end <= fixed_shift_start` 共 0 人），故「下班早於上班」不會誤擋正常班別。**

### 正式庫實測（2026-08-05，測試資料事後清空、殘留 0 筆）

| # | 案例 | 結果 |
|---|------|------|
| 1 | 員工補當天 17:00（現在 10:31）| ✅ 擋 `punch_time_in_future` |
| 2 | 員工補當天下班 07:00（上班 08:22）| ✅ 擋 `checkout_before_checkin` |
| 3 | 員工補當天下班 09:00（合理）| ✅ `success: true`（未回歸）|
| 4 | 員工補 07-28（超出 7 天窗口）| ✅ 擋，窗口驗證未回歸 |
| 5 | 管理員補當天 23:00 | ✅ 擋 |
| 6 | 管理員重現 7/23 誤填 05:00 | ✅ 擋 |

`proacl` 確認 anon／authenticated EXECUTE 未因 `CREATE OR REPLACE` 掉失。

### 資料處置（業主授權）

8/5 的假下班卡已撤銷：attendance `check_out_time`／`check_out_location`／`total_work_hours` 清空，補卡申請 `cfa8af15` 改 `rejected` 並記明原因。他當天可正常打下班卡。

**未處理（待業主決定）**：7/23 的 05:00（工時 0.00h 未更正）、8/4 缺下班卡（仍 pending）。

### E815 邱順麟 打卡稽核

完整紀錄見 **`docs/E815_PUNCH_AUDIT.md`**。重點：6/1–8/5 共 46 個工作日，缺下班卡 5 天（11%）；補卡 15 筆中**只有 3 筆是他主動申請**，其餘 11 筆是 GPS 失敗被系統自動轉待審、1 筆管理員代補。他抱怨的是下班，但**上班卡問題（11 天定位異常）遠多於下班卡**。

他與 E818／E820 的定位問題不同型：那兩位誤差 900–1200m（關閉精確位置），**E815 精度正常但距離固定超出約 369–405m**，屬打卡半徑／座標問題。大正目前只剩「工廠」一個地點、半徑 600m，仍固定超出約 400m → **需實地量測調整座標或半徑，否則他的上班卡會持續進待審**。

### 未做

主管核准介面沒有異常提示——05:00 下班、17:00 未來時間兩筆都被一鍵核准。建議審核清單對異常時間標紅。

---

## 🔴→🟢 2026-08-04 「有打卡但系統說沒打卡」根因調查＋打卡失敗記錄（migration 105）

業主回報「很多員工說有打卡，隔天系統說沒打卡」。查正式庫近 120 天大正資料：

| 補卡來源 | 筆數 |
|---------|------|
| GPS 精確度不足自動轉待審 | 70 |
| GPS 超出範圍自動轉待審 | 43 |
| 員工真的忘記打卡才申請 | 21 |

**84% 的「補卡」其實是有打卡但沒進系統**：GPS 失敗時不寫 attendance，只送待審申請，員工看到「✅ 已送出待審核」以為打好了；主管核准平均要 53–75 小時（最長 504 小時＝21 天），這期間打卡總覽與缺卡稽核都算他沒打卡。

`checkin.html` 送出待審時**沒有呼叫 `sendAdminNotify`**，主管不會收到通知，待審件因此長期躺著——這是延遲的根因。

集中在 3 人（佔 95%）：E818 56 筆／E820 40 筆／E815 11 筆，平均定位誤差 900–1200m、E813 達 5124m（系統門檻 500m）。誤差 1000m 以上是**手機關閉「精確位置」**的典型特徵；E815 誤差不大但固定超範圍約 400m，屬打卡半徑或座標問題。

### 上班／下班的 GPS 規格不一致（本次查證釐清）

| 檢查項目 | 把關位置 | 上班 | 下班 |
|---------|---------|------|------|
| GPS 精確度 500m | 前端 `checkin.html` 常數 | ✅ | ✅（同一條規則） |
| 打卡範圍（地點半徑） | DB `quick_check_in` | ✅ | ❌ **完全不驗** |

原因：`quick_check_in` 的下班分支處理完就 `RETURN`，而地點範圍比對寫在其後，下班的執行流程走不到。資料佐證：43 筆「超出範圍」全部是上班卡，下班 0 筆。

副作用：`check_out_location` 寫的是 `COALESCE(v_matched_location, check_in_location)`，而 `v_matched_location` 在該時點必為 NULL → **下班地點永遠複製上班地點，不可信**（真實座標有存在 `checkout_latitude/longitude`）。

### 下班打不了卡的真正主因：21:00 時間牆（已解）

`checkout_time_limit_hours` 大正原本**沒有設定** → 走程式預設 4 小時；全部 23 位員工 `fixed_shift_end` 都是 17:00 → 截止 21:00，超過顯示「超過時限，請申請補卡」且 `canRetry: false`。

而實際加班狀況離這道牆只剩十幾分鐘：

| 員工 | 19 點後下班次數 | 最晚打卡 |
|------|--------------|---------|
| 鄭世福（E824） | 44 | 20:44 |
| 范文林（E814） | 17 | 20:42 |
| 謝秉夆（E812） | 9 | 20:48 |

| 處置 | 狀態 |
|------|------|
| `checkout_time_limit_hours` 設為 8（截止 01:00） | ✅ 已寫入正式庫（2026-08-04，設定即時生效不需部署） |
| 移除「打卡測試」打卡地點（半徑 300m，大里區現岱路 12 號） | ✅ 已移除。近 180 天僅 2 筆使用、最後一次 2026-05-18；正式打卡全走「工廠」600m（749 筆）。只影響上班（下班本就不驗範圍） |

### migration 105：打卡失敗記錄（把黑洞變成資料）

失敗路徑原本**完全不留痕**，系統分不出員工是忘了打、還是打了打不進去。

| 項目 | 狀態 | 說明 |
|------|------|------|
| `checkin_failures` 表 | ⏳ 待套正式庫 | deny-all RLS（ENABLE RLS 無 policy ＋ REVOKE ALL FROM PUBLIC/anon/authenticated，比照 094）；`company_id`/`employee_id` 皆有外鍵 |
| `log_checkin_failure()` | ⏳ 待套 | GRANT anon。**employee 與 company 由 DB 依 line_user_id 認定**，前端傳的 `p_company_id` 只用來縮小跨公司員工的查找範圍（098 模式），無法偽造歸屬；查無員工直接不寫入（擋 anon 灌資料）；`EXCEPTION WHEN OTHERS` 吞錯 |
| `get_checkin_failures()` | ⏳ 待套 | GRANT anon，admin/manager 限定（092 模式），限本公司、上限 300 筆 |
| `outcome` 兩種語意 | ✅ 刻意區分 | `blocked`＝完全打不進去；`pending_review`＝有送出但變成待審（員工看到成功畫面、系統仍算沒打卡，抱怨主要來源） |
| checkin.html 記錄點 | ✅ 完成待上線 | 10 個呼叫點涵蓋兩個拍照流程：GPS 取得失敗／精度異常／轉待審／RPC 失敗／拍照／系統例外。全部 fire-and-forget 不 await、內部包 try/catch，**任何情況都不影響打卡本身**；待審錯誤加 `_logged` 旗標避免外層 catch 重複記錄 |
| attendance_overview.html | ✅ 完成待上線 | 「🚫 打卡失敗記錄（近 7 天）」卡片：badge 顯示打不進去／轉待審次數，依原因分組計數，可展開明細（時間、員工、上下班、原因、精度／距離／截止時間） |
| 保留期限 | ⚠️ 未做自動清除 | 量級極小（每天數筆，一年約 2000 筆），暫不需 pg_cron |
| rls-checker | ✅ 通過 | deny-all 完整、無法偽造歸屬、無跨公司外洩、無 RECORD NULL 陷阱、不影響打卡主流程。依其建議補上 `company_id` 外鍵並移除待審路徑上多餘的 `await` |

## 🟢 2026-08-04 管理員代補打卡（不限日期）— 補上「員工 7 天／管理員不限時間」政策的缺口

**業主政策**：員工限 7 天內自助補打卡，管理員不限時間都可以補。

盤點發現前半已成立、後半根本做不到：

| 項目 | 盤點結果 |
|------|---------|
| 員工端 7 天 | ✅ 本來就有。`common.js:119 MAKEUP_PUNCH_WINDOW_DAYS = 7`（含當天，最早 today−6）＋ `records.html` 日期選擇器 min/max ＋ DB 端 097/098 `submit_makeup_punch` 同窗口驗證，繞前端也送不進來 |
| 管理員不限時間 | 🔴 **原本不存在**。管理員只有三種操作，沒有一種等於「補」：①`approve_makeup_request`(086) 不看日期但前提是員工當初有送出；②缺卡追蹤「手動結案」(092) 只停追蹤不寫 attendance，該日下班時間仍空、工時算不出；③直接改 DB。全庫 grep `admin_*_attendance` / `update_attendance` 無任何管理端補登 RPC |

| 修正 | 狀態 | 說明 |
|------|------|------|
| migration 104 `admin_makeup_punch` | ✅ 已套正式庫（2026-08-04） | SECURITY DEFINER，GRANT anon/authenticated。呼叫者須為 `p_company_id` 底下 is_active 的 admin/manager（092 驗證模式）；目標員工須屬同一家公司（二次隔離）；**無回溯下限**但擋未來日期；寫入 attendance（比照 086）＋ 留一筆 `status='approved'` 的 makeup_punch_requests 軌跡（reason=管理員補登、approver_id=操作者）＋ 關掉同員工同日同類型的 pending 申請（避免之後又被核准重寫一次）＋ 結案 attendance_anomalies |
| 工時計算 | ✅ 刻意不自算 | `total_work_hours` 交給 `trg_calc_work_hours`（010，096 改為含午休扣除）這個單一事實來源；RPC 內自算只會被 trigger 覆蓋，還可能與午休規則不一致 |
| 缺卡結案 resolved_by | ✅ 已處理 edge case | 補下班卡時 092 的 `trg_resolve_anomaly_on_checkout` 會**先**自動結案，`resolved_by` 留空（trigger 不知道操作者）。104 的結案條件因此改為 `status='pending' OR (resolved AND resolution='makeup' AND resolved_by IS NULL)`，兩種情況都涵蓋且冪等；靠 `UNIQUE(employee_id, date, anomaly_type)` 保證只命中一筆 |
| 前端入口 | ✅ 完成待上線 | `attendance_overview.html`：①頁頭「✏️ 代補打卡」通用表單（員工／任意日期／上班或下班／時間／備註）；②缺卡追蹤每筆待處理加「補登下班」快捷鍵，帶入該員工與日期。日期欄只設 `max`（不能補未來）**不設 min**，與員工端刻意不同 |
| 放哪一頁 | ✅ 業主指定只放舊版後台頁 | 兩個打卡總覽頁並存（見 2026-07-31 條目）；本次只做 `attendance_overview.html`（admin.html 入口），`attendance_public.html` 未動 |
| rls-checker | ✅ 通過 | 兩層租戶隔離（操作者驗證綁 company_id、目標員工再驗一次）皆確認無法跨公司寫入；RECORD 判斷全用欄位級；與既有 trigger 無重複計算。唯一標記為既有技術債：`employees` 表 RLS Phase 3 未完成，前端 `sb.from('employees')` 的 company_id 隔離目前僅客戶端強制（非本次引入） |

**部署順序**：migration 104 必須**先**套正式庫，再合併 main。反過來會讓上線的按鈕打到不存在的函式。已依此順序執行完畢（104 套用 → 合併 main `71376c0` → curl 線上驗證新元素已上線）。

### 正式庫實測（2026-08-04，測試資料事後全清、四項計數歸零）

| # | 測試 | 結果 |
|---|------|------|
| 1 | 無 `p_line_user_id` | ✅ `未提供身份驗證資訊` |
| 2 | 一般員工 line_user_id 冒用 | ✅ `需要管理員權限` |
| 3 | 大正 company_id ＋ 本米員工 id | ✅ `找不到員工（或不屬於本公司）` ← 真正的跨租戶防線 |
| 4 | 未來日期（2026-08-05） | ✅ `punch_date_in_future` |
| 5 | 無效 punch_type | ✅ `invalid_punch_type` |
| 6 | 補 **2025-01-05** 上班卡（1 年半前，遠超 7 天窗口） | ✅ 成功。DB 存 `00:00+00` = 台灣 08:00，時區換算正確 |
| 7 | 補下班卡（同日已有 pending 待審申請） | ✅ 成功，`closed_pending: 1`，該 pending 被改 rejected、`rejection_reason=管理員已直接補登，無需再審核` |
| 8 | 工時 trigger（大正午休 12:00–13:00） | ✅ 08:00→17:00 = **8.00**（9h 扣 1h 午休），096 規則生效 |
| 9 | 覆蓋既有下班時間（改 18:00） | ✅ `overwrote: true`，工時重算為 **9.00** |
| 10 | 軌跡 | ✅ 3 筆 `approved`（reason=管理員補登（Adam）、有 approver_id）＋ 1 筆被關掉的 pending |

⚠️ **測試設計陷阱（記錄備查）**：原本想測「大正 admin 帶本米 company_id」應被擋，結果回傳成功。查證後是**測試設計錯誤不是漏洞**——業主的 LINE 帳號在兩家公司都有 admin 身分（大正 `admin` / 本米 `admin-benmi`），驗證邏輯「操作者必須是所帶 company_id 的 admin」本來就該通過。跨租戶的真正防線是第 3 項（company_id 與目標員工不同家）。日後做跨公司隔離測試時，操作者不能挑跨公司帳號。

小觀察（非 bug，與 086 行為一致）：同一天重複補登時 `attendance.notes` 會逐次附加，出現重複字串。

### 2026-08-04 兩筆手動結案缺卡恢復為待處理（業主要求）

業主要用新的管理員補打卡功能處理，故把 08/03 手動結案的兩筆改回 `status='pending'`（`resolution` / `resolved_at` / `resolved_by` 一併清空）：

| 日期 | 員工 | 上班卡（台灣時間） | 下班卡 |
|------|------|-----------------|--------|
| 2026-07-13 | Hoàng Thái Hoà（E818） | 07:46 | 無 |
| 2026-07-16 | 邱順麟（E815） | 08:18 | 無 |

⚠️ 恢復為 pending 後，092 的每日稽核排程（台灣 09:10）會**重新對這兩位員工發 LINE 缺卡提醒**（notify_count 已達 20 / 18）。補登下班卡後會自動結案、提醒停止。

## 🔴→🟢 2026-08-03 公司層級 RPC 無呼叫者驗證（跨公司資料外洩，已修）

**這是目前找到最嚴重的一個洞，比 anon 可直讀資料表更嚴重**——`SECURITY DEFINER` 本來就繞過所有表層保護。

| 項目 | 狀態 | 說明 |
|------|------|------|
| 問題 | 🔴 已確認（實測） | `get_company_daily_attendance`(095)、`get_company_monthly_attendance`(095)、`get_weekly_schedules`(063) 皆 SECURITY DEFINER 且 GRANT anon，但參數只有 `p_company_id`，**完全不驗呼叫者是誰**。任何人拿公開 anon key（就寫在 common.js 裡）加上任一 company_id（CLAUDE.md 就寫著兩家的 id），即可用 owner 權限 dump 對方公司整月出勤與班表。實測以 anon key 帶本米 company_id 呼叫，成功取回本米員工姓名、部門與逐日打卡時間 |
| migration 099 | ✅ 已套正式庫 | 新增 `has_company_access(line_user_id, company_id, require_manager)` helper（已 REVOKE anon，避免變成身分探測管道）；三支 RPC 加 `p_line_user_id TEXT DEFAULT NULL` 與前置驗證。出勤兩支要求管理身分（admin/manager/公務機，對齊前端 `canReadAttendanceOverview`）；週班表只要求同公司在職員工（沿用公司內公開查看設計）。**函式本體除插入驗證區塊外完全沿用現行版本** |
| 前端傳身分 | ✅ 已上線（eb8aca5） | attendance_overview.html 2 處用 `liffProfile.userId`、attendance_public.html 4 處用 `currentLineUserId` |
| migration 100 | ✅ 已套正式庫 | 驗證改為必填（`IF NOT has_company_access(...)`），未帶身分一律 access_denied。**洞到這一步才真正關閉** |

**三步部署順序（不可顛倒）**：099 加參數但可選 → 前端上線傳參數 → 100 改必填。理由：前端要傳新參數，函式必須先具備該參數，否則 PostgREST 找不到對應函式會讓打卡總覽整頁壞掉；反之若先改必填，舊前端會全部被擋。100 套用前已等過 GitHub Pages 的 HTML 快取窗口（`Cache-Control: max-age=600`）。

正式庫實測（全唯讀）：業主查大正 22 筆／查本米 11 筆（兩家都是 admin）→ 允許；大正一般員工查大正日出勤 → access_denied（要求管理身分）；大正公務機 → 允許（kiosk 例外，符合前端既有邏輯）；大正員工查本米、亂編身分查本米 → 全擋；週班表大正員工查大正 → 允許、查本米 → 擋；anon 直呼 `has_company_access` → 42501。

### 同型排查結果（2026-08-03 全庫掃描，條件：SECURITY DEFINER + GRANT anon + 參數含租戶選擇欄位但無 line_user_id）

| 批次 | 函式 | 處置 | 狀態 |
|---|---|---|---|
| 099/100 | get_company_daily_attendance、get_company_monthly_attendance、get_weekly_schedules | 加 `p_line_user_id` 驗證 | ✅ 已必填 |
| 101/102 | get_leave_approval_requests、get_makeup_review_requests、get_pending_makeup_requests、get_pending_overtime_requests | 加 `p_line_user_id` 驗證 | ✅ 已必填（102 已套） |
| 103 | `calculate_monthly_payroll(p_employee_id, ...)` | **REVOKE anon** | ✅ 已收回。實測 anon 帶真實 employee_id 可直接取得該員工 net_salary／gross_salary／扣除額；全庫 grep 前端沒有呼叫，屬歷史遺留 |
| 103 | `generate_binding_code(p_employee_id)` | **REVOKE anon** | ✅ 已收回。任何人都能為任一員工編號取得 6 位數綁定碼（函式直接回傳 code），是帳號綁定被冒用的破口；前端未使用、verification_codes 0 筆，舊設計殘留 |
| 待處理 | `upsert_schedule` / `delete_schedule(p_scheduler_id, ...)` | 需加 `p_line_user_id` 對應驗證 | ⏳ 未修。函式**有**檢查 p_scheduler_id 是否具排班權限且同公司，但 scheduler_id 由前端傳、且 employees 表 anon 可全讀 → 冒用管理員 id 即可增刪他人排班（寫入操作） |

掃描後複查：以 `company_id/store_id` 為條件已無剩餘同型函式。

> ### ⚠️ 這道防線的實際強度（務必理解）
> `p_line_user_id` 驗證**提高了門檻但尚未完全封死**：目前 `employees` 表 anon 可全讀（37/37），**連 `line_user_id` 都讀得到**（實測可撈出 role=admin 者的 LINE ID）。攻擊者先撈管理員身分再帶進 RPC 仍可通過。
>
> 它確實擋掉的是：①只知道 company_id（公開文件裡就有）就能 dump 的情況；②A 公司使用者存取 B 公司資料。**真正封死必須連同 employees 表一起鎖**，而那受制於「前端無 auth session、身分自舉靠直讀 employees」的雞生蛋問題，需要 bootstrap RPC，屬另案工程。

## 🟢 2026-08-03 切換公司入口（跨公司員工／管理員）

| 項目 | 狀態 | 說明 |
|------|------|------|
| 首頁「切換公司」鈕 | ✅ 前端完成待上線 | index.html：原 `showCompanySelector` 重構為共用的 `pickCompanyFromOverlay(options, cancelable)`（cancelable 時多一顆取消鈕，關閉時移除不殘留）；新增 `mountCompanySwitchEntry()` 在公司名稱旁掛鈕，只在身份 ≥2 家公司時出現。平台管理員取 `managedCompanies`、一般員工取新的 `window.myCompanyOptions` |
| 切換方式 | ✅ 寫 sessionStorage + 整頁重載 | 不做即時換資料：選定後寫 `selectedCompanyId` 再 `location.reload()`，確保 currentEmployee／功能開關／子頁面全部一致，不會殘留前一家公司的畫面。選同一家或按取消則完全不動作 |
| admin.html 後台下拉 | ✅ 前端完成待上線 | `renderAdminCompanySwitcher` 從「僅平台管理員」擴充：一般跨公司管理員改用 `window.myAdminCompanies`（checkAdminPermission 以 `companies.select('id,name').in('id', 自己的 company_id 清單)` 帶名稱），change 時寫 sessionStorage + reload；平台管理員維持原本 `switchCompanyAdmin` 即時切換路徑不變。role=manager 的標註平台端仍是 (代管)、一般端顯示 (主管) |
| i18n | ✅ | 新增 `switchCompany`（中文「切換公司」／越南文「Đổi công ty」），按鈕用 data-i18n 掛載後呼叫 applyI18n |
| JS 快取版本 | ✅ 升至 `20260803-companyswitch` | common.js / i18n.js / modules/index.js 的 `?v=` 全部更新（admin、checkin、index、records、services、kiosk、employee_register）。**前一個 commit 1f5cdf2 漏升，本次一併補上** |

驗證：qa_check 0 FAIL、npm test 52/52、hook 無新警告、`node --check` 全過。真實 DOM 互動測試（jsdom 載入真實 index.html 的 inline script 與真實 modules/auth.js，非副本）：
- 首頁切換器 17/17 — 單一公司不掛鈕、多公司掛鈕且公司名稱不被蓋掉、重複 mount 不重覆掛、overlay 列出兩家公司與正確角色標籤、取消不寫入不重載且取消鈕不殘留、選同一家不動作、選另一家寫入正確 id 並觸發重載、首次登入的選單不可取消且回傳正確員工記錄。
- 後台下拉 9/9 — 單一公司不顯示、跨公司顯示兩項、(主管) 標註正確、原公司名稱隱藏、重複呼叫不重覆插入、選同一家不動作、切換寫入正確 id 並重載。
- 未涵蓋：平台管理員的即時切換分支（`switchCompanyAdmin` 需要 Supabase 連線，該路徑本次未改動）。

---

## 🟢 2026-08-03 補打卡期限延長 7 天＋跨公司管理員被踢回首頁修復

| 項目 | 狀態 | 說明 |
|------|------|------|
| 補打卡期限 2 天 → 7 天 | ✅ 前端完成待上線 | 原本 `initMpDate` min＝昨天、`submitMakeupPunch` 擋 `date < 昨天`，等於只能補當天＋昨天。改為 `MAKEUP_PUNCH_WINDOW_DAYS = 7`（common.js 單一常數，含當天回溯 7 天＝最早 today−6），records.html 日期選擇器與規則文字同步。DB 端 `submit_makeup_punch`（085）本來就沒有日期限制，不需 migration |
| initMpDate 時區 | ✅ 順手修正 | 原本用裝置本地 `new Date()`＋fmtDate，與送出時的台灣時間驗證可能差一天；改用 `getTaiwanDate()` 與驗證同源 |
| 管理員進打卡總覽被踢回首頁 | ✅ 前端完成待上線 | 根因：業主在大正＋本米各有一筆 admin 員工記錄（非平台管理員）。attendance_overview.html 等子頁沒有公司選擇 UI，common.js `checkUserStatus` 遇到多公司又無 `sessionStorage.selectedCompanyId` 時直接 `location.href='index.html'`，選完公司就停在首頁回不去。修法：導向改帶 `?next=<原頁>`，index.html 選完公司後 `location.replace(next)` 送回原頁（白名單只允許站內 `xxx.html` 相對路徑，防開放轉址） |
| admin.html 未寫入公司選擇 | ✅ 前端完成待上線 | `modules/auth.js` 一般管理員路徑只讀 `selectedCompanyId` 不寫，導致從 admin.html 進子頁必被踢回。改為驗證通過後寫入；且跨公司管理員在本次尚未選過公司時，先導回 `index.html?next=admin.html` 明確選擇，不再隨機取第一家 |

驗證：qa_check 0 FAIL、npm test 52/52、hook 無新警告（僅既有 6 筆行號位移）、common.js/auth.js `node --check` PASS、index.html/records.html inline script 語法 PASS、補打卡日期邊界 5 案例 node 實跑 PASS、導向狀態機 12 情境模擬（4 種身份 × 3 個進入點）全部收斂無迴圈。

rls-checker 審查結論：多租戶隔離未受影響（`currentCompanyId` 一律取自 `.eq('line_user_id', ...)` 查回的自身列表，`sessionStorage.selectedCompanyId` 只當作 `.find()` 的比對值，竄改成別家公司 id 只會找不到並退回自己有權限的公司）；`next` 白名單正則不允許 `/` 與 `:`，可擋 `//evil.com`、`../`、`javascript:`，且只在 `checkUserStatus()` 成功後才處理，無先跳轉後驗證的競態。

> 📌 已知限制 1：~~跨公司管理員 session 內無法切換公司~~ → 已於同日補上切換入口（見下方區塊）。
> 📌 已知限制 2（rls-checker 標記，非資安）：`auth.js` 導回首頁選公司時，index.html 的選單會列出所有身份的公司，但 admin.html 只認 admin/manager 的公司。若某人同時是 A/B 公司管理員又是 C 公司一般員工，選了 C 會退回 A 的後台。目前大正／本米兩位管理員在兩家都是 admin，不會觸發。

### ✅ migration 097 補打卡日期窗口後端驗證（rls-checker 標記，已於 2026-08-03 完成）

| 項目 | 狀態 | 說明 |
|------|------|------|
| migration 097 | ✅ 已套正式庫（2026-08-03，user 明確授權） | `submit_makeup_punch`（085 為前一版）原本**完全沒有 punch_date 檢查**，未來日期與任意久遠日期都收，「7 天內／不可未來」只在前端擋、anon key 可直接呼叫繞過。097 在 RPC 內補上窗口驗證：`v_today = (now() AT TIME ZONE 'Asia/Taipei')::date`、`v_earliest = v_today - 6`，超出回 `punch_date_out_of_window`（附 earliest_allowed / window_days）、未來回 `punch_date_in_future`。天數常數 `v_window_days = 7` 必須與前端 `MAKEUP_PUNCH_WINDOW_DAYS` 同步 |
| 日期檢查位置 | ✅ 刻意放在員工查詢之前 | 便宜、且驗證測試不會產生任何寫入 |
| 只擋送出不擋審核 | ✅ 確認 | `approve_makeup_request`（086）未動，既有超過 7 天的 pending 申請仍可正常核准（E818/E815 積欠缺卡需要） |
| 套用方式 | ✅ `CREATE OR REPLACE` 而非 DROP+CREATE | 避免正式站在套用瞬間打不到卡 |

正式庫實測（anon key REST，皆無寫入）：當天／6 天前（窗口內邊界）→ 進到員工查詢回 `employee_not_found`；7 天前／30 天前／2 年前 → `punch_date_out_of_window`（最早 2026-07-28）；明天 → `punch_date_in_future`。
交易內 rollback 實測（真實員工 E007）：窗口內邊界 `success: true`（確認正常送出未被誤擋）、同日同類型重複 → `duplicate_makeup_request`（防呆仍有效）、窗口外 → 擋下；ROLLBACK 後正式庫殘留 0 筆。

### ✅ migration 098 補打卡 RPC 加入公司範圍（2026-08-03 完成，user 授權）

| 項目 | 狀態 | 說明 |
|------|------|------|
| migration 098 | ✅ 已套正式庫（2026-08-03，user 授權） | `submit_makeup_punch` / `get_my_makeup_requests` 原本用 `WHERE line_user_id = ? AND is_active LIMIT 1` 認定員工、無 company_id，跨公司員工會隨機落在其中一家。兩支都新增 `p_company_id UUID DEFAULT NULL`：有帶就限定該公司、沒帶維持原行為（向後相容）；`LIMIT 1` 補上 `ORDER BY created_at` 避免結果不固定 |
| 前端傳入公司 | ✅ 已上線 | common.js `submitMakeupPunch` / `loadMakeupHistory`、checkin.html GPS 待審打卡都改傳 `p_company_id: window.currentCompanyId \|\| null` |
| 安全性 | ✅ 只能縮小不能放大 | 查詢條件是「line_user_id = 自己 AND company_id = 傳入值」，傳別家公司 id 只會查不到員工（實測 employee_not_found），不會取得未授權資料 |
| 參數數量改變的陷阱 | ✅ 已處理 | 必須 DROP 舊版再建，否則新舊 overload 並存會讓 PostgREST 報 `Could not choose the best candidate function`。套用後實際查 pg_proc 確認各只剩一個簽章 |

正式庫實測（交易內 rollback，殘留 0 筆）：業主帳號帶大正 company_id → 申請落在大正的員工記錄；帶本米 → 落在本米（跨公司正確性修復）；大正員工 E007 帶本米 company_id → `employee_not_found`（隔離有效）；不帶 company_id → 仍可送出（舊前端相容）；E818 讀取帶大正 → 53 筆、帶本米 → 0 筆。
PostgREST（anon key，無寫入）另測兩種呼叫形狀都能正確解析：舊前端 6 參數與新前端帶 `p_company_id` 皆回 `employee_not_found` 而非找不到函式，確認部署順序（DB 先、前端後）不會讓線上打卡中斷。

### 📌 既有未修（非本次引入）
- `submit_makeup_punch` 的 `p_line_user_id` 由前端傳入且無 auth session 驗證，理論上任何人拿 anon key ＋ 他人 LINE id 就能代送補打卡申請（仍需主管核准才生效）。這是全系統「前端無 auth session」的架構問題，見 memory `rls_011_not_deployed`，不在單一 RPC 層能解。

## 🟢 2026-07-16 請假天數排除休假日（095）＋午休不計工時（096）

| 項目 | 狀態 | 說明 |
|------|------|------|
| migration 095 請假排除休假日 | ✅ 已套正式庫（2026-07-16，user 結構化授權） | 根因：`submit_leave_request` 天數＝純日曆天，簡杏如假單跨 7/4(六)/7/5(日) 被多算 2 天。修正：新增 `count_employee_workdays()`（REVOKE anon）；天數只計工作日（認定規則沿用 083：排班優先→無排班平日＝工作日、週末看公司週末班設定）；全休假日擋下；`get_company_daily_attendance` 週末休假日不再列 on_leave；`get_company_monthly_attendance` leave_days 只計工作日 |
| 簡杏如既有假單 days 修正 | ✅ 已修正（9.0→7.0，user 授權） | 假單 03bb7a83 特休 7/2~7/10；修正後月度統計對帳：應出勤 12＝實出勤 5＋請假 7、缺勤 0 |
| common.js 請假成功訊息 | ✅ 前端完成待上線 | 顯示「計 N 天，已排除 N 天休假日」 |
| migration 096 午休不計工時 | ✅ 已套正式庫（2026-07-16，user 結構化授權） | 業主確認：08:00–17:00 班午休 12:00–13:00 不計工時（9h→8h）。公司層級設定 `lunch_break_start/end`（僅大正啟用；本米餐飲 12–13 是尖峰不啟用）。單一計算點＝`calc_work_hours()` trigger（010），quick_check_in/kiosk/補卡全路徑生效；`calc_payable_work_hours` 同步扣；大正歷史工時已回溯重算 |
| payroll.js 薪資工時扣午休 | ✅ 前端完成待上線 | `calcLunchOverlapMs()` 只扣與工作區間重疊部分（半天班不扣、12:30 下班只扣 0.5h、跨日班檢查翌日視窗）；JS 版本升 20260716-lunch |

驗證：qa_check 0 FAIL、npm test 52/52、rls-checker 兩輪全 PASS（095 五項、096 六項）、午休邏輯 node 實跑 10 案例 PASS。正式庫實測：095——count_employee_workdays 7/2~7/10=7、純週末=0、anon 42501、7/4 簡杏如 off_day、7/3 on_leave、本米週六仍工作日；096——大正 8 筆整日班全部精準 −1h（9.13→8.13 等）、邊界筆只扣重疊（12:39 下班扣 39 分、12:56 上班扣 4 分）、本米 41 筆總和 244.38 完全不變、anon 呼叫 lunch_overlap_hours 42501、月度 total_work_hours 40.00=5天×8h。

### 📌 技術債（rls-checker 2026-07-16 標記）
- `calc_payable_work_hours(UUID)` 自 077 起 GRANT anon 且內部無 company 過濾，可被任意 attendance_id 呼叫。011 RLS 未部署現況下非新增風險；011 部署時應收回此 GRANT，只留給上層已隔離的 RPC 呼叫。

## 🟢 2026-07-16 新功能：外勤行程地圖＋追蹤模式（fieldwork-tracking）

| 項目 | 狀態 | 說明 |
|------|------|------|
| migration 094 | ✅ 已套正式庫（2026-07-16，user 授權） | `field_work_trackpoints` **RLS deny-all（連續 GPS 軌跡屬敏感個資，rls-checker 建議比照 092）**：ENABLE RLS 無 policy＋REVOKE ALL，讀寫走 3 支 SECURITY DEFINER RPC——insert_fw_trackpoints（僅行程本人＋行程須 open＋employee/company 由 DB 認定防偽造＋單次≤50點）、get_fw_trackpoints / count_fw_trackpoints（本人或同公司 admin/manager 或 platform_admin）。另：pg_cron `purge-fw-trackpoints` 台灣 02:30 清 90 天前＋補收回 field_work_trips 的 DELETE。**教訓：Supabase default privileges 會自動給新表 anon 全權限，收權限必須明確 REVOKE** |
| fieldwork.html 追蹤模式 | ✅ 前端完成待上線 | open 行程＋前景每 60s 記點（accuracy>1000m 丟）、批次上傳（滿3點或3分鐘）、失敗保留重試、buffer 上限 30、visibilitychange 停/續、收工 flush、GPS 拒絕靜默停用；行程卡片顯示「📡 軌跡記錄中（N 點）」＋出發表單知情告知 |
| 管理端行程地圖 | ✅ 前端完成待上線 | settings.js：Leaflet 1.9.4 lazy load（unpkg，失敗→文字版時間軸）；明細 modal「🗺️ 行程地圖」；實線=軌跡段/虛線=僅起訖（相鄰 >5 分鐘）；出發🟢/到站🔵(popup 時間+客戶+區間)/收工⚫ circleMarker；JS 快取版本升 20260716-tripmap |

驗證：qa_check 0 FAIL、npm test 52/52、buffer 節流 4 案例 PASS、地圖分段 4 案例 PASS、E826 實測（批次 insert 3 點→管理端查詢→PATCH 42501 拒竄改→清除 0 殘留）。

## 🟢 2026-07-15 新功能：外勤里程表起訖登錄（fieldwork-odometer）

| 項目 | 狀態 | 說明 |
|------|------|------|
| migration 093 | ✅ 已套正式庫（2026-07-15，user 授權） | 新表 `field_work_trips`（出發/收工里程表登錄，含 company_id、同員工同日僅一筆 open 的 partial unique index）；`field_work_logs` 加 5 欄（trip_id/odometer_reading/odometer_photo_url/segment_km/gps_distance_km） |
| fieldwork.html 行程卡片 | ✅ 前端完成待上線 | 🚗 出發登錄（讀數+拍里程表+GPS，GPS 失敗不擋）→ 行程進行中（已行駛）→ 🏁 收工登錄（total_km=end−start，>500km confirm）；昨日 open trip 隔天自動 closed |
| 到達打卡整合讀數 | ✅ 前端完成待上線 | 有 open 行程：讀數必填、須 ≥ 上一讀數點、區間 >200km confirm；自動算 segment_km＋gps_distance_km（haversine，前站 leave→arrive→出發 GPS）；無行程走舊流程（手填 mileage）不受影響 |
| 管理端審核＋CSV | ✅ 前端完成待上線 | settings.js：列表/明細顯示 segment_km、里程表區塊（出發/到站讀數、GPS 直線距離、照片）、警示（低於直線×0.8／高於直線×3+5／缺照片）；CSV 加 6 欄 |
| resumeFieldWork 斷鏈 bug | ✅ 順手修復 | 原本先設 fwCurrentLogId 再呼叫 showFieldWorkForm()（會重設為 null），草稿續填後離開打卡會失敗；已改為先 show 再回填 |

驗證：qa_check 0 FAIL、npm test 52/52、haversine 台北101→台北車站 5.03km PASS、警示函數 6 案例 PASS、Hook 無新警告。套用 093 後驗證清單：anon select field_work_trips 回 `[]`；`field_work_logs?select=trip_id,segment_km` 不回 42703；同員工同日兩筆 open → 23505。

## 🟢 2026-07-14 新功能：缺卡稽核系統（missing-checkout-audit）

| 項目 | 狀態 | 說明 |
|------|------|------|
| migration 092 缺卡稽核 | ⏳ 程式完成，**正式庫未套用** | `attendance_anomalies` 追蹤表 + 自動結案 trigger + `scan_missing_checkouts()` + `run_daily_attendance_audit()`（pg_net 推 LINE）+ pg_cron 01:10 UTC + 大正啟用旗標。詳見 `openspec/changes/missing-checkout-audit/` |
| 打卡總覽缺卡追蹤卡片 | ✅ 前端完成待上線 | `attendance_public.html` 今日分頁「⏰ 缺卡追蹤」，僅大正科技+管理員模式；狀態膠囊（待員工處理/補卡待審/請假待審）+ 手動結案；zh/vi |
| 素食提醒文案不清 | ✅ 已修前端待上線 | `renderLunarVegetarianReminder` 改情境化完整句：當天→「今日訂便當請確認：吃素的員工要改訂素食便當」；未來→「請提前提醒吃素的員工，當天記得改訂素食便當」 |

套用後驗證清單：手動 `SELECT run_daily_attendance_audit();` 確認回傳統計、anon 呼叫 `get_attendance_anomalies` 應被擋、`SELECT * FROM cron.job WHERE jobname='daily-attendance-audit';` 確認排程存在。

## 🔴 未修復 Bug（優先修）

### 舊項目
| # | Bug | 嚴重度 | 狀態 |
|---|-----|--------|------|
| 1 | 打卡後首頁狀態不顯示 — LIFF BFCache 問題 | 🔴 嚴重 | 修了 3 次還沒穩定 |
| 2 | 考勤查詢不顯示 — RPC+RLS+時區三重 bug | 🔴 嚴重 | ✅ 已修復（041 SQL）|
| 3 | RLS 未設定 — anon key 可讀所有公司資料 | 🔴 安全 | ✅ 已修復（24+ 個查詢加 company_id）|

### 2026-04-23 Audit 新發現（完整報告: `reports/audit_summary_2026-04-22.md`）

**🔴 最優先（安全風險）— 全部已修復 ✅**
| # | Bug | Commit | 修復方式 |
|---|-----|--------|---------|
| P1 | 敏感 RPC 無後端身份驗證 → anon 可讀/改/刪他家班別 | 44ac302 | `migrations/071` 重建 4 RPC 加 `p_line_user_id` 驗證 |
| P2 | `updateAdjustment` 無負數/上限檢查 → 可誤發負薪或天價 | 44ac302 | 加 -500K~5M 範圍檢查 + toast 擋住 |
| P3 | `Promise.all` silent error → 獎金數字錯但 UI 看不出 | 44ac302 | 獎金+薪資計算加完整 error 檢查 + toast 警告 |
| D1 | `attendance_public.html` URL 可偷看別家打卡 | 0bb126c | 加 LIFF 登入 + admin/manager 角色驗證 |

**🟠 次優先 — P4/P5 已修復 ✅**
| # | Bug | 位置 | 說明 |
|---|-----|------|------|
| P4 | ~~`baseSalary NULL` 被當 0~~ | ✅ d50968c | 獎金+薪資計算偵測未設底薪 → toast 警告 |
| P5 | ~~`switchCompanyAdmin` 切公司未清全域變數~~ | ✅ d50968c | `clearPayrollState()` 清除 7 個變數 |
| P7 | ~~`onclick` 字串拼接 XSS pattern~~ | ✅ d894248 | 改 `data-*` + `this.dataset`，消除 JS 字串拼接 |
| P8 | ~~`toISOString()` 時區邊界~~ | ✅ d894248 | 改 `toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' })` |

**🟡 降級觀察**
| # | Bug | 結論 |
|---|-----|------|
| P6 | 並行打卡 race（原為 🔴 推論） | ✅ **code review 降級** — `checkin.html:191/330` 前端明確傳 `p_action='check_in'/'check_out'` → 069 race 不觸發；詳見 `tests/poc/poc5_rpc069_race_review.md` |

## 🔵 2026-04-14 修復的 Bug

| # | Bug | Commit | 說明 |
|---|-----|--------|------|
| B1 | quick_check_in v_schedule 未賦值 | 3324bfe | 用 v_schedule_found BOOLEAN 旗標取代直接存取 RECORD |
| B2 | checkbox 無法取消勾選 | c3b9094 | CSS -webkit-appearance:none 連 checkbox 也套用 |
| B3 | 排班頁面載入失敗無錯誤訊息 | c3b9094 | 加顯示 e.message/details/hint |
| B4 | 固定班顯示 09:00/18:00 不是 08:00/17:00 | c3b9094 | migration 062 統一修正 |
| B5 | get_weekly_schedules column not exist | ddb1f52 | shift_types 加 company_id + 重建 RPC |
| B6 | 多租戶隔離 24+ 個漏洞 | c5d3f9d~b0d47d7 | 4 批次全面修復 |
| B7 | hire_date 空字串 → 400 錯誤 | 1d1577b | 加 \|\| null 防護 |
| B8 | QR 列印空白 | a1e4aa3 | 改用 window.open 獨立視窗 |
| B9 | 班別編輯 onclick 引號壞掉 | 0c77d57 | 改用 data lookup |
| B10 | 工時 tab 時間框截斷 | e417dba | 120px → 160px |
| B11 | shift_types 401 Unauthorized | 31fe10b | 改用 SECURITY DEFINER RPC |
| B12 | 公務機帳號繞過打卡防護 | c7c9b52 | 3 層防線（index/checkin/RPC）|

## 🔵 2026-04-25 修復的 Bug（BACKLOG 全面清掃）

| # | Bug | Commit | 說明 |
|---|-----|--------|------|
| B15 | 跨月請假查詢漏算（薪資少扣）| 56d8cfa | 查詢改區間交集 + 計算月內 overlap 天數 |
| B16 | 請假/加班日期無限制 | d9abb3b | 請假 min=-30d/max=+90d、加班 min=-30d/max=今天 |
| B17 | 排班覆蓋無提示 | d9abb3b | 儲存前查既有排班 → confirm 提示 |
| B18 | 公告 expire_at 可設過去日期 | d9abb3b | 過去日期顯示 confirm 警告 |

## 🔵 2026-06-04 修復中的 Bug（大正請假 / 補卡顯示）

| # | Bug | 狀態 | 說明 |
|---|-----|------|------|
| B19 | 今日總覽看不到待審補打卡 | ✅ 已修前端 | `attendance_public.html` 讀取 `get_pending_makeup_requests`，表格狀態顯示「待審補上班 / 待審補下班」，並加待審補卡統計 |
| B20 | 今日總覽看不到待審請假 | ✅ 已修前端 | `attendance_public.html` 讀取 `leave_requests` pending/approved，待審假單顯示「待審請假」 |
| B21 | 請假只能整天，不能請半天 / 小時 | ✅ 已執行 SQL + 前端已修 | `migrations/084_half_day_leave_and_pending_makeup.sql` 已執行；支援全日 / 上午半天 / 下午半天 / 小時請假，最低 1 小時，扣薪以 8 小時 = 1 天折算 |
| B22 | 請假衝突檢查未隔離公司 | ✅ 已修前端查詢 | `common.js` 改用 `employees!inner(company_id)`，避免跨公司請假互相影響人力上限 |
| B23 | 補打卡每月 3 次上限造成正常補卡被擋 | ✅ 正式 DB 已確認 | `migrations/085_remove_makeup_monthly_limit.sql` 已執行；`submit_makeup_punch` 已移除每月 3 次限制，只阻擋同一天同類型 pending/approved 重複申請 |
| B24 | GPS 已取得座標但範圍判斷顯示 `999999m` | ✅ 已修前端 | `quick_check_in` 回傳無效距離時，`checkin.html` 改用已載入公司打卡點重新計算最近距離；5000m 內改送主管核認，不再直接擋下 |
| B38 | 半天 / 小時請假未完整進薪資與報表 | ✅ 已修程式待上線 | `modules/payroll.js` 改用 `leave_requests.days` 計算扣薪，半天=0.5、小時假=時數/8；`modules/audit.js` 匯出請假報表新增「時段」欄；`modules/leave.js` 審核中心補上小時假標籤 |
| B39 | 大正打卡總覽今日表格載入失敗 `sb.rpc(...).catch is not a function` | ✅ 已修前端待上線 | `attendance_public.html` 將待審補卡 / 請假輔助查詢改用 `try/catch` helper，不再直接對 Supabase query builder 呼叫 `.catch()` |
| B40 | 員工首頁看不到自己的待審補上班狀態 | ✅ 已修前端待上線 | `common.js` 讀取今日自己的 pending 補卡；`index.html` 顯示「上班補打卡待主管審核」與補卡時間，便當入口維持可用 |
| B41 | 越南文請假頁假別 / 時段選項仍顯示中文 | ✅ 已修前端待上線 | `records.html` 請假表單 option/hint 接上 i18n；`common.js` 與 `records.html` 動態請假記錄、月曆細節改用 `tEmployee()` 顯示越南文 |
| B42 | 越南文記錄頁分頁 / 加班 / 考勤仍顯示中文 | ✅ 已修前端待上線 | `records.html` 補齊分頁、加班、考勤 `data-i18n`；`i18n.js` 補中越字典；`common.js` 加班動態訊息改用 `tEmployee()`；分頁改橫向滑動避免越南文擠壓 |
| B43 | 便當訂購統計只顯示總份數，會計看不出葷 / 素與初一十五提醒 | ✅ 已修前端待上線 | `attendance_public.html` 便當卡片新增葷食 / 素食數量，明細同步顯示分類統計；用瀏覽器 Chinese calendar 計算未來 3 天內農曆初一 / 十五並顯示素食提醒 |
| B44 | 今日總覽「待審補卡」混入已正式打卡但補卡修正待審的人 | ✅ 已修前端待上線 | `attendance_public.html` 將待審補卡拆成「待審補卡」（無正式打卡）與「補卡修正待審」（已有正式打卡但補卡待審），避免會計誤判未打卡人數 |

## 🔵 2026-04-22 修復的 Bug（薪資連動審查）

| # | Bug | Commit | 說明 |
|---|-----|--------|------|
| B13 | 薪資計算未過濾公務機/免打卡員工 → 出現在薪資單且缺勤扣光 | 471f284 | `modules/payroll.js:480` 加 `.eq('no_checkin', false)`，對齊 `get_company_monthly_attendance` RPC（`migrations/059:103,223`）|
| B14 | 月度總覽 vs 薪資單 `expected_days` / `absent_days` 不一致（例：排班 20 天的人薪資按 22 天扣，多扣 2 天） | be7c42f | `modules/payroll.js` 加 `computeEmployeeExpectedDays()` helper，複製 `migrations/059:156-172` 逐日排班判斷邏輯；**月中 preview 不截到今天**（B 方案核心優勢）|

### 📝 本次審查但**非 bug** 的項目

- **加班雙計疑慮**（`payroll.js:515-526`）：經確認 `attendance.overtime_hours` 欄位整個 production 無寫入路徑（`quick_check_in` RPC `migrations/069` 下班 UPDATE 不寫 `overtime_hours`；全 repo grep 無 INSERT/UPDATE 寫入），`if-else` 中 else 分支為 **dead code**，實際不會雙計。但若未來有 migration 啟用 `attendance.overtime_hours` 寫入，`if-else` 二選一陷阱會浮現（漏算非 OT 申請天數），屆時需改為合併邏輯。

## 📋 2026-04-23 User 決策（完整記錄於 `reports/audit_summary_2026-04-22.md`）

- **D1**：`attendance_public.html` URL 可改 → **是 bug，採 (i) LIFF 登入**（看者是管理者升等而來的員工）
- **D2**：`employees.line_user_id` 複合鍵 → **維持現況**（員工不兼差多家，跨公司用 `platform_admins` 處理）
- **D3**：PoC-4 並行打卡實測 → **走折衷**（已由 `poc5_rpc069_race_review.md` 完成 code review）
- **Sprint X**：`platform.html` 新增平台管理員自助 UI → **規劃中**（~3 檔 170 行，等 L2 授權）

## 🎯 2026-04-23 Audit 待 User L2 授權的修復清單

| # | 項目 | 預估 commits |
|---|---|---|
| 1 | P2 `updateAdjustment` 輸入驗證 | 1（最快） |
| 2 | P3 `Promise.all → allSettled` | 1 |
| 3 | P4 `baseSalary NULL` 警告 | 1 |
| 4 | P1 `shift_types` 4 RPC 加身份驗證 | 3-5 |
| 5 | D1 `attendance_public.html` LIFF 登入 | 2-3 |
| 6 | P5 `switchCompanyAdmin` clearState | 2-3 |
| 7 | Sprint X 平台管理員自助 UI | 4 |

**建議修復順序**：1 → 2 → 3 → 4 → 5 → 6 → 7（由小到大，風險由低到高）

---

## 🟡 已修但未驗證（需手機實測）

| # | 項目 | 修復 commit | SQL | 待驗證 |
|---|------|-------------|-----|--------|
| 4 | 上下班分開 p_action | b710a1f | 037 | 手機 LINE 測試 |
| 5 | 跨日打卡 | 4858c2c | 036 | 模擬跨日場景 |
| 6 | 早退凌晨不誤判 | — | 035 | 凌晨實測 |
| 7 | GPS 不在範圍拒絕 | — | 032 | 範圍外測試 |
| 8 | 下班記錄 GPS 地點 | 30dc883 | 039 | 手機下班確認 |
| 9 | 打卡結果畫面不卡住 | 30dc883 | — | 手機打卡確認 |
| 10 | 集點 KDS 完成取餐觸發 | d04c1e8 | — | 新訂單→KDS→查點數 |

---

## 🟢 完整流程測試

| # | 流程 | 測試步驟 | 預期結果 |
|---|------|---------|---------|
| 11 | 打卡完整流程 | LINE→上班→首頁顯示→下班→首頁顯示 | 1-5秒內顯示，不重複打卡 |
| 12 | 薪資計算 | admin→薪資→選月份→計算→預覽→確認 | 時薪×工時=正確金額 |
| 13 | 集點完整流程 | 點餐→KDS完成→查點數→兌換→核銷 | 點數正確，兌換碼核銷成功 |
| 14 | 預約集點 | 餐飲訂位→確認到店→查會員點數 | 自動加點 |
| 15 | 手動送點 | loyalty_admin→送點→選會員→送點 | 點數增加 |
| 21 | 員工自助登記 | admin→登記QR→掃碼→填表→送出→admin審核 | 登記 pending→審核 approved→LINE 通知 |
| 22 | 打卡總覽 | admin→打卡總覽→今日/月度→篩選→匯出 | 統計正確、Excel 匯出成功 |
| 23 | 員工離職 | admin→員工→離職→已離職tab→恢復 | 軟刪除正確、歷史資料保留 |
| 24 | 打卡→便當跳轉 | 上班打卡→跳 services.html→訂購→跳首頁 | lunch 開啟+未過截止+未訂才跳 |
| 25 | 下班打卡時間限制 | 超過 shift_end+3h 打卡 → 拒絕+提示補卡 | 需執行 046 SQL |

---

## ⚙️ 系統層級檢查

| # | 項目 | 檢查方式 | 頻率 |
|---|------|---------|------|
| 16 | error_logs | Supabase Dashboard | 每天 |
| 17 | GitHub Actions CI | push dev 自動跑 | 每次 push |
| 18 | QA 腳本 | bash scripts/qa_check.sh | 每次 commit 前 |
| 19 | 冒煙測試 | npm test（51 項） | 每次 commit 前 |
| 20 | 打卡診斷 | checkin.html 內建「打卡環境自我檢查」（`checkin-debug.html` 已於 2026-11-27 下架：含會實際寫入打卡的測試按鈕） | 有問題時 |

---

## 📋 每日 SOP

### 🌅 開機（10 分鐘）
```

1. git pull
2. 看 diff（昨晚 AI 改了什麼）
3. npm test（確認沒壞）
4. 查 Supabase error_logs
5. 看 tasks.md（剩餘任務）
```

### ☀️ 白天
```
1. /opsx:propose（規劃需求）
2. 審閱 tasks.md
3. /opsx:apply（執行）
4. 手機實測
5. /opsx:archive（歸檔）
```

### 🌙 收工（15 分鐘）
```
1. git commit 所有變更
2. 確認 dev = main 同步
3. 查 error_logs
4. /opsx:apply（讓 AI 跑整晚）
```

---

## 🔧 修 Bug SOP

```
1. 確認問題：截圖 + Supabase 查詢
2. 打卡相關：checkin.html 內建打卡環境自我檢查＋Supabase 唯讀查詢（checkin-debug.html 已下架）
3. 貼進 Claude Code 修復
4. bash scripts/qa_check.sh（0 FAIL）
5. npm test（48/48）
6. git checkout dev → commit → push → 合併 main
7. 手機實測驗證
8. 更新本檔案狀態
```
---

## 2026-05-03 制度調整

| # | 項目 | Commit | 說明 |
|---|------|--------|------|
| B19 | 晚班實際下班照打卡，但薪資計算固定封頂 21:30 | 5dbd742 | 停用下班後自動建立 `late_close_auto`，薪資改以實際打卡紀錄回推有效工時，超過當日 `21:30` 的部分僅保留紀錄、不列入計薪；人工核准的其他加班申請仍可照常計薪。 |
## 2026-05-03 新增

- **B20**：`modules/auth.js` 管理後台權限檢查對 `line_user_id` 使用 `.maybeSingle()`，當同一個 LINE 帳號同時綁定多筆啟用中的 `admin/manager`（例如本米 + 大正）時，會在進入 `admin.html` 顯示 `JSON object requested, multiple (or no) rows returned`。已改為先查全部符合列，再依 `sessionStorage.selectedCompanyId` 或第一筆啟用資料選定目前公司。

- **B21**：本米尚未開始排班前，打卡 fallback 改為平日 `10:30-21:30`、六日 `07:00-21:30`，並加入 `checkout_time_limit_hours` 讓晚離開仍可下班打卡；目前遲到判定先關閉，不標記遲到。
## 2026-05-04 修復紀錄

- **B22**：本米餐飲業六日上班，但週班表與月度統計仍把「未排班的六日」當休假。修正方向：新增 `074_weekend_workdays_for_food_service.sql`，公司只要設定 `default_weekend_work_start/end`，六日就列入今日狀態與月度應出勤；前端週班表/明細也不再硬把六日畫成休。

## 2026-05-08 修復紀錄

- **B23**：`liff.init()` 連線 LINE CDN manifest 失敗時，`index.html?goto=attendance_public` 會停在登入初始化失敗，使用者無法進入打卡總覽。修法：`common.js` 對 LIFF 初始化加入 3 次重試，最後顯示可理解錯誤頁，提供重新整理與 LIFF 正式入口按鈕。

## 2026-05-29 修復紀錄

- **B24**：公務機員工雖在員工管理標示為「公務機」，但 `checkUserStatus()` 登入查詢沒有帶出 `is_kiosk` / `no_checkin` 欄位，導致 `index.html` / `checkin.html` 判斷不到公務機身分，不會自動跳到 `kiosk.html`。修法：`common.js` 的平台管理員公司員工查詢與一般員工查詢都補上 `is_kiosk, no_checkin`。

## 2026-06-01 修復紀錄

- **B25**：公務機拍照後按「上班打卡」可能在 LINE WebView 卡住。原因是公務機打卡雖然不強制定位，但送出前仍直接等待 `navigator.geolocation.getCurrentPosition()`；部分 LINE WebView 定位 callback 可能不回來，造成按鈕被 disabled 後看似沒有作動。修法：公務機定位改為最多等待 2 秒，逾時即以無定位資料繼續送出，並在按鈕上顯示「處理中...」。同時把 `index.html` / `checkin.html` 跳轉到 `kiosk.html` 加上版本參數，避免 LINE 快取舊公務機頁。

- **B26**：iPhone / LINE WebView 已開「使用 App 期間」與「精確位置」後，第一筆定位仍可能是基地台粗定位（例如精度 5000m），導致畫面顯示已取得座標但仍無法打卡。修法：不放寬 GPS 規則；若第一筆精度 >500m，使用 `watchPosition` 最多等待 15 秒取得更精準座標，精度改善才放行，仍太差才提示到戶外或窗邊重試；若開頁時讀到粗定位快取，也會立即在背景啟動精準定位，保留打卡速度優化。

- **B27**：iPhone 首頁預先定位可能停在「正在定位」，或只拿到粗略基地台座標，造成員工進打卡頁時仍要等很久。原因是首頁原本只呼叫一次 `getCurrentPosition(... enableHighAccuracy:false ...)`，失敗、逾時或精度太差時沒有持續暖機。修法：`preloadGPS()` 改成快速定位先行；4 秒未回或精度 >500m 時啟動高精度 `watchPosition` 最多 15 秒，把最佳座標寫入 `last_gps_location` 快取。打卡頁仍維持原本 GPS 精度規則，不放寬門檻。

- **B28**：首頁天氣與打卡預定位同時觸發 GPS，可能讓 iPhone / LINE WebView 出現多個定位請求互相搶 callback。修法：`common.js` 加入共用 GPS manager，`preloadGPS()` / `getGPS()` 共用同一個定位 Promise 與 `watchPosition`；粗定位不覆蓋較精準定位。`index.html` 天氣改成只讀既有快取或預設台北座標，不再主動呼叫 GPS；`index.html` / `checkin.html` 更新 common.js cache-bust，避免 LINE 載入舊版。

- **B29**：iPhone 打卡頁仍抓不到定位。親驗後確認不是公務機改動造成：公務機 commit 只改 `is_kiosk/no_checkin` 查詢與 `kiosk.html` 自身流程；一般員工打卡頁的問題是 `checkin.html` 仍保留獨立 GPS preload / fallback，沒有完整接上 `common.js` GPS manager。修法：`checkin.html` 的預先定位與實際打卡定位都優先呼叫 `commonRequestGps({ allowPreciseWatch: true })`，共用 4 秒 fallback + 15 秒高精度 `watchPosition`。

- **B30**：iPhone 已取得座標但精度仍 >500m 時，員工會卡在不能打卡。制度調整：不放寬正式打卡 GPS 門檻；若有座標但精度不足，前端改送既有「補打卡待審核」RPC，note 內保留照片 URL、座標、精度、送出時間與裝置資訊。主管在審核中心可查看照片與地圖，按通過後才由既有 `approve_makeup_request` 寫入正式出勤。

- **B31**：公務機打卡仍可能出現 `record "v_schedule" is not assigned yet`。原因是公務機走 `kiosk_check_in`，不是已修過的 `quick_check_in`；當員工設為排班制但當天沒有排班時，`v_schedule` 沒有被 SELECT INTO 賦值就被讀取。修法：新增 `migrations/081_fix_kiosk_v_schedule_record.sql`，用 `v_schedule_found` 保護 RECORD 存取，沒有排班時 fallback 到固定班或公司預設上下班時間；`kiosk.html` 也把舊 SQL 錯誤轉成可讀提示。

- **B32**：081 第一版仍用 `IF v_schedule_found AND v_schedule.shift_* IS NOT NULL` 保護 RECORD；現場公務機仍回報相同錯誤。原因是 PL/pgSQL/SQL expression 不應依賴 `AND` short-circuit 來保護未賦值 RECORD 欄位。修法：新增 `migrations/082_fix_kiosk_v_schedule_nested_guard.sql`，改成巢狀 IF，只有 `v_schedule_found = true` 時才讀 `v_schedule` 欄位。

- **B33**：公務機上班打卡成功後不會提示便當訂購，導致使用公務機的員工可能漏訂。修法：`kiosk.html` 在上班打卡成功後讀取公司 `lunch` 功能與 `lunch_deadline`，若未過截止且該員工今日尚未訂餐，直接在公務機頁彈出葷食/素食/不訂購選單；送出或略過後回到輸入下一位員工，不影響下班打卡。

- **B34**：公務機員工確認頁的拍照按鈕位置太低，小螢幕需要往下拉；拍照完成後也不夠明確提醒「還要再按上班/下班才送出」。修法：`kiosk.html` 改成緊湊版面，拍照按鈕上移到相機預覽前，相機高度固定且在矮螢幕縮小；拍照後顯示醒目提示「已拍照，請再按上班或下班」。

- **B35**：本米排班制規則被套用到所有公司，導致大正科技薪資計算也不顯示/不計算應出勤、缺勤與缺勤扣款。修法：`modules/payroll.js` 改為公司別分流；本米維持排班制不自動扣缺勤，大正科技與其他一般公司恢復固定班/一般薪資計算。另新增 `migrations/083_company_specific_expected_absent_days.sql`，讓月度總覽 RPC 同步依公司分流。

- **B36**：一般打卡頁已能把 GPS 精度 >500m 改送待審，但「精度正常、座標飄到公司半徑外」仍直接擋下。修法：`checkin.html` 在 `quick_check_in` 回傳 `outside_allowed_location` 且 `min_distance <= 5000m` 時，改送補打卡待審核；超過 5000m 仍直接擋。`modules/schedules.js` 審核卡片新增「GPS 範圍外疑似飄移」標示，顯示距離公司、精度、照片與地圖連結。

- **B37**：審核中心請假清單直接讀 `leave_requests`，遇到 RLS / schema 差異會顯示「載入失敗」；補打卡審核只讀 pending，且 GPS 待核與一般補卡混在一起，主管按通過後若有重複申請仍像沒作用。修法：新增 `migrations/086_approval_center_gps_review.sql`，提供 `get_leave_approval_requests`、`get_makeup_review_requests`，並讓 `approve_makeup_request` 通過一筆後自動關閉同員工同日同類型重複 pending。前端改為「待審核 / GPS 待核 / 一般補卡 / 已通過 / 已拒絕」分頁，通過時顯示處理狀態。2026-06-08 已查正式 DB：三個 RPC 均存在。

## 2026-07-02 Fix Notes

- **B45**: `attendance_public.html` daily overview showed GPS review punches as not checked because it only loaded legacy `get_pending_makeup_requests`. Fixed by reading `get_makeup_review_requests` first, falling back to the legacy RPC, and normalizing `check_in/check_out` to `clock_in/clock_out` for display and stats.

## 2026-07-12 Fix Notes

- **B46**（已修復）：正式庫的 leave_requests / overtime_requests（approver_id）與 schedules（created_by）各有第二條指向 employees 的外鍵，導致所有 `employees!inner(...)` 內嵌查詢回 PGRST201「關聯不明確」錯誤；因各處都是解構 `{ data }` 或 catch 吞錯，全部**靜默失效**（回空陣列）。受災範圍：請假月曆/今日請假標記（attendance_public.html）、同時請假上限檢查（common.js，上限從未生效）、薪資計算的請假時數/加班時數/排班應出勤（payroll.js ×5）、審計報表請假/加班匯出（audit.js）、排班管理請假顯示與上週複製（schedules.js）。修法：16 處查詢全部指定 FK 名稱（`employees!<table>_employee_id_fkey!inner`），已逐表用 anon key 對正式庫實測回傳正常。單 FK 表（attendance/lunch_orders/field_work_logs/sales_activities）不受影響，維持原寫法。
- **B47**（已知未修）：annual_bonus 表在正式庫沒有到 employees 的外鍵，audit.js 年終獎金匯出的內嵌查詢回 PGRST200 靜默失效；表目前為空、功能未使用。待啟用年終功能時補 migration 加 FK 再改查詢。

## 2026-08-10 修復紀錄

- **B48**（已修復、待手機實測）：iPhone／LINE WebView 下班打卡時，相機預覽正常但按下打卡後可能一直停在「處理中」；60 秒安全逾時會停止相機，原本的重試卻直接再次截圖，導致從已停止的串流取得 0×0 畫面並顯示「照片處理失敗」。修法：`checkin.html` 拍照前驗證 MediaStream track、readyState 與 videoWidth/videoHeight；相機已停止時自動重開並等待有效畫面。`canvas.toBlob()` 加 3 秒逾時，空值、丟錯或 callback 不回時改走 `canvas.toDataURL()` 備援；兩種拍照模式共用同一 helper。每次打卡加入 attempt id，60 秒逾時後使舊流程失效，後續 await 不再覆蓋畫面或送出舊操作；失敗記錄新增 camera/photo/upload/gps/rpc 階段。新增 `tests/checkin-photo-retry.test.js` 並納入 `npm test`，自動模擬 toBlob 正常、空值、永不回應、丟錯、相機 track ended、0×0 畫面與重開等待，共 21 項。考勤規則未變：下班仍需取得座標，但不受 500m GPS 精度門檻阻擋。

- **B49**（已完成、第二輪手機實測中）：打卡頁新增「🩺 打卡環境檢查」，在不送出打卡、不寫資料庫、不上傳照片的前提下，逐項檢查 LINE／員工身分、正式站網路、相機有效畫面、記憶體 JPEG 編碼與定位。結果提供白話處理方式及不含姓名、ID、照片、精確座標的可截圖摘要；系統相機 fallback 可另拍一張不會上傳的測試照。新增 `tests/checkin-health-check.test.js`，鎖定隱私摘要、錯誤分類及禁止 `quick_check_in`／Storage／資料庫副作用。`npm test` 內的舊 smoke 改走 `SKIP_EXTERNAL_SMOKE=1`，避免 CI／日常測試寫入再刪除正式 `error_logs`；單獨執行 `npm run test:smoke` 時仍保留原 live 測試。第一版驗證：目標測試 21/21、`npm test` 7/7 suites、UI 29/29、qa_check 0 FAIL／1 既有 WARN、hook 無新增警告、rls-checker PASS。Android／LINE 第一輪實測發現定位關閉時約等 30 秒且問題色彩不夠醒目；第二版改為不讀舊快取、最多約 7 秒的全新定位探測，不改正式打卡定位流程，定位拒絕／不可用／逾時會提供 Android／iPhone 對應設定路徑。失敗總結改為深紅底，失敗項目改為紅色卡片與黃色處理步驟框；專用測試擴充至 30 項並以真實瀏覽器手機尺寸確認視覺結果。

## 2026-08-11 修復紀錄

- **B50**（已修復、待手機實測）：同樣是「今日上班卡待主管審核」，部分員工可先下班、部分員工首頁卻必須等主管核准才出現下班按鈕。原因是 migration 107 後端已允許今日有 pending／approved 上班補卡時先寫下班，但 `common.js updateCheckInButtons()` 仍只認正式 attendance，沒有使用已載入的 `todayPendingMakeups`。修法：待審清單 RPC 補 `p_company_id` 限定目前公司；新增 `getTodayPendingPunchState()` 統一 `clock_in/check_in` 與 `clock_out/check_out`；狀態優先序固定為跨日班 → 下班待審 → 上班待審 → 昨日一般班漏下班 → 未上班。今日只有上班待審時停用重複上班、開放下班，若同時有昨日漏卡仍保留補卡提醒；今日下班已待審則停用兩按鈕防重送。所有 `common.js` 引用同步升為 `20260811-pendingcheckout`。新增 `tests/pending-checkout.test.js`，目標測試 18/18、完整 `npm test` 8/8 suites、UI 29/29、QA 0 FAIL／1 既有 WARN、RLS Hook 0 問題、多租戶 Hook 無新增警告、rls-checker PASS；沒有修改 migration 107、正式打卡 RPC 或資料庫結構。

## 2026-08-14 修復紀錄

- **B51**（已實作、隔離測試及正式部署完成）：考勤核對把上午半天假後的下午到班誤算成從 08:00 遲到，時數假只能手填整數時數，整日假又以日曆天重算，造成遲到與請假時數失真。修法：`migrations/113_hourly_leave_time_range.sql` 新增實際起訖時間與具公司隔離的新 RPC；時數假限定同一天並由 DB 自動計算。共用前端計算規則為核准上午半天從 13:00 判斷遲到，連續銜接上班起點的時數假才延後基準，待審假不抵遲到；整日假採 DB 已排除休假日的 `days`。`migrations/114_missing_work_hours_audit.sql` 新增隔日晚到、早退、整日無打卡稽核，沿用公司容忍分鐘，排除休假日、免打卡、公務機、跨日班、待審補卡與既有未下班異常。2026-08-15 已先在隔離測試專案 `vtlvjbwqrvhfgivbmmaa` 以虛構資料驗證，之後於 11:26 在正式專案 `nssuisyvlrqnqfxupklb` 以單一交易依序套用 113/114/115；三個欄位、兩個約束、14 個 RPC 與 09:15 cron 唯讀驗證通過，通知 gate 維持 0/關閉，pg_net 佇列為 0，未人工掃描或發送 LINE。

## 2026-08-15 修復紀錄

- **B52**（已實作、隔離測試及正式部署完成）：migration 114 原本套用後就建立每日 09:15 缺時掃描與 LINE 發送排程；正式環境已有公司開啟 `attendance_audit_enabled`，主管可能尚未核對新缺時名單就開始通知。修法：`migrations/115_gate_missing_work_hours_notifications.sql` 新增獨立的 `missing_work_hours_line_notifications_enabled`，設定不存在或非 true 一律不發 LINE；每日排程仍更新 anomaly，但在讀 Token 前先略過未啟用公司。新增三支公司／管理權限驗證 RPC，供管理端讀寫開關及「掃描但不通知」；人工掃描只更新 `attendance_anomalies`，不呼叫 pg_net、不改 attendance、不建立請假。專屬驗權 helper 只允許同公司 admin／manager 或受派平台管理員，並明確排除公務機。隔離測試驗證預設關閉、跨公司／公務機拒絕、掃描通知 0 與同日防重複；2026-08-15 正式套用後再次確認設定 0 筆、啟用 0、pg_net 佇列 0，通知保持關閉。

- **B53**（已實作、待實機驗收）：員工考勤月曆只要有 attendance 就顯示「正常出勤」，導致 8/10 只有上班 19:52、沒有下班仍出現綠色正常；員工進補卡頁填 05:00 或 17:00 時，因早於 19:52 才在送出後被 migration 106 擋下。修法：`records.html` 對過去日期新增「缺上班／缺下班」狀態與待補日期清單，一鍵帶入日期與類型；下班補卡時間尚未手動輸入時帶公司設定或 17:00，明示「下午 5:00」。若已知 17:00 不晚於上班 19:52，前端先停用送出並提示主管更正既有上班紀錄；資料庫先後順序驗證、7 天期限與審核流程不變。既有月考勤 RPC 沒有公司參數，因此只有單一公司員工會載入待補清單；多公司與平台管理員帳號停止載入並顯示安全說明，避免跨公司混用。專項測試 22/22、完整 11 套測試通過，QA 0 FAIL／1 既有 WARN；未新增 migration、RPC 或資料庫寫入。

- **B53 補充**（已實作、待 LINE 實機驗收）：補打卡申請失敗文字原本繼承共用 toast 的 `white-space: nowrap`、`overflow: hidden` 與省略號，手機只能看到前半段。`records.html` 改為頁面局部換行樣式，保留左右 16px 與底部 safe-area；`showToast()` 對超過 32 字的訊息延長為 6 秒，短訊息仍為 3 秒。專項回歸 25/25、完整 11 套測試、QA 0 FAIL／1 既有 WARN 通過；390×844 瀏覽器實測中文錯誤訊息完整三行、左右各 16px、無省略號。

- **B54**（已修復、待 LINE 實機驗收）：Android 原生 `type=time` 依手機地區設定可能把 `17:00` 畫成沒有下午標記的 `5:00`；改為固定 `HH:mm` 的數字文字輸入，支援 `1700` 正規化成 `17:00`，送出前拒絕無效時間。Adam 以平台管理身分進入時，原本的多公司安全限制會直接隱藏待補清單；改用既有 `get_company_daily_attendance`，傳目前公司與 LINE 呼叫者，並只保留目前員工 ID，2026/08/10 只有上班卡時列出「補下班卡」。專項 31/31、完整 11 套測試、QA 0 FAIL／1 既有 WARN、RLS 複審通過；390×844 瀏覽器驗證顯示 `17:00` 與「2026-08-10／已有上班 19:52／補下班卡」。未新增 migration、RPC 或資料庫寫入。

- **B55**（已修復、待 LINE 實機驗收）：待補日期清單未檢查員工的 `no_checkin`，造成已勾選免打卡的 Adam 仍被列出 8/11～8/14 整日上下班待補。修正後只排除免打卡人員的整日無紀錄；若該日已有單邊打卡，仍保留缺少另一張卡的導引。管理員角色本身不自動免打卡，必須以員工資料的 `no_checkin=true` 為準。專項 34/34、完整 11 套測試、QA 0 FAIL／1 既有 WARN、OpenSpec strict 與 RLS／多租戶複審皆通過；未新增 migration、RPC、資料庫或 LINE 副作用。

- **B55 實機補強**（migration 116，隔離測試已通過、未套正式庫）：正式頁面確認 8/11～8/14 已消失，但 8/10「已有上班 19:52／補下班卡」也消失。根因不是前端判斷，而是 migration 100 的 `get_company_daily_attendance` 以 `no_checkin=false` 無條件排除免打卡人員，單邊 attendance 根本沒有傳到頁面。migration 116 保留原 RPC 簽章、管理者驗權、公司隔離與全部回傳欄位，只把篩選改為「免打卡且上下班都空才排除；任一側已有紀錄就回傳」。已確認隔離 Project Ref `vtlvjbwqrvhfgivbmmaa` 不等於正式 `nssuisyvlrqnqfxupklb`，並在隔離庫套用；部署後唯讀核對函式指紋、`SECURITY DEFINER`、`search_path=public`、公司／主管驗權及 anon/authenticated EXECUTE 權限，5 組 SQL 真值案例全數通過且未留下虛構資料。隔離庫為精簡 schema，缺少正式 RPC 的部分顯示欄位，因此未用永久 ALTER／測試資料直接呼叫完整 RPC；專項 39/39、完整 11 套、RLS 15/15、QA 0 FAIL／1 既有 WARN、OpenSpec strict 與 RLS 複審通過。正式資料庫仍未套用。

- **B56**（已實作、待 LINE／手機實機驗收）：B54 為了讓 Android 明確顯示 `17:00`，把原生時間欄位改為文字輸入，造成「實際打卡時間」旁的時鐘選取入口消失。修法：保留固定 `HH:mm` 可編輯欄位，新增明確的 🕒 時鐘按鈕；按下後開啟原生時間選取器，LINE WebView 不支援時自動回退。選到的時間同步回 `HH:mm` 欄位、視為手動選擇，並立即重跑「下班不可早於已知上班時間」防呆。專項回歸 43/43；未新增資料庫讀寫、RPC、LINE、排程或 migration。

## 2026-08-31 修復紀錄

- **B57**（已實作、待驗收）：公司原本的 `max_concurrent_leave` 是硬性上限，超過時員工表單直接鎖定且無法送出，不符合多人確實需要同日請假的情境。修法：保留既有設定鍵與 1–10 人數值，但產品語意改為「同時請假警告門檻」；只有「既有重疊人數 + 本次申請人」大於門檻才顯示醒目人力警告，員工仍可送出為待審，最後由主管核准或駁回。衝突計算仍限定目前公司、其他員工、待審／已核准與既有重疊日期規則；送出仍只走 `submit_leave_request`。管理月曆同步移除「自動駁回」文案，超額日期改為主管人力提醒。新增 `tests/concurrent-leave-advisory.test.js` 並納入完整測試；未新增 migration、schema、RPC 或資料庫寫入路徑。

## 2026-09-01 修復紀錄

- **B58**（已實作、待 dev 實機驗收）：請假送出或審核後沒有收到 LINE，但管理端測試推播與畫面仍可能顯示成功。根因是正式 `line-push` Edge Function 會以 HTTP 200 包裝 LINE 的實際 400/401 等 status，舊版 `sendLineMessage()` 只檢查外層 HTTP 與 `result.error`，且三層 helper 吞掉失敗，導致 Token 無效、群組 ID 錯誤、員工未綁定或網路異常都被當成成功。修法：共用 helper 統一回傳不含 Token 的 `{ok,status,code,message}`，同時判斷外層 HTTP 與內層 LINE status；主管／員工 helper 傳遞結果，員工查詢補上 `company_id` 隔離。請假申請或審核資料成功後，LINE 失敗顯示獨立白話警告且不回滾資料；管理端「測試推播」只有真實成功才顯示綠色。本機 Edge Function 原始碼同步改為沿用 LINE HTTP status 與安全錯誤摘要，但本次未部署，前端已相容正式站舊格式。新增 `tests/line-notification-delivery.test.js`，離線涵蓋舊版包裝 401、HTTP 403、缺 Token、缺群組、網路失敗、無效回傳、員工公司隔離及畫面警告；未連線 LINE、未發送通知、未存取正式資料庫。
# 2026-11-27 權限收緊（P1 第一階段）

- selfies Storage 已新增 migration 157：保留公開讀取與新增，上傳政策收斂為一條，移除公開覆寫與刪除；含精確回滾及 PGlite 正反向測試。employees、attendance、lunch_orders 本階段完成讀取點盤點，未變更其讀取政策。
- **157 狀態：2026-11-27 已套用正式庫、PR #24 合併 3923dfd。** 套用後以正式站 checkin.html／kiosk.html 的上傳程式在無頭 Chrome 實測：新增上傳成功、公開讀取 200、覆寫被拒、刪除無效；測試物件已清除（DB 確認 0 筆）。
- **employees 讀取前置（PR #25 合併 63accbf，2026-11-27）：** admin 端 6 處 `select('*')` 改用 `modules/employee-read-columns.js` 的明確欄位清單；新增 `tests/employees-read-columns.test.js` 掃描所有產品檔的 employees 直接／嵌入查詢必須在清單內。正式後台以 Puppeteer 驗證員工清單正常。後續權限調整待業主授權。

## 2026-12-07 修復紀錄

- **B59（本機準備完成、未 commit／未部署／未碰正式庫）：** 員工便當訂／改／取消原有五個瀏覽器直接寫入點，已改為 migration 166 的 LINE 驗證本人 RPC；Edge 僅允許嚴格日期、action、boolean 與 500 字欄位，DB 再驗員工身分、公司、日期、截止時間與本人訂單。私有交接包另含 167 ACL／RLS 收斂、精確 rollback 與全程 ROLLBACK 的單檔 drill。新增 PGlite、Edge、前端契約及突變測試；commit hash 不適用（本工作單明禁 commit）。正式環境尚未驗收，狀態不得視為已部署。
