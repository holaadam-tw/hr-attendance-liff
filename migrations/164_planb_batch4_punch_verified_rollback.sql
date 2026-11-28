-- Roll back only the Plan B batch 4 verified punch wrappers.
-- Legacy functions and their ACLs are not changed by this file.

DROP FUNCTION IF EXISTS public.quick_check_in_verified(text, double precision, double precision, text, text, text);
DROP FUNCTION IF EXISTS public.quick_check_out_after_clock_in_makeup_verified(text, double precision, double precision, text, text, text);
DROP FUNCTION IF EXISTS public.log_checkin_failure_verified(text, text, text, text, text, jsonb, uuid);
DROP FUNCTION IF EXISTS public.submit_makeup_punch_verified(text, date, text, time without time zone, text, text, uuid);
DROP FUNCTION IF EXISTS public.get_my_makeup_requests_verified(text, integer, uuid);

