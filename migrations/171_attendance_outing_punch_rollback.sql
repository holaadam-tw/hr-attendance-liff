-- 171 回滾：先移除所有 171 函式；只有空表才移除 attendance_outings。
-- 有資料時保留憑證與鎖定狀態，避免回滾造成不可恢復的考勤證據遺失。

DROP FUNCTION IF EXISTS public.get_company_outings_verified(text,uuid,date,date);
DROP FUNCTION IF EXISTS public.get_my_outings_verified(text,uuid,date,date);
DROP FUNCTION IF EXISTS public.kiosk_outing_punch_verified(text,uuid,text,text,double precision,double precision);
DROP FUNCTION IF EXISTS public.attendance_outing_punch_verified(text,uuid,text,text,double precision,double precision);
DROP FUNCTION IF EXISTS public.attendance_outing_punch_internal(uuid,uuid,text,text,double precision,double precision,text);

DO $$
BEGIN
  IF to_regclass('public.attendance_outings') IS NULL THEN
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.attendance_outings LIMIT 1) THEN
    RAISE NOTICE '171 rollback: attendance_outings 已有資料，保留表與憑證';
  ELSE
    DROP TABLE public.attendance_outings;
  END IF;
END;
$$;
