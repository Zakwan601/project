-- Apply the migration first, then run this file inside BEGIN/ROLLBACK.
DO $$
DECLARE admin_id uuid; teacher uuid:=gen_random_uuid(); shared uuid:=gen_random_uuid();
  year_id uuid; class_a uuid; class_b uuid; student_a public.students; student_b public.students; student_second public.students;
  exam_type uuid; exam_a uuid; exam_b uuid; exam_combined uuid; bangla uuid; bangla2 uuid; english uuid; papers uuid;
  config_a uuid; config_b uuid; config_english uuid; config_combined uuid; amount integer; blocked boolean;
  suffix text:=left(replace(gen_random_uuid()::text,'-',''),12);
BEGIN
  SELECT id INTO STRICT admin_id FROM public.profiles WHERE role='admin' AND is_active LIMIT 1;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
    (teacher,'subject-teacher-'||suffix||'@example.invalid','{"full_name":"Subject teacher fixture"}'),
    (shared,'shared-teacher-'||suffix||'@example.invalid','{"full_name":"Shared teacher fixture"}');
  UPDATE public.profiles SET role='sub_admin',sub_admin_label='teacher',is_active=true,is_open_account=(id=shared) WHERE id IN(teacher,shared);
  INSERT INTO public.sub_admin_permissions(profile_id,permission_key,can_read,can_write)
    VALUES(teacher,'results',true,true),(shared,'results',true,true);
  INSERT INTO public.academic_years(name,start_date,end_date,is_current) VALUES('Subject access '||suffix,'2035-01-01','2035-12-31',false) RETURNING id INTO year_id;
  INSERT INTO public.classes(name,grade,section,class_group,academic_year_id,is_active) VALUES('Subject A '||suffix,'11','A','science',year_id,true) RETURNING id INTO class_a;
  INSERT INTO public.classes(name,grade,section,class_group,academic_year_id,is_active) VALUES('Subject B '||suffix,'11','B','science',year_id,true) RETURNING id INTO class_b;
  SELECT * INTO STRICT student_a FROM public.students WHERE is_active AND class_group='science' LIMIT 1;
  student_a.id:=gen_random_uuid();student_a.profile_id:=NULL;student_a.class_id:=class_a;student_a.roll_number:=NULL;
  student_a.admission_number:='SUBJECT-A-'||suffix;student_a.biometric_id:=NULL;student_a.graduated_on:=NULL;
  PERFORM set_config('app.promotion_effective_date','2035-01-01',true);
  INSERT INTO public.students SELECT (student_a).*;
  student_b:=student_a;student_b.id:=gen_random_uuid();student_b.class_id:=class_b;student_b.admission_number:='SUBJECT-B-'||suffix;
  INSERT INTO public.students SELECT (student_b).*;
  student_second:=student_a;student_second.id:=gen_random_uuid();student_second.admission_number:='SUBJECT-C-'||suffix;
  INSERT INTO public.students SELECT (student_second).*;
  SELECT id,first_paper_subject_id,second_paper_subject_id INTO STRICT papers,bangla,bangla2
    FROM public.result_subject_paper_groups WHERE class_group='science' AND code='101+102' AND is_active;
  SELECT id INTO STRICT english FROM public.subjects WHERE class_group='science' AND code='107' AND is_active;
  INSERT INTO public.result_exam_types(name) VALUES('Subject access '||suffix) RETURNING id INTO exam_type;
  INSERT INTO public.result_exams(class_id,academic_year_id,exam_type_id,title,exam_date,status) VALUES(class_a,year_id,exam_type,'Subject A','2035-03-01','draft') RETURNING id INTO exam_a;
  INSERT INTO public.result_exams(class_id,academic_year_id,exam_type_id,title,exam_date,status) VALUES(class_b,year_id,exam_type,'Subject B','2035-03-01','draft') RETURNING id INTO exam_b;
  INSERT INTO public.result_exams(class_id,academic_year_id,exam_type_id,title,exam_date,status,combine_subject_papers) VALUES(class_a,year_id,exam_type,'Combined','2035-03-02','draft',true) RETURNING id INTO exam_combined;
  INSERT INTO public.result_exam_subjects(exam_id,subject_id,creative_max,written_max,practical_max,pass_mark) VALUES(exam_a,bangla,70,30,0,33) RETURNING id INTO config_a;
  INSERT INTO public.result_exam_subjects(exam_id,subject_id,creative_max,written_max,practical_max,pass_mark) VALUES(exam_a,english,70,30,0,33) RETURNING id INTO config_english;
  INSERT INTO public.result_exam_subjects(exam_id,subject_id,creative_max,written_max,practical_max,pass_mark) VALUES(exam_b,bangla,70,30,0,33) RETURNING id INTO config_b;
  INSERT INTO public.result_exam_subjects(exam_id,subject_id,paper_group_id,creative_max,written_max,practical_max,pass_mark) VALUES(exam_combined,bangla,papers,70,30,0,33) RETURNING id INTO config_combined;
  INSERT INTO public.result_marks(exam_subject_id,student_id,written_marks) VALUES(config_english,student_a.id,20),(config_b,student_b.id,20);
  PERFORM public.set_teacher_classes(teacher,ARRAY[class_a]);
  PERFORM public.set_teacher_classes(shared,ARRAY[class_a]);
  PERFORM public.set_teacher_result_subjects(teacher,jsonb_build_array(jsonb_build_object('class_id',class_a,'subject_id',bangla)));
  blocked:=false;
  BEGIN PERFORM public.set_teacher_result_subjects(shared,jsonb_build_array(jsonb_build_object('class_id',class_a,'subject_id',bangla)));
    EXCEPTION WHEN raise_exception THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Shared account received marks access'; END IF;
  blocked:=false;
  BEGIN PERFORM public.set_teacher_result_subjects(teacher,jsonb_build_array(jsonb_build_object('class_id',class_b,'subject_id',bangla)));
    EXCEPTION WHEN raise_exception THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Unassigned class accepted'; END IF;

  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher,'role','authenticated')::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF NOT public.can_edit_result_subject(config_a) OR public.can_edit_result_subject(config_english)
    OR public.can_edit_result_subject(config_b) OR public.can_edit_result_subject(config_combined) THEN RAISE EXCEPTION 'Subject/paper/class scope incorrect'; END IF;
  IF public.has_permission('results','write') THEN RAISE EXCEPTION 'Subject teacher gained global results write'; END IF;
  IF (SELECT count(*) FROM public.get_writable_result_subjects())<>1 THEN RAISE EXCEPTION 'Writable subject directory leaked other subjects'; END IF;
  INSERT INTO public.result_marks(exam_subject_id,student_id,written_marks,entered_by) VALUES(config_a,student_a.id,10,teacher)
    ON CONFLICT(exam_subject_id,student_id) DO UPDATE SET written_marks=excluded.written_marks;
  UPDATE public.result_marks SET written_marks=15 WHERE exam_subject_id=config_a AND student_id=student_a.id;
  GET DIAGNOSTICS amount=ROW_COUNT;
  IF amount<>1 THEN RAISE EXCEPTION 'Assigned subject could not be updated'; END IF;
  UPDATE public.result_marks SET written_marks=5 WHERE exam_subject_id=config_english;
  GET DIAGNOSTICS amount=ROW_COUNT;
  IF amount<>0 THEN RAISE EXCEPTION 'Other subject updated'; END IF;
  DELETE FROM public.result_marks WHERE exam_subject_id=config_english;
  GET DIAGNOSTICS amount=ROW_COUNT;
  IF amount<>0 THEN RAISE EXCEPTION 'Other subject deleted'; END IF;
  blocked:=false;
  BEGIN INSERT INTO public.result_marks(exam_subject_id,student_id,written_marks) VALUES(config_english,student_second.id,10);
    EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Other subject insert accepted'; END IF;
  INSERT INTO public.result_marks(exam_subject_id,student_id,written_marks) VALUES(config_a,student_second.id,10);
  blocked:=false;
  BEGIN UPDATE public.result_marks SET exam_subject_id=config_english WHERE exam_subject_id=config_a AND student_id=student_second.id;
    EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Assigned row was moved to an unassigned subject'; END IF;
  blocked:=false;
  BEGIN INSERT INTO public.result_marks(exam_subject_id,student_id,written_marks) VALUES(config_b,student_b.id,10) ON CONFLICT(exam_subject_id,student_id) DO UPDATE SET written_marks=excluded.written_marks;
    EXCEPTION WHEN insufficient_privilege OR raise_exception THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Other class upsert accepted'; END IF;
  IF (SELECT count(*) FROM public.result_marks WHERE exam_subject_id=config_english)<>1 THEN RAISE EXCEPTION 'Existing result read access was removed'; END IF;
  UPDATE public.result_exams SET title='Forbidden' WHERE id=exam_a;
  GET DIAGNOSTICS amount=ROW_COUNT;
  IF amount<>0 THEN RAISE EXCEPTION 'Teacher changed examination'; END IF;
  UPDATE public.result_exam_subjects SET pass_mark=20 WHERE id=config_a;
  GET DIAGNOSTICS amount=ROW_COUNT;
  IF amount<>0 THEN RAISE EXCEPTION 'Teacher changed subject configuration'; END IF;
  blocked:=false;
  BEGIN PERFORM public.set_teacher_result_subjects(teacher,'[]'); EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Teacher changed their assignments'; END IF;

  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  PERFORM public.set_teacher_result_subjects(teacher,jsonb_build_array(jsonb_build_object('class_id',class_a,'subject_id',bangla),jsonb_build_object('class_id',class_a,'subject_id',bangla2)));
  PERFORM public.set_teacher_classes(teacher,ARRAY[class_a,class_b]);
  IF (SELECT count(*) FROM public.teacher_result_subject_assignments WHERE profile_id=teacher)<>2 THEN RAISE EXCEPTION 'Class update erased retained subject grants'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher,'role','authenticated')::text,true);
  IF NOT public.can_edit_result_subject(config_combined) THEN RAISE EXCEPTION 'Paired-paper permission did not allow combined marks'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  INSERT INTO public.result_marks(exam_subject_id,student_id,creative_marks,written_marks)
    SELECT c.id,s.id,50,20 FROM public.result_exam_subjects c CROSS JOIN public.students s
      WHERE c.exam_id=exam_a AND s.id IN(student_a.id,student_second.id)
    ON CONFLICT(exam_subject_id,student_id) DO UPDATE SET creative_marks=excluded.creative_marks,written_marks=excluded.written_marks;
  UPDATE public.result_exams SET status='published' WHERE id=exam_a;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher,'role','authenticated')::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  UPDATE public.result_marks SET written_marks=18 WHERE exam_subject_id=config_a;
  GET DIAGNOSTICS amount=ROW_COUNT;
  IF amount<>0 THEN RAISE EXCEPTION 'Published marks updated'; END IF;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  UPDATE public.profiles SET is_open_account=true WHERE id=teacher;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher,'role','authenticated')::text,true);
  IF public.can_edit_result_subject(config_combined) THEN RAISE EXCEPTION 'Shared account retained subject write access'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  UPDATE public.profiles SET is_open_account=false,is_active=false WHERE id=teacher;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher,'role','authenticated')::text,true);
  IF public.can_edit_result_subject(config_combined) THEN RAISE EXCEPTION 'Inactive account retained marks access'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  UPDATE public.profiles SET is_active=true WHERE id=teacher;
  PERFORM public.set_teacher_classes(teacher,ARRAY[class_b]);
  IF EXISTS(SELECT 1 FROM public.teacher_result_subject_assignments WHERE profile_id=teacher) THEN RAISE EXCEPTION 'Removed class retained subject grants'; END IF;
  IF NOT public.can_edit_result_subject(config_b) THEN RAISE EXCEPTION 'Admin lost draft marks access'; END IF;
END $$;
SELECT 'Subject/class isolation, shared read-only, assigned upserts, paired papers, published locks, admin-only assignments, revocation and admin access passed; fixtures rolled back' AS verification;
