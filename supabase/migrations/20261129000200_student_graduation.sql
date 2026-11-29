BEGIN;

ALTER TABLE public.students ADD COLUMN graduated_on date;
ALTER TABLE public.student_enrollments DROP CONSTRAINT student_enrollments_status_check;
ALTER TABLE public.student_enrollments ADD CONSTRAINT student_enrollments_status_check
  CHECK (status IN ('active','promoted','transferred','withdrawn','graduated'));

CREATE TABLE public.student_graduation_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by uuid NOT NULL REFERENCES public.profiles(id),
  graduation_date date NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','paused','complete')),
  phase text NOT NULL DEFAULT 'Archive connection verified',
  total integer NOT NULL,
  completed integer NOT NULL DEFAULT 0,
  archived_punches integer NOT NULL DEFAULT 0,
  deleted_punches integer NOT NULL DEFAULT 0,
  error text,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.student_graduation_items (
  student_id uuid PRIMARY KEY REFERENCES public.students(id) ON DELETE RESTRICT,
  job_id uuid NOT NULL REFERENCES public.student_graduation_jobs(id),
  completed_at timestamptz,
  snapshot jsonb,
  checksum text,
  revision integer NOT NULL DEFAULT 0,
  manifest jsonb,
  archived_punches integer NOT NULL DEFAULT 0,
  deleted_punches integer NOT NULL DEFAULT 0
  ,archived_from date
  ,archived_through date
);
ALTER TABLE public.student_graduation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_graduation_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY graduation_jobs_admin_read ON public.student_graduation_jobs FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='admin' AND is_active));
GRANT SELECT ON public.student_graduation_jobs TO authenticated;
REVOKE INSERT,UPDATE,DELETE ON public.student_graduation_jobs FROM anon,authenticated;
GRANT ALL ON public.student_graduation_jobs, public.student_graduation_items TO service_role;
REVOKE ALL ON public.student_graduation_items FROM anon, authenticated;

-- Service-only snapshot: all student-owned rows, plus the context needed to read them.
-- No auth.users, credentials, other students' records, or unrelated profiles are copied.
CREATE FUNCTION public.graduation_student_snapshot(p_student_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result jsonb; rows jsonb; tbl record; student public.students;
BEGIN
  SELECT * INTO STRICT student FROM public.students WHERE id=p_student_id;
  result := jsonb_build_object('students',jsonb_build_array(to_jsonb(student)));
  FOR tbl IN SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name
    WHERE c.table_schema='public' AND c.column_name='student_id' AND t.table_type='BASE TABLE'
      AND c.table_name NOT IN ('student_graduation_items') ORDER BY c.table_name
  LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),''[]''::jsonb) FROM public.%I r WHERE student_id=$1',tbl.table_name)
      INTO rows USING p_student_id;
    result := result || jsonb_build_object(tbl.table_name,rows);
  END LOOP;
  SELECT coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id),'[]') INTO rows FROM public.device_logs l
    WHERE l.student_biometric_id IN (student.admission_number,student.biometric_id);
  result := result || jsonb_build_object('device_logs',rows);
  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id),'[]') INTO rows FROM public.attendance_sessions s
    WHERE EXISTS (SELECT 1 FROM public.attendance_records r WHERE r.session_id=s.id AND r.student_id=p_student_id);
  result := result || jsonb_build_object('attendance_sessions',rows);
  SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]') INTO rows FROM public.profiles p WHERE p.id=student.profile_id;
  result := result || jsonb_build_object('profiles',rows);
  FOR tbl IN SELECT unnest(ARRAY['classes','academic_years','subjects','subject_course_options',
    'result_exams','result_exam_types','result_exam_subjects','result_exam_schedules',
    'result_exam_schedule_classes','result_exam_groups','result_subject_paper_groups',
    'attendance_fine_settings','class_fine_settings']) AS table_name
  LOOP
    IF to_regclass('public.'||tbl.table_name) IS NOT NULL THEN
      EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),''[]''::jsonb) FROM public.%I r',tbl.table_name) INTO rows;
      result := result || jsonb_build_object(tbl.table_name,rows);
    END IF;
  END LOOP;
  RETURN result;
END $$;

CREATE FUNCTION public.start_student_graduation(p_ids uuid[],p_date date,p_actor uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE job uuid; amount integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=p_actor AND role='admin' AND is_active) THEN
    RAISE EXCEPTION 'Only a full administrator can graduate students';
  END IF;
  SELECT count(DISTINCT id) INTO amount FROM unnest(p_ids) id;
  IF amount=0 OR amount>1000 THEN RAISE EXCEPTION 'Select between 1 and 1000 students'; END IF;
  IF p_date IS NULL OR p_date>(now() AT TIME ZONE 'Asia/Dhaka')::date THEN RAISE EXCEPTION 'Choose a graduation date on or before today'; END IF;
  PERFORM 1 FROM public.students WHERE id=ANY(p_ids) ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.students WHERE id=ANY(p_ids))<>amount OR EXISTS (
    SELECT 1 FROM public.students s LEFT JOIN public.classes c ON c.id=s.class_id
    WHERE s.id=ANY(p_ids) AND (NOT s.is_active OR s.graduated_on IS NOT NULL OR coalesce(c.grade,'')<>'12'
      OR p_date<(s.created_at AT TIME ZONE 'Asia/Dhaka')::date)
  ) THEN RAISE EXCEPTION 'Graduation requires active Class 12 students and a date after their accounts were created'; END IF;
  IF EXISTS (SELECT 1 FROM public.student_enrollments WHERE student_id=ANY(p_ids) AND ended_on IS NULL AND started_on>p_date)
    THEN RAISE EXCEPTION 'Graduation date must not precede enrollment'; END IF;
  IF EXISTS (SELECT 1 FROM public.student_graduation_items WHERE student_id=ANY(p_ids))
    THEN RAISE EXCEPTION 'Some students already have a graduation job. Resume that job first'; END IF;
  -- Avoid archiving another student's punches when biometric identifiers overlap.
  IF EXISTS (SELECT 1 FROM public.students s JOIN public.students other ON other.id<>s.id
    AND (s.admission_number IN (other.admission_number,other.biometric_id)
      OR s.biometric_id IN (other.admission_number,other.biometric_id)) WHERE s.id=ANY(p_ids))
    THEN RAISE EXCEPTION 'Duplicate biometric identifiers must be corrected before graduation'; END IF;
  INSERT INTO public.student_graduation_jobs(requested_by,graduation_date,total) VALUES(p_actor,p_date,amount) RETURNING id INTO job;
  INSERT INTO public.student_graduation_items(student_id,job_id) SELECT DISTINCT id,job FROM unnest(p_ids) id;
  RETURN job;
END $$;

CREATE FUNCTION public.claim_student_graduation(p_job uuid,p_token uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  UPDATE public.student_graduation_jobs SET lease_token=p_token,lease_until=now()+interval '3 minutes',
    status='running',error=NULL,updated_at=now()
    WHERE id=p_job AND status<>'complete' AND (lease_until IS NULL OR lease_until<now());
  RETURN FOUND;
END $$;

CREATE FUNCTION public.prepare_student_graduation(p_job uuid,p_token uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE sid uuid; data jsonb; counts jsonb; version integer;
BEGIN
  PERFORM 1 FROM public.student_graduation_jobs WHERE id=p_job AND lease_token=p_token AND lease_until>now() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Graduation job lease expired'; END IF;
  SELECT student_id INTO sid FROM public.student_graduation_items WHERE job_id=p_job AND completed_at IS NULL ORDER BY student_id LIMIT 1;
  IF sid IS NULL THEN RETURN NULL; END IF;
  data:=public.graduation_student_snapshot(sid);
  SELECT jsonb_object_agg(key,jsonb_array_length(value)) INTO counts FROM jsonb_each(data);
  UPDATE public.student_graduation_items SET snapshot=data,checksum=md5(data::text),manifest=counts,revision=revision+1 WHERE student_id=sid RETURNING revision INTO version;
  UPDATE public.student_graduation_jobs SET phase='Copying and verifying student '||(data->'students'->0->>'admission_number'),updated_at=now() WHERE id=p_job;
  RETURN jsonb_build_object('student_id',sid,'snapshot',data,'checksum',md5(data::text),'revision',version);
END $$;

CREATE FUNCTION public.finish_student_graduation(p_job uuid,p_token uuid,p_student uuid,p_checksum text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE item public.student_graduation_items; job public.student_graduation_jobs; removed integer; punches integer;
BEGIN
  SELECT * INTO STRICT job FROM public.student_graduation_jobs WHERE id=p_job FOR UPDATE;
  IF job.lease_token IS DISTINCT FROM p_token OR job.lease_until<now() THEN RAISE EXCEPTION 'Graduation job lease expired'; END IF;
  SELECT * INTO STRICT item FROM public.student_graduation_items WHERE job_id=p_job AND student_id=p_student FOR UPDATE;
  IF item.completed_at IS NOT NULL THEN RETURN; END IF;
  PERFORM 1 FROM public.students WHERE id=p_student FOR UPDATE;
  IF item.snapshot IS NULL OR item.checksum IS DISTINCT FROM p_checksum
    OR md5(public.graduation_student_snapshot(p_student)::text)<>p_checksum
    THEN RAISE EXCEPTION 'Student data changed during copying. Resume to copy the updated records; nothing was removed'; END IF;
  -- Only processed, byte-for-byte verified punch rows through the graduation day leave hot storage.
  DELETE FROM public.device_logs l USING jsonb_populate_recordset(NULL::public.device_logs,item.snapshot->'device_logs') copy
    WHERE l.id=copy.id AND to_jsonb(l)=to_jsonb(copy) AND l.processed
      AND (l.punched_at AT TIME ZONE 'Asia/Dhaka')::date<=job.graduation_date;
  GET DIAGNOSTICS removed=ROW_COUNT;
  punches:=jsonb_array_length(item.snapshot->'device_logs');
  UPDATE public.student_enrollments SET ended_on=job.graduation_date,status='graduated'
    WHERE student_id=p_student AND ended_on IS NULL;
  UPDATE public.students SET is_active=false,graduated_on=job.graduation_date WHERE id=p_student;
  UPDATE public.student_graduation_items SET completed_at=now(),snapshot=NULL,
    archived_punches=punches,deleted_punches=removed,
    archived_from=(SELECT min((l.punched_at AT TIME ZONE 'Asia/Dhaka')::date) FROM jsonb_populate_recordset(NULL::public.device_logs,item.snapshot->'device_logs') l WHERE l.processed AND (l.punched_at AT TIME ZONE 'Asia/Dhaka')::date<=job.graduation_date),
    archived_through=(SELECT max((l.punched_at AT TIME ZONE 'Asia/Dhaka')::date) FROM jsonb_populate_recordset(NULL::public.device_logs,item.snapshot->'device_logs') l WHERE l.processed AND (l.punched_at AT TIME ZONE 'Asia/Dhaka')::date<=job.graduation_date)
    WHERE student_id=p_student;
  UPDATE public.student_graduation_jobs SET completed=completed+1,archived_punches=archived_punches+punches,
    deleted_punches=deleted_punches+removed,updated_at=now(),
    status=CASE WHEN completed+1=total THEN 'complete' ELSE 'running' END,
    phase=CASE WHEN completed+1=total THEN 'Graduation complete' ELSE 'Student archived and graduated' END WHERE id=p_job;
END $$;

-- Prevent edits/promotions from accidentally reactivating alumni or bypassing the verified workflow.
CREATE FUNCTION public.guard_student_graduation() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
  IF OLD.graduated_on IS NOT NULL AND (NEW.is_active OR NEW.class_id IS DISTINCT FROM OLD.class_id
    OR NEW.graduated_on IS DISTINCT FROM OLD.graduated_on OR NEW.admission_number<>OLD.admission_number
    OR NEW.biometric_id IS DISTINCT FROM OLD.biometric_id) THEN
    RAISE EXCEPTION 'Graduated students retain their final class and identifiers';
  END IF;
  IF NEW.graduated_on IS DISTINCT FROM OLD.graduated_on AND coalesce(auth.role(),'')<>'service_role' THEN
    RAISE EXCEPTION 'Use the verified graduation workflow';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_student_graduation BEFORE UPDATE ON public.students FOR EACH ROW EXECUTE FUNCTION public.guard_student_graduation();

-- A later attendance sync/manual entry must never create a new fine after graduation.
CREATE FUNCTION public.guard_graduated_attendance() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.students s JOIN public.attendance_sessions session ON session.id=NEW.session_id
    WHERE s.id=NEW.student_id AND s.graduated_on IS NOT NULL AND session.date>s.graduated_on) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_graduated_attendance BEFORE INSERT OR UPDATE ON public.attendance_records FOR EACH ROW EXECUTE FUNCTION public.guard_graduated_attendance();

CREATE OR REPLACE FUNCTION public.is_device_log_date_archived(p_date date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (SELECT 1 FROM public.device_log_archive_runs WHERE p_date<archive_before)
    OR EXISTS (SELECT 1 FROM public.student_graduation_items WHERE completed_at IS NOT NULL
      AND deleted_punches>0 AND p_date BETWEEN archived_from AND archived_through);
$$;

-- The historical class resolver's legacy current-class fallback must end at graduation too.
DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('public.get_student_class_on_date(uuid,date)'::regprocedure);
  definition:=replace(definition,'student.id = p_student_id AND student.class_id IS NOT NULL',
    'student.id = p_student_id AND student.class_id IS NOT NULL AND (student.graduated_on IS NULL OR p_date<=student.graduated_on)');
  definition:=replace(definition,'ORDER BY candidate.priority',
    'WHERE EXISTS (SELECT 1 FROM public.students s WHERE s.id=p_student_id AND (s.graduated_on IS NULL OR p_date<=s.graduated_on)) ORDER BY candidate.priority');
  EXECUTE definition;
  definition:=pg_get_functiondef('public.get_class_students_for_period(uuid,date,date)'::regprocedure);
  definition:=replace(definition,'WHERE enrollment.id IS NOT NULL',
    'WHERE (student.graduated_on IS NULL OR p_start_date<=student.graduated_on) AND (enrollment.id IS NOT NULL');
  definition:=replace(definition,'ORDER BY student.id',') ORDER BY student.id');
  EXECUTE definition;
  definition:=pg_get_functiondef('public.sync_daily_attendance(date)'::regprocedure);
  definition:=replace(definition,chr(13),'');
  definition:=replace(definition,'public.students AS student','(SELECT * FROM public.students WHERE graduated_on IS NULL) AS student');
  definition:=replace(definition,'AS student'||chr(10)||'    ON ',
    'AS student'||chr(10)||'    ON NOT EXISTS (SELECT 1 FROM public.students alumni WHERE alumni.id=student.id AND alumni.graduated_on IS NOT NULL) AND ');
  definition:=replace(definition,'WHERE record.session_id = session.id',
    'WHERE NOT EXISTS (SELECT 1 FROM public.students alumni WHERE alumni.id=record.student_id AND alumni.graduated_on IS NOT NULL) AND record.session_id = session.id');
  IF position('alumni.id=record.student_id' IN definition)=0 OR position('alumni.id=student.id' IN definition)=0 THEN
    RAISE EXCEPTION 'Attendance graduation safeguards did not match';
  END IF;
  EXECUTE definition;
END $$;

-- Cap the existing fine calculator without changing its permission checks or historical balances.
DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('public.get_student_attendance_fine_details(uuid,date,date)'::regprocedure);
  definition:=replace(definition,'  WITH attendance_days AS (',
    '  SELECT LEAST(p_end_date,graduated_on) INTO p_end_date FROM public.students WHERE id=p_student_id;
  WITH attendance_days AS (');
  IF position('LEAST(p_end_date,graduated_on)' IN definition)=0 THEN RAISE EXCEPTION 'Fine calculator graduation patch did not match'; END IF;
  EXECUTE definition;
END $$;

REVOKE ALL ON FUNCTION public.graduation_student_snapshot(uuid),public.start_student_graduation(uuid[],date,uuid),
  public.claim_student_graduation(uuid,uuid),public.prepare_student_graduation(uuid,uuid),
  public.finish_student_graduation(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.graduation_student_snapshot(uuid),public.start_student_graduation(uuid[],date,uuid),
  public.claim_student_graduation(uuid,uuid),public.prepare_student_graduation(uuid,uuid),
  public.finish_student_graduation(uuid,uuid,uuid,text) TO service_role;

COMMIT;
