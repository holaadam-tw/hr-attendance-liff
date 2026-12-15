-- 171：外出／返回打卡憑證。
-- 只新增 attendance_outings；不修改 attendance、工時、請假或薪資資料。
-- 本檔不含 BEGIN／COMMIT，方便部署端自行管理交易。

DO $$
BEGIN
  IF to_regclass('public.employees') IS NULL
     OR to_regclass('public.attendance') IS NULL
     OR to_regclass('public.leave_requests') IS NULL
     OR to_regclass('public.makeup_punch_requests') IS NULL THEN
    RAISE EXCEPTION '171: 前置考勤資料表不完整';
  END IF;
  IF to_regprocedure('public.kiosk_resolve_verified(text)') IS NULL THEN
    RAISE EXCEPTION '171: kiosk_resolve_verified(text) 不存在，請先套用 migration 142';
  END IF;
  IF to_regprocedure('public.has_company_access(text,uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION '171: has_company_access(text,uuid,boolean) 不存在';
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS attendance_outings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  work_date date NOT NULL,
  out_at timestamptz NOT NULL DEFAULT now(),
  return_at timestamptz,
  out_photo_url text,
  out_latitude double precision,
  out_longitude double precision,
  out_source text NOT NULL CHECK (out_source IN ('phone', 'kiosk')),
  return_photo_url text,
  return_latitude double precision,
  return_longitude double precision,
  return_source text CHECK (return_source IN ('phone', 'kiosk')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attendance_outings_return_after_out CHECK (return_at IS NULL OR return_at >= out_at),
  CONSTRAINT attendance_outings_out_latitude_range CHECK (out_latitude IS NULL OR out_latitude BETWEEN -90 AND 90),
  CONSTRAINT attendance_outings_out_longitude_range CHECK (out_longitude IS NULL OR out_longitude BETWEEN -180 AND 180),
  CONSTRAINT attendance_outings_return_latitude_range CHECK (return_latitude IS NULL OR return_latitude BETWEEN -90 AND 90),
  CONSTRAINT attendance_outings_return_longitude_range CHECK (return_longitude IS NULL OR return_longitude BETWEEN -180 AND 180)
);

CREATE UNIQUE INDEX IF NOT EXISTS attendance_outings_one_open_per_day
  ON public.attendance_outings(employee_id, work_date)
  WHERE return_at IS NULL;
CREATE INDEX IF NOT EXISTS attendance_outings_company_work_date_idx
  ON public.attendance_outings(company_id, work_date);

ALTER TABLE attendance_outings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attendance_outings FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.attendance_outing_punch_internal(
  p_employee_id uuid,
  p_company_id uuid,
  p_action text,
  p_photo_url text,
  p_latitude double precision,
  p_longitude double precision,
  p_source text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_employee public.employees%ROWTYPE;
  v_attendance public.attendance%ROWTYPE;
  v_outing public.attendance_outings%ROWTYPE;
  v_now timestamptz := now();
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_work_date date;
  v_leave_status text := 'none';
BEGIN
  IF p_employee_id IS NULL OR p_company_id IS NULL
     OR p_action NOT IN ('out', 'return')
     OR p_source NOT IN ('phone', 'kiosk') THEN
    RETURN jsonb_build_object('success', false, 'error', '外出打卡資料不正確', 'error_code', 'invalid_value');
  END IF;
  IF length(COALESCE(p_photo_url, '')) > 500
     OR (p_latitude IS NOT NULL AND (p_latitude < -90 OR p_latitude > 90))
     OR (p_longitude IS NOT NULL AND (p_longitude < -180 OR p_longitude > 180)) THEN
    RETURN jsonb_build_object('success', false, 'error', '照片或定位資料不正確', 'error_code', 'invalid_value');
  END IF;

  -- 鎖員工列，讓同一員工的連點在部分唯一索引之前就依序處理。
  SELECT e.* INTO v_employee
  FROM public.employees e
  WHERE e.id = p_employee_id AND e.company_id = p_company_id
  FOR UPDATE;

  IF v_employee.id IS NULL OR COALESCE(v_employee.is_active, false) = false
     OR COALESCE(v_employee.status, 'approved') <> 'approved' THEN
    RETURN jsonb_build_object('success', false, 'error', '找不到員工資料，請先完成綁定', 'error_code', 'employee_not_found');
  END IF;
  IF COALESCE(v_employee.is_kiosk, false) THEN
    RETURN jsonb_build_object('success', false, 'error', '公務機帳號不能自己打卡，請使用公務機模式', 'error_code', 'kiosk_employee_must_use_kiosk');
  END IF;
  IF COALESCE(v_employee.no_checkin, false) THEN
    RETURN jsonb_build_object('success', false, 'error', '免打卡人員不需要打外出／返回', 'error_code', 'employee_no_checkin');
  END IF;

  IF p_action = 'out' THEN
    SELECT a.* INTO v_attendance
    FROM public.attendance a
    WHERE a.employee_id = v_employee.id
      AND a.check_in_time IS NOT NULL
      AND a.check_out_time IS NULL
      AND a.check_in_time >= v_now - interval '16 hours'
      AND a.check_in_time <= v_now
    ORDER BY a.check_in_time DESC
    LIMIT 1;

    IF v_attendance.id IS NOT NULL THEN
      v_work_date := v_attendance.date;
    ELSIF EXISTS (
      SELECT 1 FROM public.makeup_punch_requests m
      WHERE m.employee_id = v_employee.id
        AND m.punch_date = v_today
        AND m.punch_type IN ('clock_in', 'check_in')
        AND m.status = 'pending'
    ) AND NOT EXISTS (
      SELECT 1 FROM public.attendance a
      WHERE a.employee_id = v_employee.id
        AND a.date = v_today
        AND a.check_out_time IS NOT NULL
    ) THEN
      v_work_date := v_today;
    ELSE
      IF EXISTS (
        SELECT 1 FROM public.attendance a
        WHERE a.employee_id = v_employee.id
          AND a.date = v_today
          AND a.check_out_time IS NOT NULL
      ) THEN
        RETURN jsonb_build_object('success', false, 'error', '今天已打下班卡', 'error_code', 'already_checked_out');
      END IF;
      RETURN jsonb_build_object('success', false, 'error', '請先打上班卡', 'error_code', 'not_checked_in');
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.attendance_outings o
      WHERE o.employee_id = v_employee.id
        AND o.work_date = v_work_date
        AND o.return_at IS NULL
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', '已在外出中，回來請按返回打卡', 'error_code', 'already_out');
    END IF;

    INSERT INTO public.attendance_outings(
      company_id, employee_id, work_date, out_at,
      out_photo_url, out_latitude, out_longitude, out_source
    ) VALUES (
      p_company_id, v_employee.id, v_work_date, v_now,
      NULLIF(p_photo_url, ''), p_latitude, p_longitude, p_source
    ) RETURNING * INTO v_outing;
  ELSE
    SELECT o.* INTO v_outing
    FROM public.attendance_outings o
    WHERE o.employee_id = v_employee.id
      AND o.company_id = p_company_id
      AND o.return_at IS NULL
      AND o.out_at >= v_now - interval '16 hours'
      AND o.out_at <= v_now
    ORDER BY o.out_at DESC
    LIMIT 1;

    IF v_outing.id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', '今天沒有外出紀錄，下班請按下班打卡', 'error_code', 'no_open_outing');
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.attendance a
      WHERE a.employee_id = v_employee.id
        AND a.date = v_outing.work_date
        AND a.check_out_time IS NOT NULL
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', '今天已打下班卡', 'error_code', 'already_checked_out');
    END IF;

    UPDATE public.attendance_outings o
    SET return_at = v_now,
        return_photo_url = NULLIF(p_photo_url, ''),
        return_latitude = p_latitude,
        return_longitude = p_longitude,
        return_source = p_source,
        updated_at = v_now
    WHERE o.id = v_outing.id AND o.return_at IS NULL
    RETURNING * INTO v_outing;
  END IF;

  SELECT CASE
      WHEN bool_or(lr.status = 'approved') THEN 'approved'
      WHEN bool_or(lr.status = 'pending') THEN 'pending'
      ELSE 'none'
    END
  INTO v_leave_status
  FROM public.leave_requests lr
  WHERE lr.employee_id = v_employee.id
    AND v_outing.work_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
    AND lr.status IN ('approved', 'pending');
  v_leave_status := COALESCE(v_leave_status, 'none');

  RETURN jsonb_build_object(
    'success', true,
    'type', p_action,
    'name', v_employee.name,
    'out_at', v_outing.out_at,
    'return_at', v_outing.return_at,
    'minutes', CASE WHEN v_outing.return_at IS NULL THEN NULL
                    ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_outing.return_at - v_outing.out_at)) / 60))::integer END,
    'leave_status', v_leave_status
  );
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'error', '已在外出中，回來請按返回打卡', 'error_code', 'already_out');
END;
$$;

CREATE OR REPLACE FUNCTION public.attendance_outing_punch_verified(
  p_line_user_id text,
  p_company_id uuid,
  p_action text,
  p_photo_url text DEFAULT NULL,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(e.id ORDER BY e.created_at, e.id) INTO v_ids
  FROM public.employees e
  WHERE e.line_user_id = p_line_user_id
    AND e.company_id = p_company_id
    AND e.is_active = true
    AND COALESCE(e.is_kiosk, false) = false;
  IF COALESCE(array_length(v_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', '找不到公司的在職員工身分', 'error_code', 'employee_not_found');
  END IF;
  IF array_length(v_ids, 1) <> 1 THEN
    RETURN jsonb_build_object('success', false, 'error', '員工身分不唯一，請聯絡管理員', 'error_code', 'ambiguous_employee');
  END IF;
  RETURN public.attendance_outing_punch_internal(
    v_ids[1], p_company_id, p_action, p_photo_url, p_latitude, p_longitude, 'phone'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.kiosk_outing_punch_verified(
  p_line_user_id text,
  p_employee_id uuid,
  p_action text,
  p_photo_url text DEFAULT NULL,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_kiosk_id uuid;
  v_company_id uuid;
BEGIN
  SELECT r.kiosk_id, r.company_id INTO v_kiosk_id, v_company_id
  FROM public.kiosk_resolve_verified(p_line_user_id) r;
  IF v_kiosk_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '此帳號非公務機', 'error_code', 'access_denied');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.employees e
    WHERE e.id = p_employee_id AND e.company_id = v_company_id
      AND e.is_active = true AND COALESCE(e.is_kiosk, false) = false
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', '找不到員工資料', 'error_code', 'employee_not_found');
  END IF;
  RETURN public.attendance_outing_punch_internal(
    p_employee_id, v_company_id, p_action, p_photo_url, p_latitude, p_longitude, 'kiosk'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_outings_verified(
  p_line_user_id text,
  p_company_id uuid,
  p_from date,
  p_to date
) RETURNS TABLE(
  id uuid, employee_id uuid, employee_name text, employee_number text, work_date date,
  out_at timestamptz, return_at timestamptz, out_photo_url text, return_photo_url text,
  out_latitude double precision, out_longitude double precision,
  return_latitude double precision, return_longitude double precision,
  out_source text, return_source text, minutes integer, leave_status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
  v_employee_id uuid;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 61 THEN
    RAISE EXCEPTION '日期範圍最多 62 天' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(e.id ORDER BY e.created_at, e.id) INTO v_ids
  FROM public.employees e
  WHERE e.line_user_id = p_line_user_id AND e.company_id = p_company_id
    AND e.is_active = true AND COALESCE(e.is_kiosk, false) = false;
  IF COALESCE(array_length(v_ids, 1), 0) <> 1 THEN RETURN; END IF;
  v_employee_id := v_ids[1];

  RETURN QUERY
  SELECT o.id, o.employee_id, e.name::text, e.employee_number::text, o.work_date,
         o.out_at, o.return_at, o.out_photo_url, o.return_photo_url,
         o.out_latitude, o.out_longitude, o.return_latitude, o.return_longitude,
         o.out_source, o.return_source,
         CASE WHEN o.return_at IS NULL THEN NULL ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (o.return_at-o.out_at))/60))::integer END,
         CASE WHEN EXISTS (
                  SELECT 1 FROM public.leave_requests lr WHERE lr.employee_id=o.employee_id
                    AND o.work_date BETWEEN lr.start_date AND COALESCE(lr.end_date,lr.start_date)
                    AND lr.status='approved'
              ) THEN 'approved'
              WHEN EXISTS (
                  SELECT 1 FROM public.leave_requests lr WHERE lr.employee_id=o.employee_id
                    AND o.work_date BETWEEN lr.start_date AND COALESCE(lr.end_date,lr.start_date)
                    AND lr.status='pending'
              ) THEN 'pending' ELSE 'none' END
  FROM public.attendance_outings o
  JOIN public.employees e ON e.id=o.employee_id AND e.company_id=o.company_id
  WHERE o.employee_id=v_employee_id AND o.company_id=p_company_id
    AND o.work_date BETWEEN p_from AND p_to
  ORDER BY o.out_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_company_outings_verified(
  p_line_user_id text,
  p_company_id uuid,
  p_from date,
  p_to date
) RETURNS TABLE(
  id uuid, employee_id uuid, employee_name text, employee_number text, work_date date,
  out_at timestamptz, return_at timestamptz, out_photo_url text, return_photo_url text,
  out_latitude double precision, out_longitude double precision,
  return_latitude double precision, return_longitude double precision,
  out_source text, return_source text, minutes integer,
  leave_status text, leave_type text, leave_period text,
  leave_start_time time, leave_end_time time,
  no_leave boolean, not_returned boolean,
  early_out_minutes integer, late_return_minutes integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.has_company_access(p_line_user_id, p_company_id, true) THEN
    RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 61 THEN
    RAISE EXCEPTION '日期範圍最多 62 天' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH base AS (
    SELECT o.*, e.name::text AS employee_name, e.employee_number::text AS employee_number,
      COALESCE(
        st.start_time,
        e.fixed_shift_start,
        (SELECT NULLIF(ss.value #>> '{}','')::time FROM public.system_settings ss
          WHERE ss.company_id=o.company_id
            AND ss.key=CASE WHEN EXTRACT(DOW FROM o.work_date) IN (0,6) THEN 'default_weekend_work_start' ELSE 'default_weekday_work_start' END LIMIT 1),
        (SELECT NULLIF(ss.value #>> '{}','')::time FROM public.system_settings ss
          WHERE ss.company_id=o.company_id AND ss.key='default_work_start' LIMIT 1)
      ) AS shift_start,
      COALESCE(
        st.end_time,
        e.fixed_shift_end,
        (SELECT NULLIF(ss.value #>> '{}','')::time FROM public.system_settings ss
          WHERE ss.company_id=o.company_id
            AND ss.key=CASE WHEN EXTRACT(DOW FROM o.work_date) IN (0,6) THEN 'default_weekend_work_end' ELSE 'default_weekday_work_end' END LIMIT 1),
        (SELECT NULLIF(ss.value #>> '{}','')::time FROM public.system_settings ss
          WHERE ss.company_id=o.company_id AND ss.key='default_work_end' LIMIT 1)
      ) AS shift_end,
      (SELECT NULLIF(ss.value #>> '{}','')::time FROM public.system_settings ss
        WHERE ss.company_id=o.company_id AND ss.key='lunch_break_start' LIMIT 1) AS lunch_start,
      (SELECT NULLIF(ss.value #>> '{}','')::time FROM public.system_settings ss
        WHERE ss.company_id=o.company_id AND ss.key='lunch_break_end' LIMIT 1) AS lunch_end
    FROM public.attendance_outings o
    JOIN public.employees e ON e.id=o.employee_id AND e.company_id=o.company_id
    LEFT JOIN public.schedules s ON s.employee_id=o.employee_id AND s.date=o.work_date AND COALESCE(s.is_off_day,false)=false
    LEFT JOIN public.shift_types st ON st.id=s.shift_type_id
    WHERE o.company_id=p_company_id AND o.work_date BETWEEN p_from AND p_to
  ), chosen AS (
    SELECT b.*, lr.leave_type::text, lr.leave_period::text, lr.leave_start_time, lr.leave_end_time,
           lr.status::text AS matched_leave_status
    FROM base b
    LEFT JOIN LATERAL (
      SELECT x.* FROM public.leave_requests x
      WHERE x.employee_id=b.employee_id
        AND b.work_date BETWEEN x.start_date AND COALESCE(x.end_date,x.start_date)
        AND x.status IN ('approved','pending')
      ORDER BY (x.status='approved') DESC,
        CASE WHEN x.leave_period='hourly' AND x.leave_start_time IS NOT NULL
          THEN ABS(EXTRACT(EPOCH FROM ((b.out_at AT TIME ZONE 'Asia/Taipei')::time - x.leave_start_time)))
          ELSE 0 END,
        x.created_at
      LIMIT 1
    ) lr ON true
  ), expected AS (
    SELECT c.*,
      CASE COALESCE(c.leave_period,'')
        WHEN 'hourly' THEN c.leave_start_time
        WHEN 'am' THEN c.shift_start
        WHEN 'pm' THEN COALESCE(c.lunch_start, time '13:00')
        WHEN 'full_day' THEN c.shift_start
        ELSE NULL
      END AS raw_expected_out,
      CASE COALESCE(c.leave_period,'')
        WHEN 'hourly' THEN c.leave_end_time
        WHEN 'am' THEN COALESCE(c.lunch_end, time '13:00')
        WHEN 'pm' THEN c.shift_end
        WHEN 'full_day' THEN c.shift_end
        ELSE NULL
      END AS raw_expected_return
    FROM chosen c
  ), adjusted AS (
    SELECT x.*,
      CASE WHEN x.lunch_start IS NOT NULL AND x.lunch_end IS NOT NULL
                  AND x.raw_expected_out >= x.lunch_start AND x.raw_expected_out < x.lunch_end
           THEN x.lunch_start ELSE x.raw_expected_out END AS expected_out,
      CASE WHEN x.lunch_start IS NOT NULL AND x.lunch_end IS NOT NULL
                  AND x.raw_expected_return >= x.lunch_start AND x.raw_expected_return < x.lunch_end
           THEN x.lunch_end ELSE x.raw_expected_return END AS expected_return
    FROM expected x
  )
  SELECT a.id, a.employee_id, a.employee_name, a.employee_number, a.work_date,
         a.out_at, a.return_at, a.out_photo_url, a.return_photo_url,
         a.out_latitude, a.out_longitude, a.return_latitude, a.return_longitude,
         a.out_source, a.return_source,
         CASE WHEN a.return_at IS NULL THEN NULL ELSE GREATEST(0,FLOOR(EXTRACT(EPOCH FROM (a.return_at-a.out_at))/60))::integer END,
         COALESCE(a.matched_leave_status,'none'), a.leave_type, a.leave_period,
         a.leave_start_time, a.leave_end_time,
         a.matched_leave_status IS NULL,
         a.return_at IS NULL AND (
           a.out_at < now()-interval '16 hours' OR EXISTS (
             SELECT 1 FROM public.attendance att
             WHERE att.employee_id=a.employee_id AND att.date=a.work_date AND att.check_out_time IS NOT NULL
           )
         ),
         CASE WHEN a.expected_out IS NULL THEN NULL
              ELSE GREATEST(0,FLOOR(EXTRACT(EPOCH FROM ((a.work_date+a.expected_out) - (a.out_at AT TIME ZONE 'Asia/Taipei')))/60))::integer END,
         CASE WHEN a.return_at IS NULL OR a.expected_return IS NULL THEN NULL
              ELSE GREATEST(0,FLOOR(EXTRACT(EPOCH FROM ((a.return_at AT TIME ZONE 'Asia/Taipei') - (a.work_date+a.expected_return)))/60))::integer END
  FROM adjusted a
  ORDER BY a.out_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.attendance_outing_punch_internal(uuid,uuid,text,text,double precision,double precision,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.attendance_outing_punch_verified(text,uuid,text,text,double precision,double precision)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.kiosk_outing_punch_verified(text,uuid,text,text,double precision,double precision)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_my_outings_verified(text,uuid,date,date)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_company_outings_verified(text,uuid,date,date)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.attendance_outing_punch_verified(text,uuid,text,text,double precision,double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.kiosk_outing_punch_verified(text,uuid,text,text,double precision,double precision) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_my_outings_verified(text,uuid,date,date) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_company_outings_verified(text,uuid,date,date) TO service_role;

DO $$
DECLARE
  v_signature text;
  v_function regprocedure;
  v_internal regprocedure := to_regprocedure('public.attendance_outing_punch_internal(uuid,uuid,text,text,double precision,double precision,text)');
  v_external constant text[] := ARRAY[
    'public.attendance_outing_punch_verified(text,uuid,text,text,double precision,double precision)',
    'public.kiosk_outing_punch_verified(text,uuid,text,text,double precision,double precision)',
    'public.get_my_outings_verified(text,uuid,date,date)',
    'public.get_company_outings_verified(text,uuid,date,date)'
  ];
BEGIN
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid='public.attendance_outings'::regclass) THEN
    RAISE EXCEPTION '171 self-check: attendance_outings RLS 未啟用';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='attendance_outings') THEN
    RAISE EXCEPTION '171 self-check: attendance_outings 不得建立 RLS policy';
  END IF;
  IF has_table_privilege('anon','public.attendance_outings','SELECT')
     OR has_table_privilege('authenticated','public.attendance_outings','SELECT')
     OR has_table_privilege('service_role','public.attendance_outings','SELECT') THEN
    RAISE EXCEPTION '171 self-check: attendance_outings 表權限未收斂';
  END IF;
  IF v_internal IS NULL OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_internal)
     OR (SELECT proconfig FROM pg_proc WHERE oid=v_internal) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
     OR has_function_privilege('anon',v_internal,'EXECUTE')
     OR has_function_privilege('authenticated',v_internal,'EXECUTE')
     OR has_function_privilege('service_role',v_internal,'EXECUTE') THEN
    RAISE EXCEPTION '171 self-check: internal ACL 或設定不正確';
  END IF;
  FOREACH v_signature IN ARRAY v_external LOOP
    v_function := to_regprocedure(v_signature);
    IF v_function IS NULL OR NOT (SELECT prosecdef FROM pg_proc WHERE oid=v_function)
       OR (SELECT proconfig FROM pg_proc WHERE oid=v_function) IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[]
       OR has_function_privilege('anon',v_function,'EXECUTE')
       OR has_function_privilege('authenticated',v_function,'EXECUTE')
       OR NOT has_function_privilege('service_role',v_function,'EXECUTE') THEN
      RAISE EXCEPTION '171 self-check: % ACL 或設定不正確', v_signature;
    END IF;
  END LOOP;
END;
$$;
