-- 166 回滾：只移除本人便當訂單 LINE 驗證函式，不動舊函式、資料或政策。

DROP FUNCTION IF EXISTS public.lunch_order_self_save_verified(
  text, uuid, date, text, boolean, text, text
);
