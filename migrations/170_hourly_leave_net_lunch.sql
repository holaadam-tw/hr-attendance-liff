-- ============================================================
-- 170 時數假：午休不算請假時數、以分鐘精算、工時扣除中途請假
--
-- 業主 2026-12-15 決定：午休不算進請假時數。
--   1. 時數假＝起訖分鐘 − 與公司午休重疊的分鐘；扣完至少 60 分鐘才能送。
--   2. leave_requests.days 原為 NUMERIC(3,1)，2 小時 0.25 天被存成 0.3 天，
--      薪資頁事假扣款因此多扣；天數改為四捨五入到小數兩位（業主決定）。既有資料的值不變。
--   3. 月統計計薪工時扣除已核准時數假（不動 attendance，也不動打卡 trigger）。
--   4. 假單銜接午休時（08:00–12:00、13:00–17:00）不把午休算成遲到／早退。
-- 函式本體取自 2026-12-15 正式庫定義，只加上標 170 的段落。簽名與授權不變。
-- ============================================================
BEGIN;

ALTER TABLE public.leave_requests ALTER COLUMN days TYPE NUMERIC;

CREATE OR REPLACE FUNCTION public.hourly_leave_net_minutes(
    p_company_id uuid, p_date date, p_start time, p_end time
) RETURNS numeric
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $function$
    SELECT CASE
        WHEN p_start IS NULL OR p_end IS NULL THEN NULL
        WHEN p_end <= p_start THEN 0
        ELSE GREATEST(0, ROUND(
            EXTRACT(EPOCH FROM (p_end - p_start)) / 60.0
            - public.lunch_overlap_hours(p_company_id, p_date, p_date + p_start, p_date + p_end) * 60.0
        , 2))
    END;
$function$;
REVOKE ALL ON FUNCTION public.hourly_leave_net_minutes(uuid, date, time, time) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hourly_leave_net_minutes(uuid, date, time, time) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_leave_request_internal(p_employee_id uuid, p_company_id uuid, p_leave_type character varying, p_start_date date, p_end_date date, p_reason text, p_leave_period text, p_leave_start_time time without time zone, p_leave_end_time time without time zone, p_audit_prefix text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
    v_period TEXT := COALESCE(NULLIF(p_leave_period, ''), 'full_day');
    v_hours NUMERIC;
    v_minutes NUMERIC;
    v_days NUMERIC;
    v_workdays INTEGER;
    v_calendar_days INTEGER;
    v_conflict JSONB;
    v_employee_id UUID;
BEGIN
    -- 即使上層已解析員工，核心仍自行鎖定同公司、在職，避免誤用 internal。
    SELECT e.id INTO v_employee_id
    FROM public.employees e
    WHERE e.id = p_employee_id
      AND e.company_id = p_company_id
      AND e.is_active = true
    LIMIT 1;

    IF v_employee_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', '找不到此公司的有效員工資料');
    END IF;

    IF p_start_date IS NULL OR p_end_date IS NULL OR p_end_date < p_start_date THEN
        RETURN jsonb_build_object('success', false, 'error', '請假日期不正確');
    END IF;

    IF v_period NOT IN ('full_day', 'am', 'pm', 'hourly') THEN
        RETURN jsonb_build_object('success', false, 'error', '請假時段不正確');
    END IF;

    IF v_period IN ('am', 'pm', 'hourly') AND p_start_date <> p_end_date THEN
        RETURN jsonb_build_object('success', false, 'error', '半天與時數假只能申請同一天');
    END IF;

    IF v_period = 'hourly' THEN
        IF p_leave_start_time IS NULL OR p_leave_end_time IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', '時數假必須填寫開始與結束時間');
        END IF;
        IF p_leave_end_time <= p_leave_start_time THEN
            RETURN jsonb_build_object('success', false, 'error', '時數假結束時間必須晚於開始時間');
        END IF;
        -- 170：午休不算請假時數；以分鐘計算，天數四捨五入到小數兩位
        v_minutes := public.hourly_leave_net_minutes(p_company_id, p_start_date, p_leave_start_time, p_leave_end_time);
        v_hours := ROUND(v_minutes / 60.0, 2);
        IF v_minutes < 60 THEN
            RETURN jsonb_build_object('success', false, 'error', '時數假扣除午休後至少 1 小時');
        END IF;
    ELSE
        v_hours := NULL;
    END IF;

    v_conflict := public.find_overlapping_leave(v_employee_id, p_start_date, p_end_date, NULL);
    IF v_conflict IS NOT NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', public.leave_overlap_message(v_conflict, '同一天已有請假申請'),
            'error_code', 'leave_overlap',
            'conflict', v_conflict
        );
    END IF;

    v_workdays := public.count_employee_workdays(v_employee_id, p_start_date, p_end_date);
    v_calendar_days := (p_end_date - p_start_date) + 1;
    IF v_workdays = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', '所選日期沒有應上班日，無法申請');
    END IF;

    v_days := CASE
        WHEN v_period = 'hourly' THEN ROUND(v_minutes / 480.0, 2)
        WHEN v_period IN ('am', 'pm') THEN 0.5
        ELSE v_workdays
    END;

    INSERT INTO public.leave_requests (
        employee_id, leave_type, leave_period, leave_hours,
        leave_start_time, leave_end_time,
        start_date, end_date, days, reason, status
    ) VALUES (
        v_employee_id, p_leave_type, v_period, v_hours,
        CASE WHEN v_period = 'hourly' THEN p_leave_start_time ELSE NULL END,
        CASE WHEN v_period = 'hourly' THEN p_leave_end_time ELSE NULL END,
        p_start_date, p_end_date, v_days,
        CASE
            WHEN p_audit_prefix IS NULL THEN COALESCE(p_reason, '')
            ELSE p_audit_prefix || COALESCE(p_reason, '')
        END,
        'pending'
    );

    RETURN jsonb_build_object(
        'success', true,
        'days', v_days,
        'leave_period', v_period,
        'leave_hours', v_hours,
        'leave_start_time', CASE WHEN v_period = 'hourly' THEN p_leave_start_time ELSE NULL END,
        'leave_end_time', CASE WHEN v_period = 'hourly' THEN p_leave_end_time ELSE NULL END,
        'excluded_off_days', CASE WHEN v_period = 'full_day' THEN v_calendar_days - v_workdays ELSE 0 END
    );
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;

CREATE OR REPLACE FUNCTION public.calc_payable_work_hours(p_attendance_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
DECLARE
    v_rec RECORD;
    v_shift_start TIME;
    v_shift_end TIME;
    v_is_overnight BOOLEAN := false;
    v_setting_val TEXT;
    v_start_ts TIMESTAMP;
    v_end_ts TIMESTAMP;
    v_check_in_ts TIMESTAMP;
    v_check_out_ts TIMESTAMP;
    v_effective_start TIMESTAMP;
    v_effective_end TIMESTAMP;
    v_lunch NUMERIC := 0;
    v_leave NUMERIC := 0;
BEGIN
    SELECT
        a.id,
        a.employee_id,
        a.date,
        a.check_in_time,
        a.check_out_time,
        COALESCE(a.total_work_hours, 0) AS raw_total_work_hours,
        e.company_id,
        e.fixed_shift_start,
        e.fixed_shift_end,
        st.start_time AS schedule_start,
        st.end_time AS schedule_end,
        COALESCE(st.is_overnight, false) AS schedule_is_overnight
    INTO v_rec
    FROM attendance a
    JOIN employees e ON e.id = a.employee_id
    LEFT JOIN schedules s
        ON s.employee_id = a.employee_id
       AND s.date = a.date
       AND COALESCE(s.is_off_day, false) = false
    LEFT JOIN shift_types st ON st.id = s.shift_type_id
    WHERE a.id = p_attendance_id;

    IF v_rec.id IS NULL THEN
        RETURN 0;
    END IF;

    IF v_rec.check_in_time IS NULL OR v_rec.check_out_time IS NULL THEN
        RETURN COALESCE(v_rec.raw_total_work_hours, 0);
    END IF;

    v_shift_start := COALESCE(v_rec.schedule_start, v_rec.fixed_shift_start);
    v_shift_end := COALESCE(v_rec.schedule_end, v_rec.fixed_shift_end);
    v_is_overnight := COALESCE(v_rec.schedule_is_overnight, false);

    IF v_shift_start IS NULL THEN
        SELECT value #>> '{}' INTO v_setting_val
        FROM system_settings
        WHERE company_id = v_rec.company_id
          AND key = CASE
                WHEN EXTRACT(DOW FROM v_rec.date) IN (0, 6) THEN 'default_weekend_work_start'
                ELSE 'default_weekday_work_start'
              END;

        IF COALESCE(v_setting_val, '') = '' THEN
            SELECT value #>> '{}' INTO v_setting_val
            FROM system_settings
            WHERE company_id = v_rec.company_id
              AND key = 'default_work_start';
        END IF;

        v_shift_start := COALESCE(v_setting_val, '08:00')::time;
    END IF;

    IF v_shift_end IS NULL THEN
        SELECT value #>> '{}' INTO v_setting_val
        FROM system_settings
        WHERE company_id = v_rec.company_id
          AND key = CASE
                WHEN EXTRACT(DOW FROM v_rec.date) IN (0, 6) THEN 'default_weekend_work_end'
                ELSE 'default_weekday_work_end'
              END;

        IF COALESCE(v_setting_val, '') = '' THEN
            SELECT value #>> '{}' INTO v_setting_val
            FROM system_settings
            WHERE company_id = v_rec.company_id
              AND key = 'default_work_end';
        END IF;

        v_shift_end := COALESCE(v_setting_val, '17:00')::time;
    END IF;

    IF v_shift_end < v_shift_start THEN
        v_is_overnight := true;
    END IF;

    v_start_ts := v_rec.date::timestamp + v_shift_start;
    v_end_ts := v_rec.date::timestamp + v_shift_end;
    IF v_is_overnight THEN
        v_end_ts := v_end_ts + interval '1 day';
    END IF;

    v_check_in_ts := v_rec.check_in_time AT TIME ZONE 'Asia/Taipei';
    v_check_out_ts := v_rec.check_out_time AT TIME ZONE 'Asia/Taipei';

    v_effective_start := GREATEST(v_check_in_ts, v_start_ts);
    v_effective_end := LEAST(v_check_out_ts, v_end_ts);

    IF v_effective_end <= v_effective_start THEN
        RETURN 0;
    END IF;

    -- 096：夾限後的有效工作區間再扣午休重疊
    v_lunch := lunch_overlap_hours(v_rec.company_id, v_rec.date, v_effective_start, v_effective_end);

    -- 170：已核准時數假與工作區間重疊的部分不算工時（午休已在 v_lunch 扣過，不重複扣）
    SELECT COALESCE(SUM(
        EXTRACT(EPOCH FROM (x.e - x.s)) / 3600
        - lunch_overlap_hours(v_rec.company_id, v_rec.date, x.s, x.e)
    ), 0) INTO v_leave
    FROM (
        SELECT GREATEST(v_effective_start, v_rec.date + lr.leave_start_time) AS s,
               LEAST(v_effective_end, v_rec.date + lr.leave_end_time) AS e
        FROM public.leave_requests lr
        WHERE lr.employee_id = v_rec.employee_id
          AND lr.status = 'approved'
          AND lr.leave_period = 'hourly'
          AND lr.start_date = v_rec.date
          AND lr.leave_start_time IS NOT NULL
          AND lr.leave_end_time IS NOT NULL
    ) x
    WHERE x.e > x.s;

    RETURN GREATEST(0, ROUND(
        (EXTRACT(EPOCH FROM (v_effective_end - v_effective_start)) / 3600 - v_lunch - v_leave)::numeric,
        2
    ));
END;
$function$;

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
           AND a2.is_late = true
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
$function$;

CREATE OR REPLACE FUNCTION public.calculate_missing_work_hours(p_employee_id uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_employee RECORD;
    v_schedule RECORD;
    v_attendance RECORD;
    v_leave RECORD;
    v_shift_start TIME;
    v_shift_end TIME;
    v_lunch_start TIME;
    v_lunch_end TIME;
    v_late_tolerance INTEGER := 5;
    v_early_tolerance INTEGER := 0;
    v_weekend_start TIME;
    v_weekend_end TIME;
    v_is_weekend BOOLEAN;
    v_is_company_holiday BOOLEAN := false;
    v_covered_until TIME;
    v_covered_from TIME;
    v_check_in_local TIMESTAMP;
    v_check_out_local TIMESTAMP;
    v_late_raw INTEGER := 0;
    v_early_raw INTEGER := 0;
    v_late_minutes INTEGER := 0;
    v_early_minutes INTEGER := 0;
    v_missing_minutes INTEGER := 0;
BEGIN
    IF p_employee_id IS NULL OR p_date IS NULL THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'invalid_input', 'missing_minutes', 0);
    END IF;

    SELECT e.* INTO v_employee
    FROM public.employees e
    WHERE e.id = p_employee_id;

    IF v_employee.id IS NULL
       OR COALESCE(v_employee.is_active, false) = false
       OR COALESCE(v_employee.no_checkin, false) = true
       OR COALESCE(v_employee.is_kiosk, false) = true THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'employee_excluded', 'missing_minutes', 0);
    END IF;

    SELECT s.id, COALESCE(s.is_off_day, false) AS is_off_day,
           st.start_time, st.end_time, COALESCE(st.is_overnight, false) AS is_overnight
    INTO v_schedule
    FROM public.schedules s
    LEFT JOIN public.shift_types st ON st.id = s.shift_type_id
    WHERE s.employee_id = p_employee_id
      AND s.date = p_date
    LIMIT 1;

    IF v_schedule.id IS NOT NULL AND v_schedule.is_off_day THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'off_day', 'missing_minutes', 0);
    END IF;
    -- holidays 是既有正式環境表；to_regclass + 動態查詢讓新環境尚未建表時安全退讓。
    IF to_regclass('public.holidays') IS NOT NULL THEN
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.holidays h WHERE h.company_id = $1 AND h.holiday_date = $2)'
        INTO v_is_company_holiday
        USING v_employee.company_id, p_date;
    END IF;
    IF v_is_company_holiday THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'company_holiday', 'missing_minutes', 0);
    END IF;
    IF COALESCE(v_schedule.is_overnight, false) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'overnight_shift', 'missing_minutes', 0);
    END IF;

    SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_weekend_start
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id AND ss.key = 'default_weekend_work_start';
    SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_weekend_end
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id AND ss.key = 'default_weekend_work_end';

    v_is_weekend := EXTRACT(DOW FROM p_date) IN (0, 6);
    IF v_schedule.id IS NULL AND v_is_weekend AND v_weekend_start IS NULL AND v_weekend_end IS NULL THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'weekend_off', 'missing_minutes', 0);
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
        SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_shift_start
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id
          AND ss.key = CASE WHEN v_is_weekend THEN 'default_weekend_work_start' ELSE 'default_weekday_work_start' END;
    END IF;
    IF v_shift_end IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_shift_end
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id
          AND ss.key = CASE WHEN v_is_weekend THEN 'default_weekend_work_end' ELSE 'default_weekday_work_end' END;
    END IF;
    IF v_shift_start IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_shift_start
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id AND ss.key = 'default_work_start';
    END IF;
    IF v_shift_end IS NULL THEN
        SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_shift_end
        FROM public.system_settings ss
        WHERE ss.company_id = v_employee.company_id AND ss.key = 'default_work_end';
    END IF;

    IF v_shift_start IS NULL OR v_shift_end IS NULL OR v_shift_end <= v_shift_start THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'shift_missing_or_overnight', 'missing_minutes', 0);
    END IF;

    SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_lunch_start
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id AND ss.key = 'lunch_break_start';
    SELECT NULLIF(ss.value #>> '{}', '')::TIME INTO v_lunch_end
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id AND ss.key = 'lunch_break_end';
    SELECT COALESCE(NULLIF(ss.value #>> '{}', '')::INTEGER, 5) INTO v_late_tolerance
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id AND ss.key = 'late_threshold_minutes';
    SELECT COALESCE(NULLIF(ss.value #>> '{}', '')::INTEGER, 0) INTO v_early_tolerance
    FROM public.system_settings ss
    WHERE ss.company_id = v_employee.company_id AND ss.key = 'early_leave_threshold_minutes';
    v_late_tolerance := COALESCE(v_late_tolerance, 5);
    v_early_tolerance := COALESCE(v_early_tolerance, 0);

    -- 已有待審補卡時先不催，避免主管尚未審核就重複要求員工處理。
    IF EXISTS (
        SELECT 1 FROM public.makeup_punch_requests m
        WHERE m.employee_id = p_employee_id
          AND m.punch_date = p_date
          AND m.status = 'pending'
    ) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'makeup_pending', 'missing_minutes', 0);
    END IF;

    SELECT a.* INTO v_attendance
    FROM public.attendance a
    WHERE a.employee_id = p_employee_id AND a.date = p_date
    LIMIT 1;

    -- 單邊缺卡交給既有 missing_checkout / 補打卡流程，這裡不重複建立缺時異常。
    IF (v_attendance.check_in_time IS NULL) <> (v_attendance.check_out_time IS NULL) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'incomplete_punch', 'missing_minutes', 0);
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.attendance_anomalies an
        WHERE an.employee_id = p_employee_id AND an.date = p_date
          AND an.anomaly_type = 'missing_checkout' AND an.status = 'pending'
    ) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'missing_checkout_pending', 'missing_minutes', 0);
    END IF;

    -- 核准全日假完整覆蓋。
    IF EXISTS (
        SELECT 1 FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND COALESCE(lr.leave_period, 'full_day') = 'full_day'
    ) THEN
        RETURN jsonb_build_object('eligible', true, 'reason', 'covered_by_full_day_leave',
            'missing_minutes', 0, 'late_minutes', 0, 'early_minutes', 0);
    END IF;

    IF v_attendance.id IS NULL THEN
        -- 無打卡時逐分鐘扣除午休與核准請假，避免重疊時數假被重複計算。
        SELECT COUNT(*)::INTEGER INTO v_missing_minutes
        FROM generate_series(
            p_date + v_shift_start,
            p_date + v_shift_end - interval '1 minute',
            interval '1 minute'
        ) AS minute_point
        WHERE NOT (
            v_lunch_start IS NOT NULL AND v_lunch_end IS NOT NULL
            AND minute_point::time >= v_lunch_start AND minute_point::time < v_lunch_end
        )
        AND NOT EXISTS (
            SELECT 1 FROM public.leave_requests lr
            WHERE lr.employee_id = p_employee_id AND lr.status = 'approved'
              AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
              AND (
                  COALESCE(lr.leave_period, 'full_day') = 'full_day'
                  OR (lr.leave_period = 'am' AND minute_point::time < TIME '13:00')
                  OR (lr.leave_period = 'pm' AND minute_point::time >= TIME '13:00')
                  OR (lr.leave_period = 'hourly' AND lr.leave_start_time IS NOT NULL
                      AND lr.leave_end_time IS NOT NULL
                      AND minute_point::time >= lr.leave_start_time AND minute_point::time < lr.leave_end_time)
              )
        );

        RETURN jsonb_build_object(
            'eligible', true,
            'reason', CASE WHEN v_missing_minutes > 0 THEN 'full_day_absence' ELSE 'covered_by_leave' END,
            'missing_minutes', v_missing_minutes,
            'late_minutes', 0,
            'early_minutes', 0,
            'full_day_absence', v_missing_minutes > 0,
            'shift_start', v_shift_start,
            'shift_end', v_shift_end
        );
    END IF;

    v_check_in_local := v_attendance.check_in_time AT TIME ZONE 'Asia/Taipei';
    v_check_out_local := v_attendance.check_out_time AT TIME ZONE 'Asia/Taipei';

    v_covered_until := v_shift_start;
    IF EXISTS (
        SELECT 1 FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND lr.leave_period = 'am'
    ) THEN
        v_covered_until := GREATEST(v_covered_until, TIME '13:00');
    END IF;
    FOR v_leave IN
        SELECT lr.leave_start_time, lr.leave_end_time
        FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND lr.leave_period = 'hourly'
          AND lr.leave_start_time IS NOT NULL AND lr.leave_end_time IS NOT NULL
        ORDER BY lr.leave_start_time
    LOOP
        IF v_leave.leave_start_time <= v_covered_until AND v_leave.leave_end_time > v_covered_until THEN
            v_covered_until := v_leave.leave_end_time;
        END IF;
    END LOOP;

    -- 170：假單到午休開始（例 08:00–12:00）→ 午休結束才需到班
    IF v_covered_until > v_shift_start AND v_lunch_start IS NOT NULL AND v_lunch_end IS NOT NULL
       AND v_covered_until >= v_lunch_start AND v_covered_until < v_lunch_end THEN
        v_covered_until := v_lunch_end;
    END IF;

    v_late_raw := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_check_in_local - (p_date + v_covered_until))) / 60))::INTEGER;
    IF v_late_raw > v_late_tolerance THEN v_late_minutes := v_late_raw; END IF;
    -- 121：上班卡是補登（無事實依據）→ 不算遲到
    IF public.is_makeup_location(v_attendance.check_in_location) THEN v_late_minutes := 0; END IF;

    v_covered_from := v_shift_end;
    IF EXISTS (
        SELECT 1 FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND lr.leave_period = 'pm'
    ) THEN
        v_covered_from := LEAST(v_covered_from, COALESCE(v_lunch_start, TIME '13:00'));
    END IF;
    FOR v_leave IN
        SELECT lr.leave_start_time, lr.leave_end_time
        FROM public.leave_requests lr
        WHERE lr.employee_id = p_employee_id AND lr.status = 'approved'
          AND p_date BETWEEN lr.start_date AND COALESCE(lr.end_date, lr.start_date)
          AND lr.leave_period = 'hourly'
          AND lr.leave_start_time IS NOT NULL AND lr.leave_end_time IS NOT NULL
        ORDER BY lr.leave_end_time DESC
    LOOP
        IF v_leave.leave_end_time >= v_covered_from AND v_leave.leave_start_time < v_covered_from THEN
            v_covered_from := v_leave.leave_start_time;
        END IF;
    END LOOP;

    -- 170：假單從午休結束開始（例 13:00–17:00）→ 午休開始即可離開
    IF v_covered_from < v_shift_end AND v_lunch_start IS NOT NULL AND v_lunch_end IS NOT NULL
       AND v_covered_from > v_lunch_start AND v_covered_from <= v_lunch_end THEN
        v_covered_from := v_lunch_start;
    END IF;

    v_early_raw := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM ((p_date + v_covered_from) - v_check_out_local)) / 60))::INTEGER;
    IF v_early_raw > v_early_tolerance THEN v_early_minutes := v_early_raw; END IF;
    -- 121：下班卡是補登 → 不算早退
    IF public.is_makeup_location(v_attendance.check_out_location) THEN v_early_minutes := 0; END IF;
    v_missing_minutes := v_late_minutes + v_early_minutes;

    RETURN jsonb_build_object(
        'eligible', true,
        'reason', CASE
            WHEN v_late_minutes > 0 AND v_early_minutes > 0 THEN 'late_and_early'
            WHEN v_late_minutes > 0 THEN 'late'
            WHEN v_early_minutes > 0 THEN 'early'
            ELSE 'complete'
        END,
        'missing_minutes', v_missing_minutes,
        'late_minutes', v_late_minutes,
        'early_minutes', v_early_minutes,
        'full_day_absence', false,
        'late_tolerance_minutes', v_late_tolerance,
        'early_tolerance_minutes', v_early_tolerance,
        'shift_start', v_shift_start,
        'shift_end', v_shift_end
    );
END;
$function$;

DO $$
BEGIN
    IF has_function_privilege('anon', 'public.hourly_leave_net_minutes(uuid,date,time,time)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.hourly_leave_net_minutes(uuid,date,time,time)', 'EXECUTE') THEN
        RAISE EXCEPTION '170 self-check: helper 不應開放 anon/authenticated';
    END IF;
END;
$$;

COMMIT;
