BEGIN;

CREATE TABLE public.teacher_result_subject_assignments (
  profile_id uuid NOT NULL,
  class_id uuid NOT NULL,
  subject_id uuid NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(profile_id,class_id,subject_id),
  FOREIGN KEY(profile_id,class_id) REFERENCES public.teacher_class_assignments(profile_id,class_id) ON DELETE CASCADE
);
ALTER TABLE public.teacher_result_subject_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.teacher_result_subject_assignments FROM anon,authenticated;
GRANT SELECT ON public.teacher_result_subject_assignments TO authenticated;
GRANT ALL ON public.teacher_result_subject_assignments TO service_role;
CREATE POLICY teacher_subject_assignments_read ON public.teacher_result_subject_assignments FOR SELECT TO authenticated
  USING (profile_id=auth.uid() OR EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='admin' AND is_active));

-- Updating a teacher's classes preserves subject grants for classes that remain assigned.
DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('public.set_teacher_classes(uuid,uuid[])'::regprocedure);
  definition:=replace(definition,'DELETE FROM public.teacher_class_assignments WHERE profile_id = p_profile_id;',
    'DELETE FROM public.teacher_class_assignments WHERE profile_id = p_profile_id AND NOT (class_id=ANY(p_class_ids));');
  definition:=replace(definition,'AS id) requested;', 'AS id) requested ON CONFLICT DO NOTHING;');
  IF position('class_id=ANY(p_class_ids)' IN definition)=0 OR position('ON CONFLICT DO NOTHING' IN definition)=0 THEN
    RAISE EXCEPTION 'Teacher class assignment preservation patch did not match';
  END IF;
  EXECUTE definition;
END $$;

-- Teachers retain module read grants; marks editing uses the narrower subject permission below.
-- A results write checkbox must never expand a subject teacher into an examination administrator.
DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('public.has_permission(text,text)'::regprocedure);
  definition:=replace(definition,'''announcements'',''vacations''','''announcements'',''vacations'',''results''');
  IF position('''vacations'',''results''' IN definition)=0 THEN RAISE EXCEPTION 'Teacher permission guard did not match'; END IF;
  EXECUTE definition;
END $$;

CREATE FUNCTION public.set_teacher_result_subjects(p_profile_id uuid,p_assignments jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='admin' AND is_active) THEN
    RAISE EXCEPTION 'Only a full administrator can assign result subjects' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.profiles WHERE id=p_profile_id AND role='sub_admin' AND sub_admin_label='teacher'
    AND is_active AND NOT is_open_account FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an active individual teacher account. Shared accounts remain read-only for results'; END IF;
  IF p_assignments IS NULL OR jsonb_typeof(p_assignments)<>'array' THEN RAISE EXCEPTION 'Choose valid class and subject assignments'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_to_recordset(p_assignments) r(class_id uuid,subject_id uuid)
    LEFT JOIN public.teacher_class_assignments a ON a.profile_id=p_profile_id AND a.class_id=r.class_id
    LEFT JOIN public.classes c ON c.id=r.class_id
    LEFT JOIN public.subjects s ON s.id=r.subject_id
    WHERE a.class_id IS NULL OR s.id IS NULL OR NOT s.is_active OR s.class_group<>c.class_group) THEN
    RAISE EXCEPTION 'Assign the teacher to the class first and choose subjects from that class group';
  END IF;
  DELETE FROM public.teacher_result_subject_assignments WHERE profile_id=p_profile_id;
  INSERT INTO public.teacher_result_subject_assignments(profile_id,class_id,subject_id)
    SELECT DISTINCT p_profile_id,class_id,subject_id FROM jsonb_to_recordset(p_assignments) r(class_id uuid,subject_id uuid);
  IF jsonb_array_length(p_assignments)>0 THEN
    INSERT INTO public.sub_admin_permissions(profile_id,permission_key,can_read,can_write)
      VALUES(p_profile_id,'results',true,false)
      ON CONFLICT(profile_id,permission_key) DO UPDATE SET can_read=true,can_write=false;
  END IF;
END $$;

CREATE FUNCTION public.can_edit_result_subject(p_exam_subject_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.result_exam_subjects config
    JOIN public.result_exams exam ON exam.id=config.exam_id
    JOIN public.profiles actor ON actor.id=auth.uid() AND actor.is_active
    LEFT JOIN public.result_subject_paper_groups papers ON papers.id=config.paper_group_id
    WHERE config.id=p_exam_subject_id AND exam.status='draft'
      AND public.teacher_can_access_exam(exam.id)
      AND (
        (NOT public.is_class_restricted_teacher() AND public.has_permission('results','write'))
        OR (actor.role='sub_admin' AND actor.sub_admin_label='teacher' AND NOT actor.is_open_account
          AND public.has_permission('results','read')
          AND NOT EXISTS (
            SELECT 1 FROM unnest(CASE WHEN config.paper_group_id IS NULL THEN ARRAY[config.subject_id]
              ELSE ARRAY[papers.first_paper_subject_id,papers.second_paper_subject_id] END) required(subject_id)
            WHERE NOT EXISTS (SELECT 1 FROM public.teacher_result_subject_assignments assignment
              WHERE assignment.profile_id=actor.id AND assignment.class_id=exam.class_id AND assignment.subject_id=required.subject_id)
          ))
      )
  );
$$;

CREATE FUNCTION public.get_writable_result_subjects()
RETURNS TABLE(exam_id uuid,exam_subject_id uuid,class_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT config.exam_id,config.id,exam.class_id FROM public.result_exam_subjects config
  JOIN public.result_exams exam ON exam.id=config.exam_id WHERE public.can_edit_result_subject(config.id);
$$;

DROP POLICY result_marks_staff_insert ON public.result_marks;
DROP POLICY result_marks_staff_update ON public.result_marks;
DROP POLICY result_marks_staff_delete ON public.result_marks;
CREATE POLICY result_marks_staff_insert ON public.result_marks FOR INSERT TO authenticated
  WITH CHECK(public.can_edit_result_subject(exam_subject_id));
CREATE POLICY result_marks_staff_update ON public.result_marks FOR UPDATE TO authenticated
  USING(public.can_edit_result_subject(exam_subject_id)) WITH CHECK(public.can_edit_result_subject(exam_subject_id));
CREATE POLICY result_marks_staff_delete ON public.result_marks FOR DELETE TO authenticated
  USING(public.can_edit_result_subject(exam_subject_id));

REVOKE ALL ON FUNCTION public.set_teacher_result_subjects(uuid,jsonb),public.can_edit_result_subject(uuid),public.get_writable_result_subjects() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.set_teacher_result_subjects(uuid,jsonb),public.can_edit_result_subject(uuid),public.get_writable_result_subjects() TO authenticated,service_role;
COMMIT;
