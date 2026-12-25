-- 173：會計查看連結（唯讀）
-- 本檔建立 token 管理與五支最小欄位報表 RPC；不修改打卡 RPC、既有 ACL 或既有資料。
-- 另把 get_company_daily_attendance／get_company_monthly_attendance 的計算本體抽成 *_core（結果不變），
-- 讓會計報表與主管畫面用同一套算法（含 170 時數假扣午休、172 請假內到班不算遲到）。
-- 檔內不含 BEGIN/COMMIT，套用時由執行端包交易。

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE public.report_access_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    token_hash BYTEA NOT NULL UNIQUE,
    label TEXT NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    use_count BIGINT NOT NULL DEFAULT 0 CHECK (use_count >= 0)
);

CREATE INDEX report_access_tokens_company_idx
    ON public.report_access_tokens(company_id, created_at DESC);

ALTER TABLE public.report_access_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.report_access_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.report_access_tokens TO service_role;

CREATE OR REPLACE FUNCTION public.admin_report_token_create_verified(
    p_line_user_id TEXT,
    p_company_id UUID,
    p_label TEXT,
    p_expires_days INTEGER DEFAULT 90
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
DECLARE
    v_token TEXT;
    v_id UUID;
    v_expires TIMESTAMPTZ;
    v_created_by UUID;
BEGIN
    IF NOT public.is_company_admin_caller(p_line_user_id, p_company_id) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
    IF p_label IS NULL OR char_length(btrim(p_label)) NOT BETWEEN 1 AND 80 THEN
        RAISE EXCEPTION 'invalid_label' USING ERRCODE = '22023';
    END IF;
    IF p_expires_days IS NULL OR p_expires_days NOT BETWEEN 7 AND 365 THEN
        RAISE EXCEPTION 'invalid_expiry' USING ERRCODE = '22023';
    END IF;

    -- 32 bytes 隨機值轉 URL-safe Base64；明文只在本次建立回傳。
    v_token := rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=');
    v_expires := now() + make_interval(days => p_expires_days);
    SELECT e.id INTO v_created_by
    FROM public.employees e
    WHERE e.company_id = p_company_id
      AND e.line_user_id = p_line_user_id
      AND e.is_active IS TRUE
    ORDER BY (e.role = 'admin') DESC, e.id
    LIMIT 1;

    INSERT INTO public.report_access_tokens(company_id, token_hash, label, expires_at, created_by)
    VALUES (
        p_company_id,
        extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'),
        btrim(p_label),
        v_expires,
        v_created_by
    )
    RETURNING id INTO v_id;

    RETURN jsonb_build_object(
        'id', v_id,
        'label', btrim(p_label),
        'report_token', v_token,
        'expires_at', v_expires
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_report_token_list_verified(
    p_line_user_id TEXT,
    p_company_id UUID
) RETURNS TABLE (
    id UUID,
    label TEXT,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    use_count BIGINT,
    created_at TIMESTAMPTZ,
    is_active BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
    IF NOT public.is_company_admin_caller(p_line_user_id, p_company_id) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT t.id, t.label, t.expires_at, t.revoked_at, t.last_used_at,
           t.use_count, t.created_at,
           (t.revoked_at IS NULL AND t.expires_at > now()) AS is_active
    FROM public.report_access_tokens t
    WHERE t.company_id = p_company_id
    ORDER BY t.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_report_token_revoke_verified(
    p_line_user_id TEXT,
    p_company_id UUID,
    p_token_id UUID
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    IF NOT public.is_company_admin_caller(p_line_user_id, p_company_id) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
    UPDATE public.report_access_tokens t
       SET revoked_at = COALESCE(t.revoked_at, now())
     WHERE t.id = p_token_id AND t.company_id = p_company_id;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'token_not_found' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object('success', true, 'id', p_token_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.report_token_resolve(p_report_token TEXT)
RETURNS TABLE(company_id UUID, token_id UUID, label TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, pg_temp
AS $$
BEGIN
    IF p_report_token IS NULL
       OR char_length(p_report_token) < 43
       OR char_length(p_report_token) > 128
       OR p_report_token !~ '^[A-Za-z0-9_-]+$' THEN
        RETURN;
    END IF;

    RETURN QUERY
    UPDATE public.report_access_tokens t
       SET last_used_at = now(), use_count = t.use_count + 1
     WHERE t.token_hash = extensions.digest(convert_to(p_report_token, 'UTF8'), 'sha256')
       AND t.revoked_at IS NULL
       AND t.expires_at > now()
    RETURNING t.company_id, t.id, t.label;
END;
$$;

-- ===== 共用計算本體：主管日報／月報與會計查看連結用同一套算法 =====
-- 本體逐字取自 172 的 get_company_daily_attendance／get_company_monthly_attendance，只拿掉身分驗證；月報本體另補固定 search_path。
CREATE OR REPLACE FUNCTION public.attendance_company_daily_core(p_company_id uuid, p_date date)
 RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, check_in_time timestamp with time zone, check_out_time timestamp with time zone, is_late boolean, is_early_leave boolean, total_work_hours numeric, check_in_location text, check_out_location text, leave_type text, status text, shift_name text, shift_start time without time zone, shift_end time without time zone, is_off_day boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_weekend_work_enabled BOOLEAN := false;
    v_default_weekday_start TIME;
    v_default_weekday_end TIME;
    v_default_weekend_start TIME;
    v_default_weekend_end TIME;
    v_is_weekend BOOLEAN;
BEGIN
    -- 173：不驗身分；只供已驗身分的 SECURITY DEFINER 函式呼叫（ACL 只給 service_role）。

    v_is_weekend := EXTRACT(DOW FROM p_date) IN (0, 6);

    SELECT NULLIF(value #>> '{}', '')::TIME INTO v_default_weekday_start
    FROM system_settings
    WHERE company_id = p_company_id
      AND key = 'default_weekday_work_start';

    SELECT NULLIF(value #>> '{}', '')::TIME INTO v_default_weekday_end
    FROM system_settings
    WHERE company_id = p_company_id
      AND key = 'default_weekday_work_end';

    SELECT NULLIF(value #>> '{}', '')::TIME INTO v_default_weekend_start
    FROM system_settings
    WHERE company_id = p_company_id
      AND key = 'default_weekend_work_start';

    SELECT NULLIF(value #>> '{}', '')::TIME INTO v_default_weekend_end
    FROM system_settings
    WHERE company_id = p_company_id
      AND key = 'default_weekend_work_end';

    IF v_default_weekday_start IS NULL THEN
        SELECT NULLIF(value #>> '{}', '')::TIME INTO v_default_weekday_start
        FROM system_settings
        WHERE company_id = p_company_id
          AND key = 'default_work_start';
    END IF;

    IF v_default_weekday_end IS NULL THEN
        SELECT NULLIF(value #>> '{}', '')::TIME INTO v_default_weekday_end
        FROM system_settings
        WHERE company_id = p_company_id
          AND key = 'default_work_end';
    END IF;

    v_weekend_work_enabled := v_default_weekend_start IS NOT NULL
        OR v_default_weekend_end IS NOT NULL;

    RETURN QUERY
    SELECT
        e.id AS employee_id,
        e.name::TEXT AS employee_name,
        COALESCE(e.department, '')::TEXT AS department,
        COALESCE(e."position", '')::TEXT AS "position",
        a.check_in_time,
        a.check_out_time,
        public.attendance_is_late_after_leave(a.employee_id, a.date, a.check_in_time, a.is_late) AS is_late,
        COALESCE(a.is_early_leave, false) AS is_early_leave,
        COALESCE(a.total_work_hours, 0) AS total_work_hours,
        COALESCE(a.check_in_location, '')::TEXT AS check_in_location,
        COALESCE(a.check_out_location, '')::TEXT AS check_out_location,
        lr.leave_type::TEXT,
        CASE
            WHEN sch.id IS NOT NULL AND COALESCE(sch.is_off_day, false) = true THEN 'off_day'
            WHEN lr.id IS NOT NULL
                 AND NOT (sch.id IS NULL AND v_is_weekend AND NOT v_weekend_work_enabled)
                 THEN 'on_leave'
            WHEN a.check_in_time IS NOT NULL AND a.check_out_time IS NOT NULL THEN 'completed'
            WHEN a.check_in_time IS NOT NULL THEN 'working'
            WHEN (
                sch.id IS NOT NULL AND COALESCE(sch.is_off_day, false) = false
            ) OR (
                sch.id IS NULL
                AND (NOT v_is_weekend OR v_weekend_work_enabled)
            ) THEN
                CASE
                    WHEN p_date < (now() AT TIME ZONE 'Asia/Taipei')::DATE THEN 'absent'
                    ELSE 'not_checked'
                END
            ELSE 'off_day'
        END::TEXT AS status,
        CASE
            WHEN sch.id IS NOT NULL AND COALESCE(sch.is_off_day, false) = true THEN '休假'
            WHEN st.name IS NOT NULL THEN st.name::TEXT
            WHEN COALESCE(e.shift_mode, 'fixed') = 'fixed' AND e.fixed_shift_start IS NOT NULL THEN '固定班'
            WHEN sch.id IS NULL AND (NOT v_is_weekend OR v_weekend_work_enabled) THEN '預設班'
            ELSE '未排'
        END::TEXT AS shift_name,
        CASE
            WHEN st.start_time IS NOT NULL THEN st.start_time
            WHEN COALESCE(e.shift_mode, 'fixed') = 'fixed' AND e.fixed_shift_start IS NOT NULL THEN e.fixed_shift_start
            WHEN sch.id IS NULL AND v_is_weekend AND v_weekend_work_enabled THEN COALESCE(v_default_weekend_start, v_default_weekday_start)
            WHEN sch.id IS NULL AND NOT v_is_weekend THEN v_default_weekday_start
            ELSE NULL
        END AS shift_start,
        CASE
            WHEN st.end_time IS NOT NULL THEN st.end_time
            WHEN COALESCE(e.shift_mode, 'fixed') = 'fixed' AND e.fixed_shift_end IS NOT NULL THEN e.fixed_shift_end
            WHEN sch.id IS NULL AND v_is_weekend AND v_weekend_work_enabled THEN COALESCE(v_default_weekend_end, v_default_weekday_end)
            WHEN sch.id IS NULL AND NOT v_is_weekend THEN v_default_weekday_end
            ELSE NULL
        END AS shift_end,
        CASE
            WHEN sch.id IS NOT NULL THEN COALESCE(sch.is_off_day, false)
            WHEN sch.id IS NULL AND v_is_weekend AND NOT v_weekend_work_enabled THEN true
            ELSE false
        END AS is_off_day
    FROM employees e
    LEFT JOIN attendance a
        ON a.employee_id = e.id AND a.date = p_date
    LEFT JOIN LATERAL (
        SELECT lr2.id, lr2.leave_type
        FROM leave_requests lr2
        WHERE lr2.employee_id = e.id
          AND lr2.status = 'approved'
          AND p_date BETWEEN lr2.start_date AND lr2.end_date
        LIMIT 1
    ) lr ON true
    LEFT JOIN schedules sch
        ON sch.employee_id = e.id AND sch.date = p_date
    LEFT JOIN shift_types st
        ON st.id = sch.shift_type_id
    WHERE e.company_id = p_company_id
      AND (e.status IS NULL OR e.status != 'resigned' OR e.resigned_date >= p_date)
      AND (
          COALESCE(e.no_checkin, false) = false
          OR a.check_in_time IS NOT NULL
          OR a.check_out_time IS NOT NULL
      )
    ORDER BY
        CASE
            WHEN a.check_in_time IS NOT NULL AND a.check_out_time IS NULL THEN 0
            WHEN a.check_in_time IS NULL AND lr.id IS NULL THEN 1
            WHEN public.attendance_is_late_after_leave(a.employee_id, a.date, a.check_in_time, a.is_late) THEN 2
            WHEN lr.id IS NOT NULL THEN 3
            ELSE 4
        END,
        e.department,
        e.name;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.attendance_company_monthly_core(p_company_id uuid, p_year integer, p_month integer)
 RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, expected_days integer, actual_days integer, late_days integer, early_leave_days integer, leave_days double precision, absent_days double precision, total_work_hours numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_start DATE;
    v_end DATE;
    v_today DATE;
    v_benmi_company_id CONSTANT UUID := 'fb1f6b5f-dcd5-4262-a7de-e7c357662639'::UUID;
    v_is_scheduled_payroll BOOLEAN := false;
    v_weekend_work_enabled BOOLEAN := false;
BEGIN

    -- 173：不驗身分；只供已驗身分的 SECURITY DEFINER 函式呼叫（ACL 只給 service_role）。
    v_start := make_date(p_year, p_month, 1);
    v_end := (v_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE;
    v_today := (now() AT TIME ZONE 'Asia/Taipei')::DATE;
    IF v_end > v_today THEN v_end := v_today; END IF;

    v_is_scheduled_payroll := p_company_id = v_benmi_company_id;

    SELECT EXISTS (
        SELECT 1
        FROM system_settings ss
        WHERE ss.company_id = p_company_id
          AND ss.key IN ('default_weekend_work_start', 'default_weekend_work_end')
          AND COALESCE(ss.value #>> '{}', '') <> ''
    ) INTO v_weekend_work_enabled;

    RETURN QUERY
    WITH employee_days AS (
        SELECT
            e.id AS emp_id,
            d::DATE AS work_date,
            (
                EXISTS (
                    SELECT 1
                    FROM schedules s
                    WHERE s.employee_id = e.id
                      AND s.date = d::DATE
                      AND COALESCE(s.is_off_day, false) = false
                )
                OR (
                    NOT EXISTS (
                        SELECT 1
                        FROM schedules s
                        WHERE s.employee_id = e.id
                          AND s.date = d::DATE
                    )
                    AND (
                        EXTRACT(DOW FROM d::DATE) NOT IN (0, 6)
                        OR v_weekend_work_enabled
                    )
                    -- 118：無排班的公司假日不列應出勤（請假天數同步不計）
                    AND NOT public.is_company_holiday(p_company_id, d::DATE)
                )
            ) AS is_workday
        FROM employees e
        CROSS JOIN generate_series(v_start, v_end, '1 day') d
        WHERE e.company_id = p_company_id
          AND COALESCE(e.status, 'approved') IN ('approved', 'resigned')
          AND COALESCE(e.no_checkin, false) = false
    ),
    expected_by_employee AS (
        SELECT
            emp_id,
            COUNT(*)::INTEGER AS days
        FROM employee_days ed
        WHERE ed.is_workday
        GROUP BY emp_id
    ),
    actual_by_employee AS (
        SELECT
            a.employee_id AS emp_id,
            COUNT(*)::INTEGER AS days
        FROM attendance a
        WHERE EXTRACT(YEAR FROM a.date) = p_year
          AND EXTRACT(MONTH FROM a.date) = p_month
          AND a.check_in_time IS NOT NULL
        GROUP BY a.employee_id
    ),
    leave_by_employee AS (
        -- 095：只計工作日；120：整天 1、半天 0.5、時數假 hours/8，同一天多張假單合計上限 1
        SELECT
            x.emp_id,
            SUM(LEAST(1.0, x.day_frac))::double precision AS days
        FROM (
            SELECT
                ed.emp_id,
                ed.work_date,
                SUM(
                    CASE COALESCE(lr.leave_period, 'full_day')
                        WHEN 'am' THEN 0.5
                        WHEN 'pm' THEN 0.5
                        WHEN 'hourly' THEN ROUND(COALESCE(
                            public.hourly_leave_net_minutes(p_company_id, lr.start_date, lr.leave_start_time, lr.leave_end_time),
                            lr.leave_hours * 60, 0) / 480.0, 2)
                        ELSE 1.0
                    END
                ) AS day_frac
            FROM employee_days ed
            JOIN leave_requests lr
              ON lr.employee_id = ed.emp_id
             AND lr.status = 'approved'
             AND ed.work_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
            WHERE ed.is_workday
            GROUP BY ed.emp_id, ed.work_date
        ) x
        GROUP BY x.emp_id
    )
    SELECT
        e.id AS employee_id,
        e.name::TEXT AS employee_name,
        COALESCE(e.department, '')::TEXT AS department,
        COALESCE(e."position", '')::TEXT AS "position",
        CASE
            WHEN v_is_scheduled_payroll THEN NULL::INTEGER
            ELSE COALESCE(exp.days, 0)
        END AS expected_days,
        COALESCE(act.days, 0) AS actual_days,
        (SELECT COUNT(*)::INTEGER FROM attendance a2
         WHERE a2.employee_id = e.id
           AND EXTRACT(YEAR FROM a2.date) = p_year
           AND EXTRACT(MONTH FROM a2.date) = p_month
           AND public.attendance_is_late_after_leave(a2.employee_id, a2.date, a2.check_in_time, a2.is_late)
           AND NOT public.is_makeup_location(a2.check_in_location)) AS late_days,
        (SELECT COUNT(*)::INTEGER FROM attendance a2
         WHERE a2.employee_id = e.id
           AND EXTRACT(YEAR FROM a2.date) = p_year
           AND EXTRACT(MONTH FROM a2.date) = p_month
           AND a2.is_early_leave = true
           AND NOT public.is_makeup_location(a2.check_out_location)) AS early_leave_days,
        COALESCE(lv.days, 0)::double precision AS leave_days,
        CASE
            WHEN v_is_scheduled_payroll THEN NULL::double precision
            ELSE GREATEST(0, COALESCE(exp.days, 0) - COALESCE(act.days, 0) - COALESCE(lv.days, 0))::double precision
        END AS absent_days,
        COALESCE(
            (SELECT SUM(calc_payable_work_hours(a2.id))
             FROM attendance a2
             WHERE a2.employee_id = e.id
               AND EXTRACT(YEAR FROM a2.date) = p_year
               AND EXTRACT(MONTH FROM a2.date) = p_month
               AND a2.total_work_hours > 0),
            0
        ) AS total_work_hours
    FROM employees e
    LEFT JOIN expected_by_employee exp ON exp.emp_id = e.id
    LEFT JOIN actual_by_employee act ON act.emp_id = e.id
    LEFT JOIN leave_by_employee lv ON lv.emp_id = e.id
    WHERE e.company_id = p_company_id
      AND COALESCE(e.status, 'approved') IN ('approved', 'resigned')
      AND COALESCE(e.no_checkin, false) = false
    ORDER BY e.is_active DESC, e.department, e.name;
END;
$function$
;

REVOKE ALL ON FUNCTION public.attendance_company_daily_core(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.attendance_company_monthly_core(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_company_daily_core(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.attendance_company_monthly_core(uuid, integer, integer) TO service_role;

-- 主管用的兩支：驗身分後呼叫共用本體。CREATE OR REPLACE 保留原有 ACL，_verified 包裝不用動。
CREATE OR REPLACE FUNCTION public.get_company_daily_attendance(p_company_id uuid, p_date date, p_line_user_id text DEFAULT NULL::text)
 RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, check_in_time timestamp with time zone, check_out_time timestamp with time zone, is_late boolean, is_early_leave boolean, total_work_hours numeric, check_in_location text, check_out_location text, leave_type text, status text, shift_name text, shift_start time without time zone, shift_end time without time zone, is_off_day boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    -- 呼叫者必須具備目前公司的考勤管理權限。
    IF NOT has_company_access(p_line_user_id, p_company_id, true) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
    -- 173：計算本體移到 attendance_company_daily_core（與會計查看連結共用，結果不變）
    RETURN QUERY SELECT * FROM public.attendance_company_daily_core(p_company_id, p_date);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_company_monthly_attendance(p_company_id uuid, p_year integer, p_month integer, p_line_user_id text DEFAULT NULL::text)
 RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, expected_days integer, actual_days integer, late_days integer, early_leave_days integer, leave_days double precision, absent_days double precision, total_work_hours numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
BEGIN
    -- 100: 呼叫者身分驗證（必填）。未帶或非該公司有權者一律擋下。
    IF NOT has_company_access(p_line_user_id, p_company_id, true) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
    -- 173：計算本體移到 attendance_company_monthly_core（與會計查看連結共用，結果不變）
    RETURN QUERY SELECT * FROM public.attendance_company_monthly_core(p_company_id, p_year, p_month);
END;
$function$
;

-- 今日出勤：與主管日報同一份計算（attendance_company_daily_core），只挑畫面用到的欄位；
-- 不回 GPS／照片／裝置／聯絡資料。daily_leave 補上當日核准／待審假單（主管頁另由 get_public_today_leave_employees 取得）。
CREATE OR REPLACE FUNCTION public.report_daily_attendance(p_company_id UUID, p_date DATE)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_rows JSONB;
    v_company_name TEXT;
BEGIN
    SELECT c.name INTO v_company_name FROM public.companies c WHERE c.id = p_company_id;
    IF v_company_name IS NULL THEN RETURN NULL; END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'employee_id', d.employee_id,
        'employee_name', d.employee_name,
        'department', d.department,
        'position', d."position",
        'check_in_time', d.check_in_time,
        'check_out_time', d.check_out_time,
        'is_late', COALESCE(d.is_late, false),
        'is_early_leave', d.is_early_leave,
        'total_work_hours', d.total_work_hours,
        'status', d.status,
        'shift_name', d.shift_name,
        'shift_start', d.shift_start,
        'shift_end', d.shift_end,
        'is_off_day', d.is_off_day,
        'daily_leave', CASE WHEN l.id IS NULL THEN NULL ELSE jsonb_build_object(
            'employee_id', d.employee_id, 'leave_type', l.leave_type,
            'leave_period', COALESCE(l.leave_period, 'full_day'), 'status', l.status) END
      ) ORDER BY d.ordinality), '[]'::jsonb)
      INTO v_rows
    FROM public.attendance_company_daily_core(p_company_id, p_date) WITH ORDINALITY AS d
    LEFT JOIN LATERAL (
        SELECT lr.id, lr.leave_type, lr.leave_period, lr.status
        FROM public.leave_requests lr
        WHERE lr.employee_id = d.employee_id
          AND lr.status IN ('approved', 'pending')
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
        ORDER BY (lr.status = 'approved') DESC, lr.created_at
        LIMIT 1
    ) l ON true;

    RETURN jsonb_build_object('company_id', p_company_id, 'company_name', v_company_name, 'rows', v_rows);
END;
$$;

-- 月報：主表與主管月報同一份計算（attendance_company_monthly_core）；請假、假日、展開明細、
-- 計算用公司設定（週末上班、午休、遲到容忍）一次回傳，前端與主管頁走同一段套用邏輯。
CREATE OR REPLACE FUNCTION public.report_monthly_attendance(p_company_id UUID, p_year INTEGER, p_month INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
    v_start DATE;
    v_end DATE;
    v_today DATE := (now() AT TIME ZONE 'Asia/Taipei')::DATE;
    v_rows JSONB;
    v_leaves JSONB;
    v_holidays JSONB;
    v_attendance JSONB;
    v_settings JSONB;
BEGIN
    IF p_year NOT BETWEEN 2000 AND 2100 OR p_month NOT BETWEEN 1 AND 12 THEN
        RAISE EXCEPTION 'invalid_month' USING ERRCODE = '22023';
    END IF;
    v_start := make_date(p_year, p_month, 1);
    v_end := (v_start + interval '1 month - 1 day')::DATE;
    IF v_end > v_today THEN v_end := v_today; END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'employee_id', m.employee_id, 'employee_name', m.employee_name, 'department', m.department,
        'expected_days', m.expected_days, 'actual_days', m.actual_days,
        'late_days', m.late_days, 'early_leave_days', m.early_leave_days,
        'leave_days', m.leave_days, 'absent_days', m.absent_days,
        'total_work_hours', m.total_work_hours
      ) ORDER BY m.ordinality), '[]'::jsonb)
      INTO v_rows
    FROM public.attendance_company_monthly_core(p_company_id, p_year, p_month) WITH ORDINALITY AS m;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('key', ss.key, 'value', ss.value) ORDER BY ss.key), '[]'::jsonb)
      INTO v_settings
    FROM public.system_settings ss
    WHERE ss.company_id = p_company_id
      AND ss.key IN ('default_weekend_work_start', 'default_weekend_work_end',
                     'lunch_break_start', 'lunch_break_end', 'late_threshold_minutes');

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id',lr.id,'employee_id',lr.employee_id,'employee_name',e.name,'leave_type',lr.leave_type,
      'leave_period',COALESCE(lr.leave_period,'full_day'),'days',lr.days,'leave_hours',lr.leave_hours,
      'leave_start_time',lr.leave_start_time,'leave_end_time',lr.leave_end_time,
      'start_date',lr.start_date,'end_date',lr.end_date,'status',lr.status)
      ORDER BY lr.start_date,e.employee_number),'[]'::jsonb)
      INTO v_leaves
    FROM public.leave_requests lr JOIN public.employees e ON e.id=lr.employee_id AND e.company_id=p_company_id
    WHERE lr.start_date <= v_end AND COALESCE(lr.end_date,lr.start_date) >= v_start
      AND lr.status IN ('approved','pending');

    SELECT COALESCE(jsonb_agg(jsonb_build_object('holiday_date',h.holiday_date,'holiday_name',h.holiday_name)
      ORDER BY h.holiday_date),'[]'::jsonb) INTO v_holidays
    FROM public.holidays h WHERE h.company_id=p_company_id AND h.holiday_date BETWEEN v_start AND v_end;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'employee_id',a.employee_id,'date',a.date,'check_in_time',a.check_in_time,
      'check_out_time',a.check_out_time,'is_late',COALESCE(a.is_late,false),
      'is_early_leave',COALESCE(a.is_early_leave,false),'total_work_hours',COALESCE(a.total_work_hours,0))
      ORDER BY a.date),'[]'::jsonb) INTO v_attendance
    FROM public.attendance a JOIN public.employees e ON e.id=a.employee_id AND e.company_id=p_company_id
    WHERE a.date BETWEEN v_start AND v_end;

    RETURN jsonb_build_object('rows',v_rows,'leaves',v_leaves,'holidays',v_holidays,
      'attendance',v_attendance,'settings',v_settings);
END;
$$;

CREATE OR REPLACE FUNCTION public.report_weekly_schedules(p_company_id UUID, p_start_date DATE)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
SELECT jsonb_build_object(
  'employees', COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id',e.id,'name',e.name,'department',COALESCE(e.department,''),'shift_mode',COALESCE(e.shift_mode,'fixed'),
    'fixed_shift_start',e.fixed_shift_start,'fixed_shift_end',e.fixed_shift_end) ORDER BY e.department,e.name)
    FROM public.employees e WHERE e.company_id=p_company_id AND e.is_active IS TRUE AND COALESCE(e.status,'approved')='approved'),'[]'::jsonb),
  'schedules', COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'employee_id',s.employee_id,'date',s.date,'shift_type_id',s.shift_type_id,'is_off_day',COALESCE(s.is_off_day,false)))
    FROM public.schedules s JOIN public.employees e ON e.id=s.employee_id AND e.company_id=p_company_id
    WHERE s.date BETWEEN p_start_date AND p_start_date+6),'[]'::jsonb),
  'shift_types', COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id',st.id,'name',st.name,'start_time',st.start_time,'end_time',st.end_time,'is_overnight',COALESCE(st.is_overnight,false)))
    FROM public.shift_types st WHERE st.company_id=p_company_id OR st.company_id IS NULL),'[]'::jsonb)
)
$$;

CREATE OR REPLACE FUNCTION public.report_pending_makeups(p_company_id UUID)
RETURNS TABLE(id UUID, employee_id UUID, employee_name TEXT, department TEXT, punch_date DATE, punch_type TEXT, punch_time TIME, status TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
SELECT r.id,r.employee_id,e.name::TEXT,COALESCE(e.department,'')::TEXT,
       r.punch_date,r.punch_type::TEXT,r.punch_time,r.status::TEXT
FROM public.makeup_punch_requests r
JOIN public.employees e ON e.id=r.employee_id AND e.company_id=p_company_id
WHERE r.status='pending'
ORDER BY r.created_at DESC
$$;

CREATE OR REPLACE FUNCTION public.report_anomalies(p_company_id UUID)
RETURNS TABLE(id UUID, date DATE, employee_id UUID, employee_name TEXT, employee_number TEXT,
  department TEXT, anomaly_type TEXT, missing_minutes INTEGER, status TEXT, notify_count INTEGER,
  notified_at TIMESTAMPTZ, resolution TEXT, resolved_at TIMESTAMPTZ, days_outstanding INTEGER, pending_action TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
SELECT an.id,an.date,an.employee_id,e.name::TEXT,e.employee_number::TEXT,COALESCE(e.department,'')::TEXT,
  an.anomaly_type::TEXT,COALESCE((an.details->>'missing_minutes')::INTEGER,0),an.status::TEXT,
  COALESCE(an.notify_count,0),an.notified_at,an.resolution::TEXT,an.resolved_at,
  ((now() AT TIME ZONE 'Asia/Taipei')::DATE-an.date)::INTEGER,
  CASE WHEN an.status='resolved' THEN NULL
       WHEN EXISTS(SELECT 1 FROM public.makeup_punch_requests m WHERE m.employee_id=an.employee_id AND m.punch_date=an.date AND m.status='pending') THEN 'makeup_pending'
       WHEN EXISTS(SELECT 1 FROM public.leave_requests lr WHERE lr.employee_id=an.employee_id AND lr.status='pending' AND an.date BETWEEN lr.start_date AND COALESCE(lr.end_date,lr.start_date)) THEN 'leave_pending'
       ELSE 'awaiting_employee' END::TEXT
FROM public.attendance_anomalies an
JOIN public.employees e ON e.id=an.employee_id AND e.company_id=an.company_id
WHERE an.company_id=p_company_id AND (an.status='pending' OR an.resolved_at>=now()-interval '7 days')
ORDER BY (an.status='pending') DESC,an.date DESC,e.employee_number
$$;

REVOKE ALL ON FUNCTION public.admin_report_token_create_verified(TEXT, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_report_token_list_verified(TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_report_token_revoke_verified(TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_token_resolve(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_daily_attendance(UUID, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_monthly_attendance(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_weekly_schedules(UUID, DATE) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_pending_makeups(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.report_anomalies(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_report_token_create_verified(TEXT, UUID, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_report_token_list_verified(TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_report_token_revoke_verified(TEXT, UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_token_resolve(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_daily_attendance(UUID, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_monthly_attendance(UUID, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_weekly_schedules(UUID, DATE) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_pending_makeups(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.report_anomalies(UUID) TO service_role;

DO $$
DECLARE v_name TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'admin_report_token_create_verified','admin_report_token_list_verified','admin_report_token_revoke_verified',
    'report_token_resolve','report_daily_attendance','report_monthly_attendance','report_weekly_schedules',
    'report_pending_makeups','report_anomalies','attendance_company_daily_core','attendance_company_monthly_core'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname=v_name AND NOT p.prosecdef) THEN
      RAISE EXCEPTION '173 self-check: % is not SECURITY DEFINER', v_name;
    END IF;
  END LOOP;
  IF has_table_privilege('anon','public.report_access_tokens','SELECT')
     OR has_table_privilege('authenticated','public.report_access_tokens','SELECT') THEN
    RAISE EXCEPTION '173 self-check: report_access_tokens public ACL';
  END IF;
  -- 共用本體不能給前端直接呼叫；主管兩支必須經由本體計算（避免日後只改一邊）
  IF has_function_privilege('anon','public.attendance_company_daily_core(uuid,date)','EXECUTE')
     OR has_function_privilege('authenticated','public.attendance_company_daily_core(uuid,date)','EXECUTE')
     OR has_function_privilege('anon','public.attendance_company_monthly_core(uuid,integer,integer)','EXECUTE')
     OR has_function_privilege('authenticated','public.attendance_company_monthly_core(uuid,integer,integer)','EXECUTE') THEN
    RAISE EXCEPTION '173 self-check: core function public ACL';
  END IF;
  IF POSITION('attendance_company_daily_core' IN pg_get_functiondef('public.get_company_daily_attendance(uuid,date,text)'::regprocedure)) = 0
     OR POSITION('attendance_company_monthly_core' IN pg_get_functiondef('public.get_company_monthly_attendance(uuid,integer,integer,text)'::regprocedure)) = 0
     OR POSITION('attendance_company_daily_core' IN pg_get_functiondef('public.report_daily_attendance(uuid,date)'::regprocedure)) = 0
     OR POSITION('attendance_company_monthly_core' IN pg_get_functiondef('public.report_monthly_attendance(uuid,integer,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '173 self-check: shared core not wired';
  END IF;
  IF POSITION('attendance_is_late_after_leave' IN pg_get_functiondef('public.attendance_company_daily_core(uuid,date)'::regprocedure)) = 0
     OR POSITION('attendance_is_late_after_leave' IN pg_get_functiondef('public.attendance_company_monthly_core(uuid,integer,integer)'::regprocedure)) = 0
     OR POSITION('hourly_leave_net_minutes' IN pg_get_functiondef('public.attendance_company_monthly_core(uuid,integer,integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '173 self-check: core missing 170/172 logic';
  END IF;
END $$;
