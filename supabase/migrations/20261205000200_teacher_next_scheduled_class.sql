BEGIN;
CREATE OR REPLACE FUNCTION public.get_my_teacher_routine(p_at timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE local_day date:=(p_at AT TIME ZONE 'Asia/Dhaka')::date; result jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='sub_admin' AND sub_admin_label='teacher' AND is_active) THEN
    RAISE EXCEPTION 'An active teacher account is required' USING ERRCODE='42501';
  END IF;
  WITH assigned AS (
    SELECT r.*,c.name AS class_name,a.name AS academic_session,
      greatest(local_day,settings.effective_from,a.start_date) AS starts_on,
      coalesce(a.end_date,greatest(local_day,settings.effective_from,a.start_date)+366) AS ends_on
    FROM public.class_routine_entries r JOIN public.classes c ON c.id=r.class_id AND c.is_active
    LEFT JOIN public.academic_years a ON a.id=c.academic_year_id
    LEFT JOIN public.class_routine_settings settings ON settings.class_id=c.id
    WHERE r.teacher_profile_id=auth.uid()
  ), today AS (
    SELECT r.*,EXISTS(SELECT 1 FROM public.holidays h WHERE h.date=local_day AND (h.class_ids IS NULL OR r.class_id=ANY(h.class_ids))) AS holiday
    FROM assigned r WHERE r.day_of_week=extract(dow FROM local_day) AND r.starts_on<=local_day AND r.ends_on>=local_day
  ), upcoming AS (
    SELECT r.*,candidate.class_date,(candidate.class_date+r.start_time) AT TIME ZONE 'Asia/Dhaka' AS starts_at,
      (candidate.class_date+r.end_time) AT TIME ZONE 'Asia/Dhaka' AS ends_at
    FROM assigned r CROSS JOIN LATERAL (
      SELECT day::date AS class_date FROM generate_series(
        (r.starts_on+((r.day_of_week-extract(dow FROM r.starts_on)::integer+7)%7))::timestamp,
        r.ends_on::timestamp,interval '1 week') day
      WHERE (day::date+r.start_time) AT TIME ZONE 'Asia/Dhaka'>p_at
        AND NOT EXISTS(SELECT 1 FROM public.holidays h WHERE h.date=day::date AND (h.class_ids IS NULL OR r.class_id=ANY(h.class_ids)))
      ORDER BY day LIMIT 1
    ) candidate
    ORDER BY starts_at,r.class_name,r.id LIMIT 1
  )
  SELECT jsonb_build_object('server_now',p_at,'date',local_day,
    'has_assignments',EXISTS(SELECT 1 FROM assigned),'holiday',coalesce(bool_or(holiday),false),
    'periods',coalesce(jsonb_agg(jsonb_build_object('id',id,'class_id',class_id,'class_name',class_name,
      'academic_session',academic_session,'subject_name',subject_name,'subject_name_bn',subject_name_bn,
      'entry_kind',entry_kind,'start_time',start_time,'end_time',end_time,'room',room)
      ORDER BY start_time,end_time,class_name) FILTER(WHERE NOT holiday),'[]'::jsonb),
    'next',(SELECT jsonb_build_object('id',id,'class_id',class_id,'class_name',class_name,'academic_session',academic_session,
      'subject_name',subject_name,'subject_name_bn',subject_name_bn,'entry_kind',entry_kind,'start_time',start_time,'end_time',end_time,
      'room',room,'class_date',class_date,'starts_at',starts_at,'ends_at',ends_at) FROM upcoming)) INTO result FROM today;
  RETURN result;
END $$;
COMMIT;
