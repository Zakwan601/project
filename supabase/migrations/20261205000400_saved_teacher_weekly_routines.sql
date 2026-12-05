BEGIN;
CREATE TABLE public.teacher_weekly_routines (
  teacher_profile_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  routine jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.teacher_weekly_routines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.teacher_weekly_routines FROM PUBLIC,anon,authenticated;

-- Rebuild on writes, never on a teacher's page request.
CREATE FUNCTION public.refresh_teacher_weekly_routine(p_teacher_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE payload jsonb;
BEGIN
  IF p_teacher_id IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_teacher_id::text,0));
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_teacher_id AND role='sub_admin' AND sub_admin_label='teacher' AND is_active) THEN
    DELETE FROM public.teacher_weekly_routines WHERE teacher_profile_id=p_teacher_id;
    RETURN;
  END IF;
  WITH entries AS MATERIALIZED (
    SELECT r.id,r.day_of_week,r.start_time,r.end_time,r.class_id,c.name AS class_name,
      a.name AS academic_session,r.subject_name,r.subject_name_bn,r.entry_kind,
      coalesce(nullif(r.room,''),s.room,'') AS room,s.effective_from
    FROM public.class_routine_entries r JOIN public.classes c ON c.id=r.class_id AND c.is_active
    LEFT JOIN public.academic_years a ON a.id=c.academic_year_id
    LEFT JOIN public.class_routine_settings s ON s.class_id=c.id
    WHERE r.teacher_profile_id=p_teacher_id
  ), slots AS (
    SELECT DISTINCT start_time,end_time FROM entries
  ), days AS (
    SELECT DISTINCT day_of_week FROM entries
  )
  SELECT jsonb_build_object(
    'slots',coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY start_time,end_time) FROM slots s),'[]'::jsonb),
    'days',coalesce((SELECT jsonb_agg(jsonb_build_object('day_of_week',d.day_of_week,
      'cells',(SELECT jsonb_agg(coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY class_name,id)
        FROM entries e WHERE e.day_of_week=d.day_of_week AND e.start_time=s.start_time AND e.end_time=s.end_time),'[]'::jsonb)
        ORDER BY s.start_time,s.end_time) FROM slots s)) ORDER BY d.day_of_week) FROM days d),'[]'::jsonb)
  ) INTO payload;
  INSERT INTO public.teacher_weekly_routines(teacher_profile_id,routine,updated_at)
    VALUES(p_teacher_id,payload,clock_timestamp())
    ON CONFLICT(teacher_profile_id) DO UPDATE SET routine=EXCLUDED.routine,updated_at=EXCLUDED.updated_at;
END $$;
REVOKE ALL ON FUNCTION public.refresh_teacher_weekly_routine(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.sync_teacher_weekly_routines() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE ids uuid[]; teacher_id uuid;
BEGIN
  IF TG_TABLE_NAME='class_routine_entries' THEN
    IF TG_OP<>'INSERT' THEN ids:=array_append(ids,OLD.teacher_profile_id); END IF;
    IF TG_OP<>'DELETE' THEN ids:=array_append(ids,NEW.teacher_profile_id); END IF;
  ELSIF TG_TABLE_NAME='profiles' THEN
    ids:=ARRAY[NEW.id];
  ELSIF TG_TABLE_NAME='academic_years' THEN
    SELECT array_agg(DISTINCT r.teacher_profile_id) INTO ids FROM public.class_routine_entries r
      JOIN public.classes c ON c.id=r.class_id WHERE c.academic_year_id=NEW.id;
  ELSE
    SELECT array_agg(DISTINCT teacher_profile_id) INTO ids FROM public.class_routine_entries
      WHERE class_id=CASE WHEN TG_TABLE_NAME='classes' THEN
        coalesce(to_jsonb(NEW)->>'id',to_jsonb(OLD)->>'id')::uuid
        ELSE coalesce(to_jsonb(NEW)->>'class_id',to_jsonb(OLD)->>'class_id')::uuid END;
  END IF;
  FOR teacher_id IN SELECT DISTINCT id FROM unnest(ids) id WHERE id IS NOT NULL ORDER BY id LOOP
    PERFORM public.refresh_teacher_weekly_routine(teacher_id);
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.sync_teacher_weekly_routines() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER teacher_weekly_entries_sync AFTER INSERT OR UPDATE OR DELETE ON public.class_routine_entries
  FOR EACH ROW EXECUTE FUNCTION public.sync_teacher_weekly_routines();
CREATE TRIGGER teacher_weekly_classes_sync AFTER UPDATE OF name,is_active,academic_year_id ON public.classes
  FOR EACH ROW EXECUTE FUNCTION public.sync_teacher_weekly_routines();
CREATE TRIGGER teacher_weekly_settings_sync AFTER INSERT OR UPDATE OR DELETE ON public.class_routine_settings
  FOR EACH ROW EXECUTE FUNCTION public.sync_teacher_weekly_routines();
CREATE TRIGGER teacher_weekly_year_sync AFTER UPDATE OF name ON public.academic_years
  FOR EACH ROW EXECUTE FUNCTION public.sync_teacher_weekly_routines();
CREATE TRIGGER teacher_weekly_profile_sync AFTER UPDATE OF role,sub_admin_label,is_active ON public.profiles
  FOR EACH ROW WHEN (OLD.role IS DISTINCT FROM NEW.role OR OLD.sub_admin_label IS DISTINCT FROM NEW.sub_admin_label OR OLD.is_active IS DISTINCT FROM NEW.is_active)
  EXECUTE FUNCTION public.sync_teacher_weekly_routines();

CREATE FUNCTION public.get_my_saved_teacher_routine() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='sub_admin' AND sub_admin_label='teacher' AND is_active) THEN
    RAISE EXCEPTION 'An active teacher account is required' USING ERRCODE='42501';
  END IF;
  RETURN coalesce((SELECT routine||jsonb_build_object('updated_at',updated_at)
    FROM public.teacher_weekly_routines WHERE teacher_profile_id=auth.uid()),'{"slots":[],"days":[],"updated_at":null}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.get_my_saved_teacher_routine() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_my_saved_teacher_routine() TO authenticated;

DO $$ DECLARE teacher_id uuid; BEGIN
  FOR teacher_id IN SELECT DISTINCT teacher_profile_id FROM public.class_routine_entries WHERE teacher_profile_id IS NOT NULL ORDER BY teacher_profile_id LOOP
    PERFORM public.refresh_teacher_weekly_routine(teacher_id);
  END LOOP;
END $$;
COMMIT;
