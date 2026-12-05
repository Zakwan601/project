import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/contexts/AuthContext'
import { classRoutinesService, type SavedTeacherRoutine } from '@/services/classRoutines'
import { LoadingState, ErrorState } from '@/components/shared/PageHeader'
import { Button } from '@/components/ui/button'
import { routineDays, routineTime } from './RoutineTimetable'

export function TeacherWeeklyRoutine() {
  const { user, accessScope } = useAuth()
  const query = useQuery({
    queryKey: ['teacher-weekly-routine', user?.id, accessScope],
    queryFn: ({ signal }) => classRoutinesService.mySavedTeacherRoutine(signal),
    enabled: Boolean(user), staleTime: 30_000, refetchInterval: 60_000,
  })
  return <div className="min-w-0 space-y-3">
    <header><h1 className="text-lg font-bold sm:text-2xl">Your weekly routine</h1><p className="mt-1 text-xs text-muted-foreground sm:text-sm">Your assigned periods across all classes · Bangladesh time</p></header>
    {query.isError ? <div><ErrorState message="Could not load your routine." /><Button variant="ghost" onClick={() => void query.refetch()}>Retry</Button></div>
      : query.isPending ? <LoadingState message="Loading your routine..." />
      : !query.data.days.length ? <p className="py-6 text-sm text-muted-foreground">No routine periods are assigned to your account yet.</p>
      : <TeacherWeeklyTimetable routine={query.data} />}
  </div>
}

export function TeacherWeeklyTimetable({ routine }: { routine: SavedTeacherRoutine }) {
  return <section aria-label="Your combined weekly class routine" className="min-w-0">
    <div className="overflow-x-auto border">
      <table className="w-full border-collapse text-center text-[10px] sm:text-xs">
        <caption className="sr-only">Assigned classes and subjects by day and time</caption>
        <thead><tr><th scope="col" className="sticky left-0 z-10 min-w-16 border-r px-2 py-2 sm:min-w-24">Day</th>
          {routine.slots.map(slot => <th scope="col" key={`${slot.start_time}-${slot.end_time}`} className="min-w-28 border-r px-2 py-2 last:border-r-0 sm:min-w-40">{routineTime(slot.start_time)}–{routineTime(slot.end_time)}</th>)}
        </tr></thead>
        <tbody>{routine.days.map(day => <tr key={day.day_of_week} className="border-t">
          <th scope="row" className="sticky left-0 z-10 border-r bg-card px-2 py-2 font-semibold sm:py-3">{routineDays[day.day_of_week]}</th>
          {day.cells.map((periods, index) => <td key={index} className="border-r px-2 py-2 align-top last:border-r-0 sm:py-3">
            {periods.length ? <div className="space-y-2">{periods.map(period => <div key={period.id} className="space-y-1">
              <p className="font-semibold text-teal-700 dark:text-teal-300">{period.class_name}</p>
              <p className="font-medium">{period.subject_name}</p>
              {period.subject_name_bn && <p lang="bn" className="text-xs text-muted-foreground">{period.subject_name_bn}</p>}
              {period.room && <p className="text-[10px] text-muted-foreground">Room {period.room}</p>}
            </div>)}</div> : <span className="text-muted-foreground/50" aria-label="No assigned class">—</span>}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p className="mt-2 text-[10px] text-muted-foreground sm:hidden">Swipe sideways to see every period.</p>
  </section>
}
