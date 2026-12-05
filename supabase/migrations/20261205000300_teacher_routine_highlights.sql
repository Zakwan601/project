BEGIN;
-- Return only period IDs owned by the caller; keep account links out of public routines.
CREATE FUNCTION public.get_my_teacher_routine_entry_ids(p_class_id uuid) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='sub_admin' AND sub_admin_label='teacher' AND is_active) THEN
    RAISE EXCEPTION 'An active teacher account is required' USING ERRCODE='42501';
  END IF;
  RETURN ARRAY(SELECT r.id FROM public.class_routine_entries r
    JOIN public.classes c ON c.id=r.class_id AND c.is_active
    WHERE r.teacher_profile_id=auth.uid() AND r.class_id=p_class_id ORDER BY r.id);
END $$;
REVOKE ALL ON FUNCTION public.get_my_teacher_routine_entry_ids(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_my_teacher_routine_entry_ids(uuid) TO authenticated;
COMMIT;
