import { splitBangladeshDateTime } from '@/lib/dateTime'
import type { ScheduledTeacherPeriod, TeacherRoutine } from '@/services/classRoutines'

export function teacherRoutineState(routine: TeacherRoutine, instant: Date) {
  const clock = splitBangladeshDateTime(instant)
  const periods = [...routine.periods].sort((a, b) => a.start_time.localeCompare(b.start_time))
  const time = (value: string) => value.length === 5 ? `${value}:00` : value
  const current = clock.date === routine.date ? periods.filter(period => time(period.start_time) <= clock.time24 && clock.time24 < time(period.end_time)) : []
  const laterToday = clock.date === routine.date ? periods.find(period => time(period.start_time) > clock.time24) : undefined
  const candidates: ScheduledTeacherPeriod[] = laterToday ? [{ ...laterToday, class_date: routine.date,
    starts_at: `${routine.date}T${time(laterToday.start_time)}+06:00`, ends_at: `${routine.date}T${time(laterToday.end_time)}+06:00` }] : []
  if (routine.next) {
    const start = Date.parse(routine.next.starts_at), end = Date.parse(routine.next.ends_at)
    if (start > instant.getTime()) candidates.push(routine.next)
    else if (start <= instant.getTime() && instant.getTime() < end && !current.some(period => period.id === routine.next!.id)) current.push(routine.next)
  }
  const next = candidates.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))[0]
  const status = current.length ? 'ongoing' : next ? 'upcoming' : clock.date !== routine.date ? 'refreshing'
    : !routine.has_assignments ? 'unassigned' : periods.length ? 'finished' : 'empty'
  return { status, current, next, clock, countdown: next ? routineCountdown(Date.parse(next.starts_at) - instant.getTime()) : '' }
}

export function routineCountdown(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  const days = Math.floor(seconds / 86400)
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  return `${days ? `${days}d ` : ''}${clock}`
}
