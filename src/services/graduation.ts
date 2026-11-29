import { supabase } from '@/lib/supabase'

export interface GraduationJob {
  id: string
  graduation_date: string
  status: 'running' | 'paused' | 'complete'
  phase: string
  total: number
  completed: number
  archived_punches: number
  deleted_punches: number
  error: string | null
  created_at: string
}

export async function graduationRequest(body: Record<string, unknown>) {
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  if (!data.session) throw new Error('Please sign in again')
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/graduate-students`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}`, apikey: import.meta.env.VITE_SUPABASE_ANON_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  })
  const result = await response.json()
  if (!response.ok || result.error) throw new Error(result.error || 'Graduation could not continue. Resume to try again.')
  return result as { job: GraduationJob; ready?: boolean; busy?: boolean }
}

export async function pendingGraduations() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).from('student_graduation_jobs').select('*')
    .neq('status', 'complete').order('created_at', { ascending: false })
  if (error) throw error
  return data as GraduationJob[]
}
