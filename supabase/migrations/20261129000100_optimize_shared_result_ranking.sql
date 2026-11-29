BEGIN;
CREATE OR REPLACE FUNCTION public.result_exam_rankings(p_exam_id uuid)
RETURNS TABLE(student_id uuid, "position" bigint, total_students bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public SET jit=off
AS $rank$
 WITH exam_info AS (
   SELECT ex.count_fourth_subject,t.marks_mode FROM public.result_exams ex
   JOIN public.result_exam_types t ON t.id=ex.exam_type_id
   WHERE ex.id=p_exam_id AND public.teacher_can_access_exam(ex.id)
 ), candidates AS MATERIALIZED (
   SELECT DISTINCT m.student_id FROM public.result_marks m
   JOIN public.result_exam_subjects es ON es.id=m.exam_subject_id
   WHERE es.exam_id=p_exam_id AND public.student_takes_exam_subject(m.student_id,es.id)
 ), subject_roles AS MATERIALIZED (
   SELECT c.student_id,es.id,public.student_exam_subject_role(c.student_id,es.id) AS subject_role
   FROM candidates c CROSS JOIN public.result_exam_subjects es CROSS JOIN exam_info
   WHERE es.exam_id=p_exam_id
 ), scored AS MATERIALIZED (
   SELECT r.student_id,r.subject_role,public.result_exam_subject_course_key(es.id) AS course_key,
     es.creative_max,es.written_max,es.practical_max,es.pass_mark,
     es.creative_pass_mark,es.written_pass_mark,es.practical_pass_mark,
     m.creative_marks,m.written_marks,m.practical_marks,COALESCE(m.is_absent,false) AS is_absent,
     COALESCE(m.creative_marks,0)+COALESCE(m.written_marks,0)+COALESCE(m.practical_marks,0) AS obtained,
     es.creative_max+es.written_max+es.practical_max AS total_max,
     m.id IS NOT NULL AND (COALESCE(m.is_absent,false) OR (
       (es.creative_max<=0 OR m.creative_marks IS NOT NULL) AND
       (es.written_max<=0 OR m.written_marks IS NOT NULL) AND
       (es.practical_max<=0 OR m.practical_marks IS NOT NULL))) AS complete
   FROM subject_roles r JOIN public.result_exam_subjects es ON es.id=r.id
   LEFT JOIN public.result_marks m ON m.exam_subject_id=es.id AND m.student_id=r.student_id
   WHERE r.subject_role IS NOT NULL
 ), student_totals AS (
   SELECT s.student_id,sum(s.obtained) AS obtained,bool_and(s.complete) AS complete
   FROM scored s GROUP BY s.student_id
 ), course_scores AS (
   SELECT s.student_id,s.course_key,s.subject_role,sum(s.obtained) AS obtained,sum(s.total_max) AS total_max,
     sum(s.pass_mark) AS pass_mark,sum(COALESCE(s.creative_marks,0)) AS creative_marks,
     sum(COALESCE(s.written_marks,0)) AS written_marks,sum(COALESCE(s.practical_marks,0)) AS practical_marks,
     sum(s.creative_pass_mark) AS creative_pass_mark,sum(s.written_pass_mark) AS written_pass_mark,
     sum(s.practical_pass_mark) AS practical_pass_mark,bool_or(s.is_absent) AS is_absent
   FROM scored s GROUP BY s.student_id,s.course_key,s.subject_role
  ), course_graded AS (
    SELECT course_scores.*,
      (NOT is_absent AND obtained >= pass_mark AND public.result_sections_passed(creative_marks, written_marks, practical_marks,
        creative_pass_mark, written_pass_mark, practical_pass_mark)) AS passed,
      CASE WHEN is_absent OR obtained < pass_mark OR NOT public.result_sections_passed(creative_marks, written_marks, practical_marks,
        creative_pass_mark, written_pass_mark, practical_pass_mark) THEN 0
           WHEN obtained * 100 / NULLIF(total_max, 0) >= 80 THEN 5
           WHEN obtained * 100 / NULLIF(total_max, 0) >= 70 THEN 4
           WHEN obtained * 100 / NULLIF(total_max, 0) >= 60 THEN 3.5
           WHEN obtained * 100 / NULLIF(total_max, 0) >= 50 THEN 3
           WHEN obtained * 100 / NULLIF(total_max, 0) >= 40 THEN 2
           WHEN obtained * 100 / NULLIF(total_max, 0) >= 33 THEN 1 ELSE 0 END::numeric AS grade_point
    FROM course_scores

 ), summary_base AS (
   SELECT cg.student_id,count(*) FILTER(WHERE cg.subject_role='main' AND NOT cg.passed) AS failed_subjects,
     COALESCE(sum(cg.grade_point) FILTER(WHERE cg.subject_role='main'),0) AS main_grade_points,
     COALESCE(max(cg.grade_point) FILTER(WHERE cg.subject_role='fourth'),0) AS fourth_grade_point
   FROM course_graded cg GROUP BY cg.student_id
 ), scores AS (
   SELECT sb.student_id,st.obtained,st.complete,sb.failed_subjects,ex.marks_mode,
     CASE WHEN sb.failed_subjects>0 THEN 0::numeric ELSE least(5::numeric,round((sb.main_grade_points+
       CASE WHEN ex.count_fourth_subject THEN greatest(sb.fourth_grade_point-2,0) ELSE 0 END)/6,2)) END AS gpa
   FROM summary_base sb JOIN student_totals st ON st.student_id=sb.student_id CROSS JOIN exam_info ex
 ), eligible AS (
   SELECT s.student_id,rank() OVER(ORDER BY CASE WHEN s.marks_mode='total_only' THEN s.obtained ELSE s.gpa END DESC) AS position
   FROM scores s WHERE s.complete AND (s.marks_mode='total_only' OR (s.failed_subjects=0 AND s.gpa>=1))
 )
 SELECT s.student_id,e.position,count(*) OVER() AS total_students
 FROM scores s LEFT JOIN eligible e ON e.student_id=s.student_id;
$rank$;
REVOKE ALL ON FUNCTION public.result_exam_rankings(uuid) FROM PUBLIC,anon,authenticated;

DO $patch$
DECLARE definition text; old_ranking text:=replace($old$ranking_scores AS (
    SELECT totals.*, score.gpa, score.failed_subjects, score.complete
    FROM all_totals AS totals
    CROSS JOIN LATERAL public.result_student_rank_score(p_exam_id, totals.student_id) AS score
  ), eligible_positions AS (
    SELECT student_id, rank() OVER (ORDER BY
      CASE WHEN (SELECT marks_mode FROM exam_info) = 'total_only' THEN obtained ELSE gpa END DESC
    ) AS position
    FROM ranking_scores
    WHERE complete AND ((SELECT marks_mode FROM exam_info) = 'total_only' OR (failed_subjects = 0 AND gpa >= 1))
  ), ranking AS (
    SELECT totals.student_id, eligible.position, count(*) OVER () AS total_students
    FROM all_totals AS totals
    LEFT JOIN eligible_positions AS eligible USING (student_id)
  )$old$,chr(13),'');
BEGIN
 SELECT replace(pg_get_functiondef('public.build_student_result(uuid,uuid)'::regprocedure),chr(13),'') INTO definition;
 IF strpos(definition,old_ranking)=0 THEN RAISE EXCEPTION 'Expected report ranking block not found'; END IF;
 EXECUTE replace(definition,old_ranking,'ranking AS (SELECT * FROM public.result_exam_rankings(p_exam_id))');
END;
$patch$;
COMMIT;
