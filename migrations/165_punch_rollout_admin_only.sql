-- 165：打卡試點開關（punch_verified_rollout）改為只有管理員能改，並檢查格式與名單
-- 以 2026-11-28 正式庫 admin_save_setting 現行定義為基礎，只加：admin-only 名單＋此 key 的格式／名單檢查。
-- 檔內不含 BEGIN/COMMIT，套用時請包交易。CREATE OR REPLACE 保留既有 ACL（postgres、service_role）。
CREATE OR REPLACE FUNCTION public.admin_save_setting(p_company_id uuid, p_line_user_id text, p_key text, p_value jsonb, p_description text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_value JSONB := COALESCE(p_value, 'null'::jsonb);
    v_old JSONB;
    v_token TEXT;
    v_group TEXT;
BEGIN
    IF p_key IS NULL OR p_key !~ '^[a-z0-9_]{1,80}$' THEN
        RETURN jsonb_build_object('success', false, 'error', '設定名稱不正確', 'error_code', 'invalid_key');
    END IF;
    IF NOT public.can_manage_company_settings(p_line_user_id, p_company_id) THEN
        RETURN jsonb_build_object('success', false, 'error', '需要管理員權限', 'error_code', 'access_denied');
    END IF;
    IF (p_key IN ('line_messaging_api', 'payroll_password', 'punch_verified_rollout') OR p_key LIKE 'line\_%')
       AND NOT public.is_company_admin_caller(p_line_user_id, p_company_id) THEN
        RETURN jsonb_build_object('success', false, 'error', '只有管理員可以修改此設定', 'error_code', 'admin_only');
    END IF;

    IF p_key = 'punch_verified_rollout' THEN
        -- 打卡改走 LINE 驗證的試點開關：只接受 {mode: off|pilot|on, pilot_employee_ids: [本公司在職、非公務機員工 UUID]}
        IF jsonb_typeof(v_value) <> 'object'
           OR COALESCE(v_value->>'mode', '') NOT IN ('off', 'pilot', 'on')
           OR jsonb_typeof(COALESCE(v_value->'pilot_employee_ids', '[]'::jsonb)) <> 'array'
           OR jsonb_array_length(COALESCE(v_value->'pilot_employee_ids', '[]'::jsonb)) > 50 THEN
            RETURN jsonb_build_object('success', false, 'error', '打卡試點設定格式不正確', 'error_code', 'invalid_value');
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(v_value->'pilot_employee_ids', '[]'::jsonb)) x(v)
            WHERE jsonb_typeof(x.v) <> 'string'
               OR (x.v #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               OR NOT EXISTS (
                    SELECT 1 FROM public.employees e
                    WHERE e.id = (x.v #>> '{}')::uuid AND e.company_id = p_company_id
                      AND e.is_active IS TRUE AND COALESCE(e.is_kiosk, false) = false)
        ) THEN
            RETURN jsonb_build_object('success', false, 'error', '試點名單只能放本公司在職員工', 'error_code', 'invalid_value');
        END IF;
        v_value := jsonb_build_object('mode', v_value->>'mode',
            'pilot_employee_ids', COALESCE((SELECT jsonb_agg(DISTINCT lower(x.v #>> '{}'))
                                            FROM jsonb_array_elements(COALESCE(v_value->'pilot_employee_ids', '[]'::jsonb)) x(v)), '[]'::jsonb));
    END IF;

    IF p_key = 'line_messaging_api' THEN
        -- 雙重保險：本函式只 grant 給 service role；萬一日後被誤開給 anon/authenticated，token 仍不接受前端直接存
        IF COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '') IN ('anon', 'authenticated') THEN
            RETURN jsonb_build_object('success', false, 'error', '請改用 LINE 設定頁儲存（需 LINE 登入驗證）', 'error_code', 'verified_path_required');
        END IF;
        IF jsonb_typeof(v_value) <> 'object' THEN
            RETURN jsonb_build_object('success', false, 'error', 'LINE 設定格式不正確', 'error_code', 'invalid_value');
        END IF;
        SELECT ss.value INTO v_old FROM public.system_settings ss
        WHERE ss.company_id = p_company_id AND ss.key = 'line_messaging_api';
        v_token := NULLIF(btrim(COALESCE(v_value->>'token', '')), '');
        v_group := NULLIF(btrim(COALESCE(v_value->>'groupId', '')), '');
        -- 前端讀不到舊 token：沒帶新 token 就沿用舊的
        v_token := COALESCE(v_token, NULLIF(v_old->>'token', ''));
        IF v_token IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', '請輸入 Channel Access Token', 'error_code', 'missing_token');
        END IF;
        v_value := jsonb_build_object('token', v_token, 'groupId', COALESCE(v_group, ''));
    END IF;

    INSERT INTO public.system_settings (company_id, key, value, description, updated_at)
    VALUES (p_company_id, p_key, v_value, COALESCE(NULLIF(p_description, ''), p_key), now())
    ON CONFLICT (key, COALESCE(company_id, '00000000-0000-0000-0000-000000000000'::uuid))
    DO UPDATE SET value = EXCLUDED.value, updated_at = now();

    RETURN jsonb_build_object('success', true, 'key', p_key);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM, 'error_code', 'db_error');
END;
$function$;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.admin_save_setting(uuid, text, text, jsonb, text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_save_setting(uuid, text, text, jsonb, text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.admin_save_setting(uuid, text, text, jsonb, text)', 'EXECUTE') THEN
    RAISE EXCEPTION '165: admin_save_setting ACL 不符預期';
  END IF;
END $$;
