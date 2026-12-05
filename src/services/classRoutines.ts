import { supabase } from '@/lib/supabase'

const db = supabase as any
export interface RoutineEntry {
  id: string; class_id: string; day_of_week: number; start_time: string; end_time: string
  subject_name: string; teacher_name: string; room: string
  subject_name_bn?: string; entry_kind?: 'lesson' | 'lab' | 'support' | 'activity'
  teacher_profile_id?: string | null
}
export interface RoutinePeriod { number: number; start_time: string; end_time: string; kind: 'lesson' | 'break' }
export interface RoutineClass { id: string; name: string; session: string | null; grade?: string; class_group?: string; has_routine?: boolean }
export interface RoutineSettings { class_id: string; title: string; periods: RoutinePeriod[]; effective_from: string | null; room: string; assembly_time?: string | null; download_path?: string | null }
export interface ClassRoutines {
  classes: RoutineClass[]
  entries: RoutineEntry[]
  settings?: RoutineSettings[]
}
export interface RoutineTeacherAccount { id: string; full_name: string; is_active: boolean }
export interface TeacherRoutinePeriod {
  id: string; class_id: string; class_name: string; academic_session: string | null
  subject_name: string; subject_name_bn: string; entry_kind: string; start_time: string; end_time: string; room: string
}
export interface ScheduledTeacherPeriod extends TeacherRoutinePeriod { class_date: string; starts_at: string; ends_at: string }
export interface TeacherRoutine { server_now: string; date: string; has_assignments: boolean; holiday: boolean; periods: TeacherRoutinePeriod[]; next?: ScheduledTeacherPeriod | null }
export interface SavedTeacherRoutinePeriod extends TeacherRoutinePeriod { day_of_week: number; effective_from: string | null }
export interface SavedTeacherRoutine {
  slots: { start_time: string; end_time: string }[]
  days: { day_of_week: number; cells: SavedTeacherRoutinePeriod[][] }[]
  updated_at: string | null
}
export const classRoutinesService = {
  downloadUrl(path: string) {
    return supabase.storage.from('class-routines').getPublicUrl(path, { download: true }).data.publicUrl
  },
  async get(classId: string, signal?: AbortSignal, includeTeacherAssignments = false): Promise<ClassRoutines> {
    const { data, error } = await db.rpc('get_public_class_routines', { p_class_id: classId || null }).abortSignal(signal)
    if (error) throw error
    if (includeTeacherAssignments && classId) {
      const { data: assignments, error: assignmentError } = await db.from('class_routine_entries').select('id,teacher_profile_id').eq('class_id', classId).abortSignal(signal)
      if (assignmentError) throw assignmentError
      const teachers = new Map((assignments as { id: string; teacher_profile_id: string | null }[]).map(row => [row.id, row.teacher_profile_id]))
      data.entries = data.entries.map((row: RoutineEntry) => ({ ...row, teacher_profile_id: teachers.get(row.id) ?? null }))
    }
    return data
  },
  async teacherAccounts(): Promise<RoutineTeacherAccount[]> {
    const { data, error } = await db.from('profiles').select('id,full_name,is_active').eq('role', 'sub_admin').eq('sub_admin_label', 'teacher').order('full_name')
    if (error) throw error
    return data
  },
  async myTeacherRoutine(signal?: AbortSignal): Promise<TeacherRoutine> {
    const { data, error } = await db.rpc('get_my_teacher_routine').abortSignal(signal)
    if (error) throw error
    return data
  },
  async mySavedTeacherRoutine(signal?: AbortSignal): Promise<SavedTeacherRoutine> {
    const { data, error } = await db.rpc('get_my_saved_teacher_routine').abortSignal(signal)
    if (error) throw error
    return data
  },
  async save(entry: Omit<RoutineEntry, 'id'>, id?: string) {
    const query = id ? db.from('class_routine_entries').update(entry).eq('id', id) : db.from('class_routine_entries').insert(entry)
    const { error } = await query.select('id').single()
    if (error) throw error
  },
  async remove(id: string) {
    const { error } = await db.from('class_routine_entries').delete().eq('id', id).select('id').single()
    if (error) throw error
  },
}
