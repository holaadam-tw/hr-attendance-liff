-- 165 rollback：還原 admin_save_setting 為 2026-11-28 正式庫現行定義（打卡試點開關回到一般設定、無格式檢查）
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
    IF (p_key IN ('line_messaging_api', 'payroll_password') OR p_key LIKE 'line\_%')
       AND NOT public.is_company_admin_caller(p_line_user_id, p_company_id) THEN
        RETURN jsonb_build_object('success', false, 'error', '只有管理員可以修改此設定', 'error_code', 'admin_only');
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
