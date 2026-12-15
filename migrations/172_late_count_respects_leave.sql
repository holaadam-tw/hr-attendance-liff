-- migration 172：已核准請假時間內到班，不計遲到次數。
-- 正式函式均取自 LIVE_DEFS.sql；除遲到讀取點外，其餘邏輯、簽名、回傳欄位與 ACL 不變。

-- 172：已核准請假順延應到時間；只影響讀取與統計，不改 attendance。
CREATE OR REPLACE FUNCTION public.attendance_is_late_after_leave(
    p_employee_id UUID,
    p_date DATE,
    p_check_in_time TIMESTAMPTZ,
    p_is_late BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_employee RECORD;
    v_schedule RECORD;
    v_leave RECORD;
    v_shift_start TIME;
    v_shift_end TIME;
    v_weekend_start TIME;
    v_weekend_end TIME;
    v_lunch_start TIME;
    v_lunch_end TIME;
    v_late_tolerance INTEGER := 5;
    v_is_weekend BOOLEAN;
    v_covered_until TIME;
    v_check_in_local TIMESTAMP;
    v_late_raw INTEGER;
BEGIN
    -- 本 helper 只能把既有 true 排除，絕不把 false／NULL 變成 true。
    IF p_is_late IS DISTINCT FROM true THEN
        RETURN false;
    END IF;
    IF p_employee_id IS NULL OR p_date IS NULL OR p_check_in_time IS NULL THEN
        RETURN true;
    END IF;

    SELECT e.company_id, e.shift_mode, e.fixed_shift_start, e.fixed_shift_end
    INTO v_employee
    FROM public.employees e
    WHERE e.id = p_employee_id;

    IF v_employee.company_id IS NULL THEN
        RETURN true;
    END IF;

    -- 全日核准假完整覆蓋；pending／rejected／cancelled 不會進入。
    IF EXISTS (
        SELECT 1
        FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id
          AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND COALESCE(lr.leave_period, 'full_day') = 'full_day'
    ) THEN
        RETURN false;
    END IF;

    -- 班別來源逐字對齊 calculate_missing_work_hours：排班 → 固定班 → 公司預設。
    SELECT s.id,
           COALESCE(s.is_off_day, false) AS is_off_day,
           st.start_time,
           st.end_time,
           COALESCE(st.is_overnight, false) AS is_overnight
    INTO v_schedule
    FROM public.schedules s
    LEFT JOIN public.shift_types st ON st.id = s.shift_type_id
    WHERE s.employee_id = p_employee_id
      AND s.date = p_date
    LIMIT 1;

    IF v_schedule.id IS NOT NULL AND v_schedule.is_off_day THEN
        RETURN true;
    END IF;
    IF COALESCE(v_schedule.is_overnight, false) THEN
        RETURN true;
    END IF;

    SELECT NULLIF(ss.value #>> '{}', '')::TIME
    INTO v_weekend_start
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id
      AND ss.key = 'default_weekend_work_start';

    SELECT NULLIF(ss.value #>> '{}', '')::TIME
    INTO v_weekend_end
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id
      AND ss.key = 'default_weekend_work_end';

    v_is_weekend := EXTRACT(DOW FROM p_date) IN (0, 6);
    IF v_schedule.id IS NULL
       AND v_is_weekend
       AND v_weekend_start IS NULL
       AND v_weekend_end IS NULL THEN
        RETURN true;
    END IF;

    v_shift_start := v_schedule.start_time;
    v_shift_end := v_schedule.end_time;
    IF v_shift_start IS NULL THEN v_shift_start := v_employee.fixed_shift_start; END IF;
    IF v_shift_end IS NULL THEN v_shift_end := v_employee.fixed_shift_end; END IF;

    IF v_schedule.id IS NULL AND v_is_weekend THEN
        v_shift_start := COALESCE(v_weekend_start, v_shift_start);
        v_shift_end := COALESCE(v_weekend_end, v_shift_end);
    END IF;

    IF v_shift_start IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME
        INTO v_shift_start
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id
          AND ss.key = CASE
              WHEN v_is_weekend THEN 'default_weekend_work_start'
              ELSE 'default_weekday_work_start'
          END;
    END IF;
    IF v_shift_end IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME
        INTO v_shift_end
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id
          AND ss.key = CASE
              WHEN v_is_weekend THEN 'default_weekend_work_end'
              ELSE 'default_weekday_work_end'
          END;
    END IF;
    IF v_shift_start IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME
        INTO v_shift_start
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id
          AND ss.key = 'default_work_start';
    END IF;
    IF v_shift_end IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME
        INTO v_shift_end
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id
          AND ss.key = 'default_work_end';
    END IF;

    -- 無法判斷或跨夜班時保留原旗標。
    IF v_shift_start IS NULL OR v_shift_end IS NULL OR v_shift_end <= v_shift_start THEN
        RETURN true;
    END IF;

    SELECT NULLIF(ss.value #>> '{}', '')::TIME
    INTO v_lunch_start
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id
      AND ss.key = 'lunch_break_start';

    SELECT NULLIF(ss.value #>> '{}', '')::TIME
    INTO v_lunch_end
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id
      AND ss.key = 'lunch_break_end';

    SELECT COALESCE(NULLIF(ss.value #>> '{}', '')::INTEGER, 5)
    INTO v_late_tolerance
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id
      AND ss.key = 'late_threshold_minutes';
    v_late_tolerance := COALESCE(v_late_tolerance, 5);

    v_covered_until := v_shift_start;
    IF EXISTS (
        SELECT 1
        FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id
          AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND lr.leave_period = 'am'
    ) THEN
        v_covered_until := GREATEST(v_covered_until, TIME '13:00');
    END IF;

    FOR v_leave IN
        SELECT lr.leave_start_time, lr.leave_end_time
        FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id
          AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND lr.leave_period = 'hourly'
          AND lr.leave_start_time IS NOT NULL
          AND lr.leave_end_time IS NOT NULL
        ORDER BY lr.leave_start_time
    LOOP
        IF v_leave.leave_start_time <= v_covered_until
           AND v_leave.leave_end_time > v_covered_until THEN
            v_covered_until := v_leave.leave_end_time;
        END IF;
    END LOOP;

    -- 假單結束落在午休內（含等於午休開始）時，午休結束才需到班。
    IF v_covered_until > v_shift_start
       AND v_lunch_start IS NOT NULL
       AND v_lunch_end IS NOT NULL
       AND v_covered_until >= v_lunch_start
       AND v_covered_until < v_lunch_end THEN
        v_covered_until := v_lunch_end;
    END IF;

    -- 假單沒有順延應到時間時，保留原 is_late。
    IF v_covered_until <= v_shift_start THEN
        RETURN true;
    END IF;

    v_check_in_local := p_check_in_time AT TIME ZONE 'Asia/Taipei';
    v_late_raw := GREATEST(
        0,
        FLOOR(EXTRACT(EPOCH FROM (v_check_in_local - (p_date + v_covered_until))) / 60)
    )::INTEGER;

    RETURN v_late_raw > v_late_tolerance;
END;
$function$
;

REVOKE ALL ON FUNCTION public.attendance_is_late_after_leave(UUID, DATE, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.attendance_is_late_after_leave(UUID, DATE, TIMESTAMPTZ, BOOLEAN) FROM anon;
REVOKE ALL ON FUNCTION public.attendance_is_late_after_leave(UUID, DATE, TIMESTAMPTZ, BOOLEAN) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_is_late_after_leave(UUID, DATE, TIMESTAMPTZ, BOOLEAN) TO service_role;

COMMENT ON FUNCTION public.attendance_is_late_after_leave(UUID, DATE, TIMESTAMPTZ, BOOLEAN)
IS '172：讀取考勤時依已核准假單順延應到時間，不修改 attendance。';

CREATE OR REPLACE FUNCTION public.get_my_year_end_stats(p_line_user_id text, p_year integer)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_employee_id UUID;
    v_hire_date DATE;
    v_months_worked NUMERIC;
    v_total_attendance_days INTEGER;
    v_work_days_in_year INTEGER;
    v_attendance_rate NUMERIC;
    v_late_count INTEGER;
    v_late_rate NUMERIC;
    v_total_work_hours NUMERIC;
    v_avg_daily_hours NUMERIC;
    v_bonus_status TEXT;
    v_result JSON;
BEGIN
    SELECT id, hire_date INTO v_employee_id, v_hire_date
    FROM employees
    WHERE line_user_id = p_line_user_id AND is_active = true;

    IF v_employee_id IS NULL THEN
        RETURN json_build_object('error', '員工資料未找到');
    END IF;

    IF v_hire_date IS NOT NULL THEN
        IF v_hire_date > CURRENT_DATE THEN
            v_months_worked := 0;
        ELSE
            v_months_worked := (
                EXTRACT(YEAR FROM AGE(CURRENT_DATE, v_hire_date)) * 12 +
                EXTRACT(MONTH FROM AGE(CURRENT_DATE, v_hire_date))
            );
            IF EXTRACT(DAY FROM CURRENT_DATE) < EXTRACT(DAY FROM v_hire_date) THEN
                v_months_worked := v_months_worked - 1;
            END IF;
            IF v_months_worked < 0 THEN
                v_months_worked := 0;
            END IF;
        END IF;
    ELSE
        v_months_worked := 12;
    END IF;

    SELECT
        COUNT(*) as total_days,
        COUNT(CASE WHEN public.attendance_is_late_after_leave(employee_id, date, check_in_time, is_late) THEN 1 END) as late_count,
        COALESCE(SUM(total_work_hours), 0) as total_hours
    INTO v_total_attendance_days, v_late_count, v_total_work_hours
    FROM attendance
    WHERE employee_id = v_employee_id
    AND EXTRACT(YEAR FROM date) = p_year
    AND check_in_time IS NOT NULL;

    SELECT COUNT(*) INTO v_work_days_in_year
    FROM generate_series(DATE(p_year || '-01-01'), DATE(p_year || '-12-31'), '1 day'::interval)
    WHERE EXTRACT(ISODOW FROM generate_series) NOT IN (6, 7);

    IF v_work_days_in_year > 0 THEN
        v_attendance_rate := (v_total_attendance_days::NUMERIC / v_work_days_in_year::NUMERIC) * 100;
    ELSE
        v_attendance_rate := 0;
    END IF;

    IF v_total_attendance_days > 0 THEN
        v_late_rate := (v_late_count::NUMERIC / v_total_attendance_days::NUMERIC) * 100;
        v_avg_daily_hours := v_total_work_hours / v_total_attendance_days;
    ELSE
        v_late_rate := 0;
        v_avg_daily_hours := 0;
    END IF;

    IF v_months_worked < 6 THEN
        v_bonus_status := '未符合 - 年資不足';
    ELSIF v_attendance_rate < 85 THEN
        v_bonus_status := '未符合 - 出勤率過低';
    ELSIF v_late_rate > 5 THEN
        v_bonus_status := '未符合 - 遲到率過高';
    ELSE
        v_bonus_status := '符合資格';
    END IF;

    v_result := json_build_object(
        'hire_date', v_hire_date,
        'months_worked', ROUND(v_months_worked, 1),
        'total_attendance_days', v_total_attendance_days,
        'attendance_rate', ROUND(v_attendance_rate, 1),
        'late_count', v_late_count,
        'late_rate', ROUND(v_late_rate, 1),
        'total_work_hours', ROUND(v_total_work_hours, 1),
        'avg_daily_hours', ROUND(v_avg_daily_hours, 1),
        'bonus_status', v_bonus_status
    );

    RETURN v_result;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_monthly_attendance(p_line_user_id text, p_year integer, p_month integer)
 RETURNS TABLE(id uuid, date date, check_in_time timestamp with time zone, check_out_time timestamp with time zone, total_work_hours numeric, is_late boolean, is_early_leave boolean, check_in_location text, check_out_location text, photo_url text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
DECLARE
    v_employee_id UUID;
BEGIN
    SELECT e.id INTO v_employee_id
    FROM employees e
    WHERE e.line_user_id = p_line_user_id
      AND e.is_active = true
    LIMIT 1;
    IF v_employee_id IS NULL THEN
        RETURN;
    END IF;
    RETURN QUERY
    SELECT
        a.id,
        a.date,
        a.check_in_time,
        a.check_out_time,
        a.total_work_hours,
        public.attendance_is_late_after_leave(a.employee_id, a.date, a.check_in_time, a.is_late) AS is_late,
        a.is_early_leave,
        a.check_in_location,
        a.check_out_location,
        a.photo_url
    FROM attendance a
    WHERE a.employee_id = v_employee_id
      AND EXTRACT(YEAR FROM a.date) = p_year
      AND EXTRACT(MONTH FROM a.date) = p_month
    ORDER BY a.date;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.get_company_daily_attendance(p_company_id uuid, p_date date, p_line_user_id text DEFAULT NULL::text)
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
    -- 呼叫者必須具備目前公司的考勤管理權限。
    IF NOT has_company_access(p_line_user_id, p_company_id, true) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;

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

CREATE OR REPLACE FUNCTION public.get_company_monthly_attendance(p_company_id uuid, p_year integer, p_month integer, p_line_user_id text DEFAULT NULL::text)
 RETURNS TABLE(employee_id uuid, employee_name text, department text, "position" text, expected_days integer, actual_days integer, late_days integer, early_leave_days integer, leave_days double precision, absent_days double precision, total_work_hours numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
DECLARE
    v_start DATE;
    v_end DATE;
    v_today DATE;
    v_benmi_company_id CONSTANT UUID := 'fb1f6b5f-dcd5-4262-a7de-e7c357662639'::UUID;
    v_is_scheduled_payroll BOOLEAN := false;
    v_weekend_work_enabled BOOLEAN := false;
BEGIN

    -- 100: 呼叫者身分驗證（必填）。未帶或非該公司有權者一律擋下。
    IF NOT has_company_access(p_line_user_id, p_company_id, true) THEN
        RAISE EXCEPTION 'access_denied' USING ERRCODE = '42501';
    END IF;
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

-- 部署後自檢：helper 屬性／ACL、四支函式與 verified wrapper 必須維持契約。
DO $check$
DECLARE
    v_proc REGPROCEDURE;
    v_name TEXT;
BEGIN
    v_proc := to_regprocedure('public.attendance_is_late_after_leave(uuid,date,timestamp with time zone,boolean)');
    IF v_proc IS NULL THEN
        RAISE EXCEPTION '172 self-check: helper missing';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM pg_proc p
        WHERE p.oid = v_proc
          AND p.provolatile = 's'
          AND p.prosecdef
          AND p.proconfig @> ARRAY['search_path=public, pg_temp']
    ) THEN
        RAISE EXCEPTION '172 self-check: helper attributes mismatch';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM pg_proc p
        WHERE p.oid = v_proc
          AND COALESCE(array_to_string(p.proacl, ','), '') ~ '(^|,)=X/'
    ) OR has_function_privilege('anon', v_proc, 'EXECUTE')
       OR has_function_privilege('authenticated', v_proc, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_proc, 'EXECUTE') THEN
        RAISE EXCEPTION '172 self-check: helper ACL mismatch';
    END IF;

    FOREACH v_name IN ARRAY ARRAY[
        'public.get_company_monthly_attendance(uuid,integer,integer,text)',
        'public.get_company_daily_attendance(uuid,date,text)',
        'public.get_monthly_attendance(text,integer,integer)',
        'public.get_my_year_end_stats(text,integer)'
    ]
    LOOP
        IF POSITION(
            'attendance_is_late_after_leave'
            IN pg_get_functiondef(to_regprocedure(v_name))
        ) = 0 THEN
            RAISE EXCEPTION '172 self-check: % not updated', v_name;
        END IF;
    END LOOP;

    FOREACH v_name IN ARRAY ARRAY[
        'public.get_company_daily_attendance_verified(text,uuid,date)',
        'public.get_company_monthly_attendance_verified(text,uuid,integer,integer)',
        'public.get_monthly_attendance_verified(text,integer,integer)',
        'public.get_my_year_end_stats_verified(text,integer)'
    ]
    LOOP
        IF to_regprocedure(v_name) IS NULL THEN
            RAISE EXCEPTION '172 self-check: verified wrapper missing: %', v_name;
        END IF;
    END LOOP;

    IF POSITION('get_company_daily_attendance' IN pg_get_functiondef(to_regprocedure('public.get_company_daily_attendance_verified(text,uuid,date)'))) = 0
       OR POSITION('get_company_monthly_attendance' IN pg_get_functiondef(to_regprocedure('public.get_company_monthly_attendance_verified(text,uuid,integer,integer)'))) = 0
       OR POSITION('get_monthly_attendance' IN pg_get_functiondef(to_regprocedure('public.get_monthly_attendance_verified(text,integer,integer)'))) = 0
       OR POSITION('get_my_year_end_stats' IN pg_get_functiondef(to_regprocedure('public.get_my_year_end_stats_verified(text,integer)'))) = 0 THEN
        RAISE EXCEPTION '172 self-check: verified wrapper contract mismatch';
    END IF;
END;
$check$;
