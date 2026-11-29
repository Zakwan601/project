import { useEffect, useRef, useState } from 'react'
import { format } from 'date-fns'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DatePickerInput } from '@/components/shared/DatePickerInput'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { graduationRequest, pendingGraduations, type GraduationJob } from '@/services/graduation'
import { supabase } from '@/lib/supabase'
import { STUDENTS_KEY } from '@/hooks/useStudents'
import { ADMIN_DASHBOARD_KEY } from '@/hooks/useDashboard'

export function PendingGraduations({ onResume }: { onResume: (job: GraduationJob) => void }) {
  const { data = [], error } = useQuery({ queryKey: ['graduation-jobs'], queryFn: pendingGraduations })
  if (error) return <p role="alert" className="mb-3 text-sm text-destructive">Could not load graduation progress. Refresh before starting another graduation.</p>
  return <>{data.map(job => <div key={job.id} className="mb-3 flex items-center justify-between gap-2 bg-muted px-3 py-2 text-sm">
    <span>Graduation · {job.completed}/{job.total} students · {job.graduation_date}</span>
    <Button size="sm" variant="outline" onClick={() => onResume(job)}>Resume</Button>
  </div>)}</>
}

export function GraduationDialog({ open, onOpenChange, studentIds, eligible, initialJob, onComplete }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  studentIds: string[]
  eligible: boolean
  initialJob: GraduationJob | null
  onComplete: () => void
}) {
  const queryClient = useQueryClient()
  const [date, setDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [job, setJob] = useState<GraduationJob | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [phase, setPhase] = useState('')
  const stop = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; stop.current = true } }, [])
  useEffect(() => { if (open) { setJob(initialJob); setError(''); setPhase('') } }, [open, initialJob])
  // Show the server's current student while each bounded batch is running.
  useEffect(() => {
    if (!busy || !job) return
    const timer = window.setInterval(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any).from('student_graduation_jobs').select('*').eq('id', job.id).single()
      if (data && mounted.current) { setJob(data); setPhase('') }
    }, 2000)
    return () => window.clearInterval(timer)
  }, [busy, job?.id])
  const invalidate = async () => {
    await Promise.all([STUDENTS_KEY, ADMIN_DASHBOARD_KEY, 'classes', 'student-enrollment-history', 'graduation-jobs'].map(key => queryClient.invalidateQueries({ queryKey: [key] })))
  }
  const run = async () => {
    if (busy) return
    setBusy(true); setError(''); stop.current = false
    let current = job
    try {
      setPhase('Checking archive connection and verifying storage…')
      if (!current) {
        current = (await graduationRequest({ action: 'start', studentIds, graduationDate: date })).job
        if (mounted.current) setJob(current)
        await queryClient.invalidateQueries({ queryKey: ['graduation-jobs'] })
      }
      while (!stop.current && current.status !== 'complete') {
        setPhase('Copying records, verifying the archive and graduating the next student…')
        const result = await graduationRequest({ action: 'step', jobId: current.id })
        current = result.job
        if (mounted.current) setJob(current)
        if (result.busy) { setPhase('This job is already processing. Resume shortly to check progress.'); break }
      }
      if (current.status === 'complete') { setPhase('Graduation complete. Safety records remain available.'); onComplete() }
      else if (stop.current) setPhase('Paused after the current student. You can safely resume later.')
    } catch (failure) {
      if (mounted.current) { setError(failure instanceof Error ? failure.message : 'Could not continue'); setPhase('Paused safely. Completed students are saved; remaining students can be resumed.') }
    } finally {
      await invalidate()
      if (mounted.current) setBusy(false)
    }
  }
  const finished = job?.status === 'complete'
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}>
    <DialogContent className="sm:max-w-lg" showCloseButton={!busy} onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }}>
      <DialogHeader>
        <DialogTitle>{job ? 'Graduation progress' : 'Graduate Class 12 students'}</DialogTitle>
        <DialogDescription>Archive student records and close their active enrollment. Results, attendance, dues, receipts and account identities remain in the main database for safety.</DialogDescription>
      </DialogHeader>
      {!job && <>
        <p className="text-sm">{studentIds.length} students selected. Only active Class 12 students can graduate.</p>
        {!eligible && <p role="alert" className="text-sm text-destructive">Select only active Class 12 students to continue.</p>}
        <div className="space-y-2"><Label htmlFor="graduation-date">Graduation date</Label><DatePickerInput id="graduation-date" value={date} onChange={setDate} max={format(new Date(), 'yyyy-MM-dd')} disabled={busy} /></div>
        <p className="text-xs text-muted-foreground">The archive must pass a write/read check first. Only verified, processed punches through this date are removed from the main database. Unprocessed punches remain for safety.</p>
      </>}
      {(busy || job) && <div className="space-y-2" role="status" aria-live="polite">
        <div className="flex justify-between text-sm"><span>{job ? `${job.completed} of ${job.total} students` : 'Checking archive…'}</span><span>{job ? Math.floor(job.completed / job.total * 100) : 0}%</span></div>
        <Progress value={job ? job.completed / job.total * 100 : 0} />
        <p className="text-sm">{phase || job?.phase}</p>
        {job && <p className="text-xs text-muted-foreground">{job.archived_punches.toLocaleString()} punches copied · {job.deleted_punches.toLocaleString()} verified punches removed from main storage</p>}
      </div>}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <DialogFooter>
        {busy ? <Button variant="outline" onClick={() => { stop.current = true; setPhase('Pausing after the current student…') }}>Pause after this student</Button>
          : <><Button variant="outline" onClick={() => onOpenChange(false)}>{finished ? 'Done' : 'Close'}</Button>
            {!finished && <Button onClick={() => void run()} disabled={!job && (!eligible || !studentIds.length || !date)}>{job ? 'Resume graduation' : 'Archive and graduate'}</Button>}</>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
