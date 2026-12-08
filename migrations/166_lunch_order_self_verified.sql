-- 166：便當訂單寫入改走 LINE 驗證。
-- 本函式只接受 Edge Function 注入的 LINE 身分與公司，不接受目標員工 ID。

DO $$
BEGIN
  IF to_regclass('public.employees') IS NULL THEN
    RAISE EXCEPTION '166: employees 不存在';
  END IF;
  IF to_regclass('public.lunch_orders') IS NULL THEN
    RAISE EXCEPTION '166: lunch_orders 不存在';
  END IF;
  IF to_regprocedure('public.lunch_deadline_passed(uuid)') IS NULL THEN
    RAISE EXCEPTION '166: lunch_deadline_passed(uuid) 不存在';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.lunch_order_self_save_verified(
  p_line_user_id text,
  p_company_id uuid,
  p_order_date date,
  p_action text,
  p_is_vegetarian boolean,
  p_special_requirements text,
  p_notes text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_employee_ids uuid[];
  v_employee_id uuid;
  v_today date := (now() AT TIME ZONE 'Asia/Taipei')::date;
  v_order public.lunch_orders%ROWTYPE;
BEGIN
  IF p_line_user_id IS NULL OR btrim(p_line_user_id) = '' OR p_company_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '身分資料不完整', 'error_code', 'invalid_identity');
  END IF;

  SELECT array_agg(e.id ORDER BY e.created_at, e.id)
    INTO v_employee_ids
    FROM public.employees e
   WHERE e.line_user_id = p_line_user_id
     AND e.company_id = p_company_id
     AND e.is_active = true
     AND COALESCE(e.is_kiosk, false) = false;

  IF COALESCE(array_length(v_employee_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', '找不到公司的在職員工身分', 'error_code', 'employee_not_found');
  END IF;
  IF array_length(v_employee_ids, 1) <> 1 THEN
    RETURN jsonb_build_object('success', false, 'error', '員工身分不唯一，請聯絡管理員', 'error_code', 'ambiguous_employee');
  END IF;
  v_employee_id := v_employee_ids[1];

  IF p_order_date IS NULL OR p_order_date < v_today THEN
    RETURN jsonb_build_object('success', false, 'error', '不可異動過去日期的便當', 'error_code', 'invalid_order_date');
  END IF;
  IF p_order_date = v_today AND public.lunch_deadline_passed(p_company_id) THEN
    RETURN jsonb_build_object('success', false, 'error', '今日便當已截止，請找管理員補訂', 'error_code', 'deadline_passed');
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('order', 'modify', 'cancel') THEN
    RETURN jsonb_build_object('success', false, 'error', '便當操作不正確', 'error_code', 'invalid_action');
  END IF;
  IF p_action IN ('order', 'modify') AND p_is_vegetarian IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', '請選擇葷食或素食', 'error_code', 'invalid_choice');
  END IF;
  IF length(COALESCE(p_special_requirements, '')) > 500
     OR length(COALESCE(p_notes, '')) > 500 THEN
    RETURN jsonb_build_object('success', false, 'error', '便當備註過長', 'error_code', 'text_too_long');
  END IF;

  IF p_action = 'modify' AND NOT EXISTS (
    SELECT 1
      FROM public.lunch_orders lo
     WHERE lo.employee_id = v_employee_id
       AND lo.order_date = p_order_date
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', '找不到可修改的本人訂單', 'error_code', 'order_not_found');
  END IF;

  INSERT INTO public.lunch_orders (
    employee_id, order_date, is_vegetarian, special_requirements,
    status, notes, updated_at
  ) VALUES (
    v_employee_id,
    p_order_date,
    CASE WHEN p_action = 'cancel' THEN false ELSE p_is_vegetarian END,
    CASE WHEN p_action = 'cancel' THEN NULL ELSE NULLIF(btrim(p_special_requirements), '') END,
    CASE WHEN p_action = 'cancel' THEN 'cancelled' ELSE 'ordered' END,
    CASE
      WHEN p_action = 'cancel' THEN COALESCE(NULLIF(btrim(p_notes), ''), '取消訂購')
      ELSE COALESCE(p_notes, '')
    END,
    now()
  )
  ON CONFLICT (employee_id, order_date) DO UPDATE SET
    is_vegetarian = CASE
      WHEN p_action = 'cancel' THEN public.lunch_orders.is_vegetarian
      ELSE EXCLUDED.is_vegetarian
    END,
    special_requirements = CASE
      WHEN p_action = 'cancel' THEN public.lunch_orders.special_requirements
      WHEN p_action = 'modify' AND p_special_requirements IS NULL
        THEN public.lunch_orders.special_requirements
      ELSE EXCLUDED.special_requirements
    END,
    status = EXCLUDED.status,
    notes = EXCLUDED.notes,
    updated_at = EXCLUDED.updated_at
  RETURNING * INTO v_order;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', v_order.id,
    'order_date', v_order.order_date,
    'status', v_order.status,
    'is_vegetarian', v_order.is_vegetarian
  );
END;
$$;

REVOKE ALL ON FUNCTION public.lunch_order_self_save_verified(
  text, uuid, date, text, boolean, text, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lunch_order_self_save_verified(
  text, uuid, date, text, boolean, text, text
) TO service_role;

DO $$
DECLARE
  v_function regprocedure := to_regprocedure(
    'public.lunch_order_self_save_verified(text,uuid,date,text,boolean,text,text)'
  );
  v_unexpected_acl text;
BEGIN
  IF v_function IS NULL THEN
    RAISE EXCEPTION '166 self-check: verified function missing';
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_function) THEN
    RAISE EXCEPTION '166 self-check: function is not SECURITY DEFINER';
  END IF;
  IF (SELECT proconfig FROM pg_proc WHERE oid = v_function)
     IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[] THEN
    RAISE EXCEPTION '166 self-check: unsafe search_path';
  END IF;
  IF has_function_privilege('anon', v_function, 'EXECUTE')
     OR has_function_privilege('authenticated', v_function, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_function, 'EXECUTE') THEN
    RAISE EXCEPTION '166 self-check: role privilege mismatch';
  END IF;
  SELECT string_agg(COALESCE(r.rolname, 'PUBLIC'), ', ' ORDER BY COALESCE(r.rolname, 'PUBLIC'))
    INTO v_unexpected_acl
    FROM pg_proc proc
    CROSS JOIN LATERAL aclexplode(proc.proacl) acl
    LEFT JOIN pg_roles r ON r.oid = acl.grantee
   WHERE proc.oid = v_function
     AND acl.privilege_type = 'EXECUTE'
     AND acl.grantee <> proc.proowner
     AND COALESCE(r.rolname, 'PUBLIC') <> 'service_role';
  IF v_unexpected_acl IS NOT NULL THEN
    RAISE EXCEPTION '166 self-check: unexpected grantee(s): %', v_unexpected_acl;
  END IF;
END;
$$;
