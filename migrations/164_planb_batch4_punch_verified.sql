-- Plan B batch 4: server-verified LINE identity wrappers for punch-path RPCs.
-- Legacy functions and their ACLs remain unchanged during the guarded rollout.

CREATE OR REPLACE FUNCTION public.quick_check_in_verified(
  p_line_user_id text, p_latitude double precision,
  p_longitude double precision, p_photo_url text,
  p_device_id text, p_action text
) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT public.quick_check_in(p_line_user_id, p_latitude, p_longitude, p_photo_url, p_device_id, p_action) $$;

CREATE OR REPLACE FUNCTION public.quick_check_out_after_clock_in_makeup_verified(
  p_line_user_id text, p_latitude double precision,
  p_longitude double precision, p_photo_url text,
  p_device_id text, p_action text
) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT public.quick_check_out_after_clock_in_makeup(p_line_user_id, p_latitude, p_longitude, p_photo_url, p_device_id, p_action) $$;

CREATE OR REPLACE FUNCTION public.log_checkin_failure_verified(
  p_line_user_id text, p_punch_type text, p_stage text,
  p_failure_code text, p_outcome text, p_detail jsonb,
  p_company_id uuid
) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT public.log_checkin_failure(p_line_user_id, p_punch_type, p_stage, p_failure_code, p_outcome, p_detail, p_company_id) $$;

CREATE OR REPLACE FUNCTION public.submit_makeup_punch_verified(
  p_line_user_id text, p_punch_date date, p_punch_type text,
  p_punch_time time without time zone, p_reason text,
  p_note text, p_company_id uuid
) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT public.submit_makeup_punch(p_line_user_id, p_punch_date, p_punch_type, p_punch_time, p_reason, p_note, p_company_id) $$;

CREATE OR REPLACE FUNCTION public.get_my_makeup_requests_verified(
  p_line_user_id text, p_limit integer, p_company_id uuid
) RETURNS TABLE(
  id uuid, punch_date date, punch_type text, punch_time time without time zone,
  status text, reason text, rejection_reason text, note text,
  created_at timestamp with time zone
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT * FROM public.get_my_makeup_requests(p_line_user_id, p_limit, p_company_id) $$;

REVOKE ALL ON FUNCTION public.quick_check_in_verified(text, double precision, double precision, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quick_check_out_after_clock_in_makeup_verified(text, double precision, double precision, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.log_checkin_failure_verified(text, text, text, text, text, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_makeup_punch_verified(text, date, text, time without time zone, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_makeup_requests_verified(text, integer, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.quick_check_in_verified(text, double precision, double precision, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.quick_check_out_after_clock_in_makeup_verified(text, double precision, double precision, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.log_checkin_failure_verified(text, text, text, text, text, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_makeup_punch_verified(text, date, text, time without time zone, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_my_makeup_requests_verified(text, integer, uuid) TO service_role;

DO $$
DECLARE
  v_signature text;
  v_function regprocedure;
  v_unexpected_acl text;
  v_signatures constant text[] := ARRAY[
    'public.quick_check_in_verified(text,double precision,double precision,text,text,text)',
    'public.quick_check_out_after_clock_in_makeup_verified(text,double precision,double precision,text,text,text)',
    'public.log_checkin_failure_verified(text,text,text,text,text,jsonb,uuid)',
    'public.submit_makeup_punch_verified(text,date,text,time without time zone,text,text,uuid)',
    'public.get_my_makeup_requests_verified(text,integer,uuid)'
  ];
BEGIN
  FOREACH v_signature IN ARRAY v_signatures LOOP
    v_function := to_regprocedure(v_signature);
    IF v_function IS NULL THEN
      RAISE EXCEPTION '164 self-check: missing %', v_signature;
    END IF;
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = v_function) THEN
      RAISE EXCEPTION '164 self-check: % is not SECURITY DEFINER', v_signature;
    END IF;
    IF (SELECT proconfig FROM pg_proc WHERE oid = v_function)
       IS DISTINCT FROM ARRAY['search_path=public, pg_temp']::text[] THEN
      RAISE EXCEPTION '164 self-check: % has unsafe search_path', v_signature;
    END IF;
    IF has_function_privilege('anon', v_function, 'EXECUTE')
       OR has_function_privilege('authenticated', v_function, 'EXECUTE')
       OR NOT has_function_privilege('service_role', v_function, 'EXECUTE') THEN
      RAISE EXCEPTION '164 self-check: % role privilege mismatch', v_signature;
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
      RAISE EXCEPTION '164 self-check: % unexpected grantee(s): %', v_signature, v_unexpected_acl;
    END IF;
  END LOOP;
END;
$$;

