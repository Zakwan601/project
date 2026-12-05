-- Run inside BEGIN/ROLLBACK; all accounts and timetable changes are temporary.
DO $$
DECLARE admin_id uuid; teacher_a uuid:=gen_random_uuid(); teacher_b uuid:=gen_random_uuid(); class_a uuid; class_b uuid;
  entry_a uuid; entry_b uuid; entry_c uuid; payload jsonb; stored_at timestamptz; blocked boolean;
  suffix text:=left(replace(gen_random_uuid()::text,'-',''),12);
BEGIN
  SELECT id INTO STRICT admin_id FROM public.profiles WHERE role='admin' AND is_active LIMIT 1;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',admin_id,'role','authenticated')::text,true);
  INSERT INTO auth.users(id,email,raw_user_meta_data) VALUES
    (teacher_a,'weekly-a-'||suffix||'@example.invalid','{"full_name":"Weekly A"}'),
    (teacher_b,'weekly-b-'||suffix||'@example.invalid','{"full_name":"Weekly B"}');
  UPDATE public.profiles SET role='sub_admin',sub_admin_label='teacher',is_active=true WHERE id IN(teacher_a,teacher_b);
  INSERT INTO public.classes(name,grade,section,class_group,is_active) VALUES('Weekly Science '||suffix,'11','A','science',true) RETURNING id INTO class_a;
  INSERT INTO public.classes(name,grade,section,class_group,is_active) VALUES('Weekly Humanities '||suffix,'12','B','humanities',true) RETURNING id INTO class_b;
  INSERT INTO public.class_routine_entries(class_id,day_of_week,start_time,end_time,subject_name,teacher_profile_id) VALUES(class_a,0,'08:30','09:15','Bangla',teacher_a) RETURNING id INTO entry_a;
  INSERT INTO public.class_routine_entries(class_id,day_of_week,start_time,end_time,subject_name,teacher_profile_id) VALUES(class_b,1,'09:15','10:00','English',teacher_a) RETURNING id INTO entry_b;
  INSERT INTO public.class_routine_entries(class_id,day_of_week,start_time,end_time,subject_name,teacher_profile_id) VALUES(class_a,0,'08:30','09:15','ICT',teacher_b) RETURNING id INTO entry_c;
  SELECT updated_at INTO stored_at FROM public.teacher_weekly_routines WHERE teacher_profile_id=teacher_a;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher_a,'role','authenticated')::text,true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  payload:=public.get_my_saved_teacher_routine();
  IF jsonb_array_length(payload->'slots')<>2 OR jsonb_array_length(payload->'days')<>2
    OR payload->'days'->0->'cells'->0->0->>'id'<>entry_a::text
    OR payload->'days'->1->'cells'->1->0->>'id'<>entry_b::text
    OR payload::text LIKE '%'||entry_c::text||'%' THEN RAISE EXCEPTION 'Combined timetable is incomplete or crosses teacher boundaries: %',payload; END IF;
  IF (public.get_my_saved_teacher_routine()->>'updated_at')::timestamptz<>stored_at THEN RAISE EXCEPTION 'Read recomputed saved routine'; END IF;
  blocked:=false;
  BEGIN PERFORM 1 FROM public.teacher_weekly_routines; EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Private snapshots can be read directly'; END IF;
  blocked:=false;
  BEGIN PERFORM public.refresh_teacher_weekly_routine(teacher_b); EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Teacher can run private cache writer'; END IF;
  EXECUTE 'RESET ROLE';
  UPDATE public.class_routine_entries SET teacher_profile_id=teacher_b WHERE id=entry_b;
  payload:=public.get_my_saved_teacher_routine();
  IF jsonb_array_length(payload->'days')<>1 OR payload::text LIKE '%'||entry_b::text||'%' THEN RAISE EXCEPTION 'Reassigned entry stayed in previous teacher routine'; END IF;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher_b,'role','authenticated')::text,true);
  IF public.get_my_saved_teacher_routine()::text NOT LIKE '%'||entry_b::text||'%' THEN RAISE EXCEPTION 'New teacher routine missing reassigned entry'; END IF;
  UPDATE public.classes SET name='Renamed weekly class' WHERE id=class_b;
  IF public.get_my_saved_teacher_routine()::text NOT LIKE '%Renamed weekly class%' THEN RAISE EXCEPTION 'Class rename not synchronized'; END IF;
  UPDATE public.class_routine_entries SET subject_name='Updated English',start_time='10:00',end_time='10:45' WHERE id=entry_b;
  payload:=public.get_my_saved_teacher_routine();
  IF payload::text NOT LIKE '%Updated English%' OR payload->'slots'->1->>'start_time'<>'10:00:00' THEN RAISE EXCEPTION 'Routine edit not synchronized'; END IF;
  INSERT INTO public.class_routine_settings(class_id,title,periods,room) VALUES(class_b,'Fixture','[{"number":1,"start_time":"10:00","end_time":"10:45","kind":"lesson"}]','201');
  IF public.get_my_saved_teacher_routine()->'days'->1->'cells'->1->0->>'room'<>'201' THEN RAISE EXCEPTION 'Settings room not synchronized'; END IF;
  DELETE FROM public.class_routine_settings WHERE class_id=class_b;
  IF public.get_my_saved_teacher_routine()->'days'->1->'cells'->1->0->>'room'<>'' THEN RAISE EXCEPTION 'Deleted settings not synchronized'; END IF;
  UPDATE public.classes SET is_active=false WHERE id=class_b;
  IF public.get_my_saved_teacher_routine()::text LIKE '%'||entry_b::text||'%' THEN RAISE EXCEPTION 'Inactive class retained'; END IF;
  UPDATE public.classes SET is_active=true WHERE id=class_b;
  DELETE FROM public.class_routine_entries WHERE id=entry_c;
  IF public.get_my_saved_teacher_routine()::text LIKE '%'||entry_c::text||'%' THEN RAISE EXCEPTION 'Deleted entry retained'; END IF;
  DELETE FROM public.classes WHERE id=class_b;
  IF jsonb_array_length(public.get_my_saved_teacher_routine()->'days')<>0 THEN RAISE EXCEPTION 'Class deletion left stale periods'; END IF;
  UPDATE public.profiles SET is_active=false WHERE id=teacher_a;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',teacher_a,'role','authenticated')::text,true);
  blocked:=false;
  BEGIN PERFORM public.get_my_saved_teacher_routine(); EXCEPTION WHEN insufficient_privilege THEN blocked:=true; END;
  IF NOT blocked THEN RAISE EXCEPTION 'Inactive teacher read saved routine'; END IF;
  UPDATE public.profiles SET is_active=true WHERE id=teacher_a;
  IF jsonb_array_length(public.get_my_saved_teacher_routine()->'days')<>1 THEN RAISE EXCEPTION 'Reactivated teacher routine missing'; END IF;
  IF has_function_privilege('anon','public.get_my_saved_teacher_routine()','EXECUTE') THEN RAISE EXCEPTION 'Anonymous routine read allowed'; END IF;
END $$;
SELECT 'Saved teacher routines: combined classes, unchanged reads, private access, reassignment, edits, settings, deletion and account lifecycle passed; fixtures rolled back' AS verification;
