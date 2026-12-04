import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase'

export interface WritableResultSubject { exam_id: string; exam_subject_id: string; class_id: string }

export function useResultMarkAccess() {
  const { user, profile, accessScope, can } = useAuth()
  const fullWrite = can('results', 'write')
  const subjectAccount = Boolean(user && profile?.sub_admin_label === 'teacher' && profile.is_active !== false && !profile.is_open_account && can('results', 'read'))
  const query = useQuery<WritableResultSubject[]>({
    queryKey: ['result-mark-access', user?.id, accessScope],
    enabled: subjectAccount,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc('get_writable_result_subjects')
      if (error) throw error
      return data
    },
    staleTime: 0,
    refetchInterval: 30_000,
  })
  const assignments = !subjectAccount || query.isError ? [] : query.data ?? []
  return {
    canEnterMarks: fullWrite || assignments.length > 0,
    canEditSubject: (subjectId: string) => fullWrite || assignments.some(row => row.exam_subject_id === subjectId),
    canEditExam: (examId: string) => fullWrite || assignments.some(row => row.exam_id === examId),
    error: query.error,
  }
}
