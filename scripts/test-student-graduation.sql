-- Run after the migration inside BEGIN/ROLLBACK. Uses synthetic student identities only.
DO $$
DECLARE template public.students; class_template public.classes; sid uuid:=gen_random_uuid(); sid11 uuid:=gen_random_uuid();
  actor uuid; job uuid; token uuid:=gen_random_uuid(); copy jsonb; caught boolean;
  processed_id uuid:=gen_random_uuid(); pending_id uuid:=gen_random_uuid(); before_count integer; future_session uuid; today_session uuid;
  today date:=(now() AT TIME ZONE 'Asia/Dhaka')::date;
BEGIN
  SELECT id INTO STRICT actor FROM public.profiles WHERE role='admin' AND is_active LIMIT 1;
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','service_role','sub',actor)::text,true);
  SELECT s.* INTO STRICT template FROM public.students s JOIN public.classes c ON c.id=s.class_id WHERE c.grade='11' AND s.is_active LIMIT 1;
  template.id:=sid11; template.profile_id:=NULL; template.admission_number:='GRAD-TEST-'||sid11;
  template.biometric_id:=NULL; template.roll_number:=NULL; template.created_at:=now(); template.updated_at:=now(); template.graduated_on:=NULL;
  INSERT INTO public.students SELECT (template).*;
  caught:=false;
  BEGIN PERFORM public.start_student_graduation(ARRAY[sid11],today,actor);
    EXCEPTION WHEN OTHERS THEN caught:=true; END;
  IF NOT caught THEN RAISE EXCEPTION 'Class 11 student graduated'; END IF;
  SELECT s.* INTO STRICT template FROM public.students s JOIN public.classes c ON c.id=s.class_id WHERE c.grade='12' AND s.is_active LIMIT 1;
  SELECT * INTO class_template FROM public.classes WHERE id=template.class_id;
  class_template.id:=gen_random_uuid(); class_template.name:='Graduation fixture '||left(sid::text,8);
  class_template.section:='G-'||left(sid::text,8);
  INSERT INTO public.classes SELECT (class_template).*;
  template.class_id:=class_template.id;
  template.id:=sid; template.profile_id:=NULL; template.admission_number:='GRAD-TEST-'||sid;
  template.biometric_id:=NULL; template.roll_number:=NULL; template.created_at:=now(); template.updated_at:=now(); template.graduated_on:=NULL;
  INSERT INTO public.students SELECT (template).*;
  INSERT INTO public.attendance_sessions(class_id,date,session_type,source) VALUES(template.class_id,today,'full_day','system') RETURNING id INTO today_session;
  INSERT INTO public.attendance_records(session_id,student_id,status) VALUES(today_session,sid,'present');
  INSERT INTO public.attendance_sessions(class_id,date,session_type,source) VALUES(template.class_id,today+1,'full_day','manual') ON CONFLICT(class_id,date) DO NOTHING;
  SELECT id INTO future_session FROM public.attendance_sessions WHERE class_id=template.class_id AND date=today+1;
  INSERT INTO public.attendance_records(session_id,student_id,status) VALUES(future_session,sid,'absent');
  INSERT INTO public.device_logs(id,student_biometric_id,punched_at,processed)
    VALUES(processed_id,template.admission_number,today::timestamp AT TIME ZONE 'Asia/Dhaka',true),
      (pending_id,template.admission_number,today::timestamp AT TIME ZONE 'Asia/Dhaka',false);
  SELECT count(*) INTO before_count FROM public.students;
  caught:=false;
  BEGIN PERFORM public.start_student_graduation(ARRAY[sid],today+1,actor);
    EXCEPTION WHEN OTHERS THEN caught:=true; END;
  IF NOT caught THEN RAISE EXCEPTION 'Future graduation accepted'; END IF;
  caught:=false;
  BEGIN PERFORM public.start_student_graduation(ARRAY[sid],today,NULL);
    EXCEPTION WHEN OTHERS THEN caught:=true; END;
  IF NOT caught THEN RAISE EXCEPTION 'Unauthorized graduation accepted'; END IF;
  job:=public.start_student_graduation(ARRAY[sid],today,actor);
  IF NOT public.claim_student_graduation(job,token) THEN RAISE EXCEPTION 'Lease not acquired'; END IF;
  IF public.claim_student_graduation(job,gen_random_uuid()) THEN RAISE EXCEPTION 'Concurrent lease accepted'; END IF;
  copy:=public.prepare_student_graduation(job,token);
  IF jsonb_array_length(copy->'snapshot'->'device_logs')<>2 THEN RAISE EXCEPTION 'Punch snapshot incomplete'; END IF;
  IF jsonb_array_length(copy->'snapshot'->'student_enrollments')<>1 THEN RAISE EXCEPTION 'Enrollment snapshot incomplete'; END IF;
  IF EXISTS (SELECT 1 FROM public.students WHERE id=sid AND NOT is_active) THEN RAISE EXCEPTION 'Student graduated before verification'; END IF;
  caught:=false;
  BEGIN PERFORM public.finish_student_graduation(job,token,sid,'incorrect-checksum');
    EXCEPTION WHEN OTHERS THEN caught:=true; END;
  IF NOT caught OR NOT EXISTS (SELECT 1 FROM public.device_logs WHERE id=processed_id) THEN RAISE EXCEPTION 'Unverified source deletion'; END IF;
  UPDATE public.students SET first_name='Changed during copy' WHERE id=sid;
  caught:=false;
  BEGIN PERFORM public.finish_student_graduation(job,token,sid,copy->>'checksum');
    EXCEPTION WHEN OTHERS THEN caught:=true; END;
  IF NOT caught THEN RAISE EXCEPTION 'Concurrent data change was ignored'; END IF;
  copy:=public.prepare_student_graduation(job,token);
  PERFORM public.finish_student_graduation(job,token,sid,copy->>'checksum');
  PERFORM public.finish_student_graduation(job,token,sid,copy->>'checksum'); -- idempotent
  IF EXISTS (SELECT 1 FROM public.device_logs WHERE id=processed_id) OR NOT EXISTS (SELECT 1 FROM public.device_logs WHERE id=pending_id) THEN RAISE EXCEPTION 'Processed/unprocessed retention incorrect'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.students WHERE id=sid AND NOT is_active AND graduated_on=today) THEN RAISE EXCEPTION 'Graduate identity missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.student_enrollments WHERE student_id=sid AND ended_on=today AND status='graduated') THEN RAISE EXCEPTION 'Enrollment not closed'; END IF;
  IF public.get_student_class_on_date(sid,today+1) IS NOT NULL THEN RAISE EXCEPTION 'Alumni still have future class'; END IF;
  IF NOT public.is_device_log_date_archived(today) THEN RAISE EXCEPTION 'Archive routing omitted graduation'; END IF;
  IF (public.get_student_attendance_fine_details(sid)->>'recordedAbsences')::integer<>0 THEN RAISE EXCEPTION 'Fines continued after graduation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.attendance_records WHERE student_id=sid AND session_id=future_session) THEN RAISE EXCEPTION 'Safety attendance record deleted'; END IF;
  UPDATE public.attendance_records SET status='present' WHERE student_id=sid AND session_id=future_session;
  IF EXISTS (SELECT 1 FROM public.attendance_records WHERE student_id=sid AND session_id=future_session AND status='present') THEN RAISE EXCEPTION 'Post-graduation attendance changed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.student_graduation_jobs WHERE id=job AND status='complete' AND completed=1 AND deleted_punches=1) THEN RAISE EXCEPTION 'Progress counters incorrect'; END IF;
  PERFORM public.sync_archived_attendance_as_service(today,jsonb_build_array(jsonb_build_object(
    'id',processed_id,'student_biometric_id',template.admission_number,'punched_at',today::timestamp AT TIME ZONE 'Asia/Dhaka')));
  IF NOT EXISTS (SELECT 1 FROM public.attendance_records WHERE student_id=sid AND session_id=today_session AND status='present') THEN
    RAISE EXCEPTION 'Archive replay lost attendance on the graduation day'; END IF;
  IF (SELECT count(*) FROM public.students)<>before_count THEN RAISE EXCEPTION 'Student identity deleted'; END IF;
  caught:=false;
  BEGIN UPDATE public.students SET is_active=true WHERE id=sid;
    EXCEPTION WHEN OTHERS THEN caught:=true; END;
  IF NOT caught THEN RAISE EXCEPTION 'Graduate reactivated through ordinary edit'; END IF;
  IF has_function_privilege('authenticated','public.finish_student_graduation(uuid,uuid,uuid,text)','EXECUTE')
    OR has_function_privilege('anon','public.graduation_student_snapshot(uuid)','EXECUTE') THEN RAISE EXCEPTION 'Private graduation functions exposed'; END IF;
END $$;
SELECT 'graduation safety, retention, concurrency, archive routing, progress and permissions passed' AS result;
