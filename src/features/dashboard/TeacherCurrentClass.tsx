import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { classRoutinesService } from '@/services/classRoutines'
import { teacherRoutineState } from '@/lib/teacherRoutine'
import { formatDisplayDate, formatTimeWithPeriod } from '@/lib/dateTime'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'

const periodTime = (time: string) => formatTimeWithPeriod(time.slice(0, 5))

export function TeacherCurrentClass() {
  const { user, accessScope } = useAuth()
  const [now, setNow] = useState(Date.now)
  const query = useQuery({
    queryKey: ['teacher-current-routine', user?.id, accessScope],
    queryFn: ({ signal }) => classRoutinesService.myTeacherRoutine(signal),
    enabled: Boolean(user), staleTime: 0, refetchInterval: 15_000, refetchIntervalInBackground: false,
  })
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    const refresh = () => setNow(Date.now())
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [])
  const routine = query.data
  // Anchor the live clock to the server response rather than the device's timezone or clock setting.
  const instant = routine ? new Date(Date.parse(routine.server_now) + Math.max(0, now - query.dataUpdatedAt)) : null
  const state = routine && instant ? teacherRoutineState(routine, instant) : null
  const upcoming = state?.status === 'upcoming' && !query.isError
  const displayedPeriods = upcoming && state.next ? [state.next] : state?.current ?? []
  return <Card className={`gap-0 rounded-none py-0 shadow-none ${state?.status === 'ongoing' && !query.isError ? 'border-emerald-500/40 bg-emerald-500/5' : ''}`}>
    <CardContent className="space-y-3 p-3 sm:p-4">
      <div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-semibold">{upcoming ? 'Your upcoming class' : 'Your current class'}</h3><Link to="/routine" className="text-xs text-muted-foreground underline underline-offset-2">View routine</Link></div>
      {query.isError ? <div><p role="alert" className="text-sm text-destructive">Could not check your current class.</p><Button size="sm" variant="ghost" onClick={() => void query.refetch()}>Retry</Button></div>
        : !state || !routine || state.status === 'refreshing' ? <p role="status" className="text-sm text-muted-foreground">Checking your routine…</p>
        : <>
          {state.status === 'ongoing' && <p role="status" aria-live="polite" className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">● Ongoing now</p>}
          {displayedPeriods.map(period => <div key={period.id} className="space-y-1"><p className="font-semibold">{period.class_name}</p><p className="text-sm">{period.subject_name}{period.subject_name_bn && <span lang="bn" className="ml-1 text-muted-foreground">· {period.subject_name_bn}</span>}</p><p className="text-xs text-muted-foreground">{upcoming && state.next ? `${formatDisplayDate(state.next.class_date)} · ` : ''}{periodTime(period.start_time)}–{periodTime(period.end_time)}{period.room ? ` · Room ${period.room}` : ''}</p></div>)}
          {upcoming && <div className="flex items-baseline gap-2"><span className="text-xs text-muted-foreground">Starts in</span><span role="timer" aria-label="Time until your next class" className="font-mono text-xl font-semibold tabular-nums">{state.countdown}</span></div>}
          {!upcoming && state.next && <p className="text-xs text-muted-foreground">Next: <span className="font-medium text-foreground">{state.next.class_name} · {state.next.subject_name}</span> · {formatDisplayDate(state.next.class_date)} · {periodTime(state.next.start_time)}</p>}
          {state.status === 'unassigned' && <p className="text-sm text-muted-foreground">No routine periods are linked to your account yet.</p>}
          {state.status === 'empty' && <p className="text-sm text-muted-foreground">{routine.holiday ? 'No scheduled classes today due to a holiday.' : 'No classes scheduled for you today.'}</p>}
          {state.status === 'finished' && <p className="text-sm text-muted-foreground">Your scheduled classes have finished for today.</p>}
        </>}
    </CardContent>
  </Card>
}
