BEGIN;
ALTER TABLE public.class_routine_entries ADD COLUMN teacher_profile_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL;
CREATE INDEX class_routine_teacher_day_idx ON public.class_routine_entries(teacher_profile_id,day_of_week,start_time)
  WHERE teacher_profile_id IS NOT NULL;

CREATE FUNCTION public.validate_routine_teacher_account() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.teacher_profile_id IS NOT DISTINCT FROM OLD.teacher_profile_id THEN RETURN NEW; END IF;
  IF NEW.teacher_profile_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.profiles p
    WHERE p.id=NEW.teacher_profile_id AND p.role='sub_admin' AND p.sub_admin_label='teacher' AND p.is_active) THEN
    RAISE EXCEPTION 'Choose an active teacher account';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER validate_routine_teacher_account BEFORE INSERT OR UPDATE OF teacher_profile_id ON public.class_routine_entries
  FOR EACH ROW EXECUTE FUNCTION public.validate_routine_teacher_account();

-- Returns only the caller's assigned periods. Public routine payloads never include account identifiers.
CREATE FUNCTION public.get_my_teacher_routine(p_at timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE local_day date:=(p_at AT TIME ZONE 'Asia/Dhaka')::date; result jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='sub_admin' AND sub_admin_label='teacher' AND is_active) THEN
    RAISE EXCEPTION 'An active teacher account is required' USING ERRCODE='42501';
  END IF;
  WITH today AS (
    SELECT r.*,c.name AS class_name,a.name AS academic_session,
      EXISTS(SELECT 1 FROM public.holidays h WHERE h.date=local_day AND (h.class_ids IS NULL OR c.id=ANY(h.class_ids))) AS holiday
    FROM public.class_routine_entries r JOIN public.classes c ON c.id=r.class_id AND c.is_active
    LEFT JOIN public.academic_years a ON a.id=c.academic_year_id
    LEFT JOIN public.class_routine_settings settings ON settings.class_id=c.id
    WHERE r.teacher_profile_id=auth.uid() AND r.day_of_week=extract(dow FROM local_day)
      AND (settings.effective_from IS NULL OR settings.effective_from<=local_day)
      AND (a.start_date IS NULL OR a.start_date<=local_day) AND (a.end_date IS NULL OR a.end_date>=local_day)
  )
  SELECT jsonb_build_object('server_now',p_at,'date',local_day,
    'has_assignments',EXISTS(SELECT 1 FROM public.class_routine_entries r JOIN public.classes c ON c.id=r.class_id AND c.is_active WHERE r.teacher_profile_id=auth.uid()),
    'holiday',coalesce(bool_or(holiday),false),
    'periods',coalesce(jsonb_agg(jsonb_build_object('id',id,'class_id',class_id,'class_name',class_name,
      'academic_session',academic_session,'subject_name',subject_name,'subject_name_bn',subject_name_bn,
      'entry_kind',entry_kind,'start_time',start_time,'end_time',end_time,'room',room)
      ORDER BY start_time,end_time,class_name) FILTER(WHERE NOT holiday),'[]'::jsonb)) INTO result FROM today;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.get_my_teacher_routine(timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_my_teacher_routine(timestamptz) TO authenticated;
COMMIT;
