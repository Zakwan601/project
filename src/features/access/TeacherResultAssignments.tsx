import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase'
import { useClasses } from '@/hooks/useClasses'
import type { ClassSubject, ResultSubjectPaperGroup } from '@/features/results/result-model'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const db = supabase as any
interface Assignment { class_id: string; subject_id: string }
const key = (row: Assignment) => `${row.class_id}:${row.subject_id}`

export function TeacherResultAssignments({ profileId, active, shared }: { profileId: string; active: boolean; shared: boolean }) {
  const qc = useQueryClient()
  const classes = useClasses()
  const [classId, setClassId] = useState('')
  const [draft, setDraft] = useState<Assignment[] | null>(null)
  const queries = useQuery({
    queryKey: ['teacher-result-subject-assignments', profileId], enabled: !shared,
    queryFn: async () => {
      const results = await Promise.all([
        db.from('teacher_result_subject_assignments').select('class_id,subject_id').eq('profile_id', profileId),
        db.from('teacher_class_assignments').select('class_id').eq('profile_id', profileId),
        db.from('subjects').select('id,name,code,class_group,is_active').eq('is_active', true).order('code'),
        db.from('result_subject_paper_groups').select('*').eq('is_active', true).order('name'),
      ])
      for (const result of results) if (result.error) throw result.error
      return { assignments: results[0].data as Assignment[], classIds: (results[1].data as { class_id: string }[]).map(row => row.class_id),
        subjects: results[2].data as ClassSubject[], groups: results[3].data as ResultSubjectPaperGroup[] }
    },
  })
  const saved = queries.data?.assignments ?? []
  const selected = draft ?? saved
  const changed = selected.length !== saved.length || selected.some(row => !saved.some(other => key(row) === key(other)))
  const assignedClasses = classes.data?.filter(item => queries.data?.classIds.includes(item.id)) ?? []
  const selectedClass = assignedClasses.find(item => item.id === classId) ?? assignedClasses[0]
  const groups = queries.data?.groups.filter(item => item.class_group === selectedClass?.class_group) ?? []
  const groupedIds = new Set(groups.flatMap(item => [item.first_paper_subject_id, item.second_paper_subject_id]))
  const options = [
    ...groups.map(item => ({ id: item.id, name: item.name, code: item.code, ids: [item.first_paper_subject_id, item.second_paper_subject_id] })),
    ...(queries.data?.subjects.filter(item => item.class_group === selectedClass?.class_group && !groupedIds.has(item.id)) ?? [])
      .map(item => ({ id: item.id, name: item.name, code: item.code, ids: [item.id] })),
  ].sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await db.rpc('set_teacher_result_subjects', { p_profile_id: profileId, p_assignments: selected })
      if (error) throw error
    },
    onSuccess: async () => {
      await Promise.all(['teacher-result-subject-assignments', 'sub-admin-permissions', 'result-mark-access'].map(queryKey => qc.invalidateQueries({ queryKey: [queryKey] })))
      setDraft(null); toast.success('Result subjects saved')
    },
    onError: (error: Error) => toast.error(error.message),
  })
  const toggle = (ids: string[], checked: boolean) => {
    if (!selectedClass) return
    const remaining = selected.filter(row => row.class_id !== selectedClass.id || !ids.includes(row.subject_id))
    setDraft(checked ? [...remaining, ...ids.map(subject_id => ({ class_id: selectedClass.id, subject_id }))] : remaining)
  }
  return <section className="mt-5 border-t pt-4" aria-label="Subject marks editing assignments">
    <h4 className="text-sm font-semibold">Result subjects</h4>
    <p className="mt-1 text-xs text-muted-foreground">Individual accounts can enter marks only for selected subjects in draft exams. Paired subjects include both papers. Exam settings and publishing remain restricted.</p>
    {shared ? <p className="mt-3 text-xs text-muted-foreground">This is a shared account, so results remain read-only. Use an individual teacher account with “Open account” switched off to assign subjects.</p>
      : queries.isError || classes.isError ? <div className="mt-3"><p role="alert" className="text-xs text-destructive">Could not load result subject assignments.</p><Button size="sm" variant="outline" onClick={() => { void queries.refetch(); void classes.refetch() }}>Retry</Button></div>
      : queries.isPending || classes.isPending ? <p className="mt-3 text-xs text-muted-foreground">Loading assignments…</p>
      : !assignedClasses.length ? <p className="mt-3 text-xs text-muted-foreground">Save the teacher’s assigned classes above, then choose their result subjects.</p>
      : <>
        <Select value={selectedClass?.id} onValueChange={setClassId}><SelectTrigger className="mt-3 w-full" aria-label="Class for result subject assignments"><SelectValue /></SelectTrigger>
          <SelectContent>{assignedClasses.map(item => <SelectItem key={item.id} value={item.id}>{item.name} · {item.academic_years?.name}</SelectItem>)}</SelectContent></Select>
        <div className="mt-2 grid max-h-52 gap-x-4 overflow-y-auto sm:grid-cols-2">{options.map(option => {
          const count = option.ids.filter(id => selected.some(row => row.class_id === selectedClass?.id && row.subject_id === id)).length
          return <label key={option.id} className="flex items-center gap-2 border-b py-2 text-sm"><Checkbox
            checked={count === option.ids.length ? true : count > 0 ? 'indeterminate' : false}
            disabled={!active || save.isPending} onCheckedChange={value => toggle(option.ids, value === true)} />
            <span>{option.name}<span className="ml-1 text-xs text-muted-foreground">{option.code}</span></span></label>
        })}</div>
        <p className="mt-2 text-xs text-muted-foreground">{new Set(selected.map(row => row.class_id)).size} classes with editing assignments. Saving enables Results read access automatically.</p>
        <div className="mt-3 flex justify-end gap-2"><Button size="sm" variant="ghost" disabled={!changed || save.isPending} onClick={() => setDraft(null)}>Discard</Button>
          <Button size="sm" variant="outline" disabled={!changed || !active || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save result subjects'}</Button></div>
      </>}
  </section>
}
