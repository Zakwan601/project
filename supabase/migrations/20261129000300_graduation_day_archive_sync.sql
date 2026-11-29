BEGIN;
-- Alumni are inactive, but their final day still belongs to their historical enrollment.
-- Include them when replaying archived punches even if graduation happened today.
DO $$ DECLARE definition text; BEGIN
  definition:=pg_get_functiondef('public.sync_archived_attendance_as_service(date,jsonb)'::regprocedure);
  definition:=replace(definition,'(student.is_active = true OR p_date < current_date)',
    '(student.is_active = true OR p_date < current_date OR EXISTS (SELECT 1 FROM public.students alumni WHERE alumni.id=student.id AND alumni.graduated_on>=p_date))');
  IF position('alumni.graduated_on>=p_date' IN definition)=0 THEN RAISE EXCEPTION 'Archive graduation-day safeguard did not match'; END IF;
  EXECUTE definition;
END $$;
COMMIT;
