import type { StudentResultPayload } from '@/types/database'

// Guardian links authorize one result by token. Never attach a saved login session.
export async function getSharedStudentResult(token: string, signal?: AbortSignal): Promise<StudentResultPayload> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
    throw new Error('This result link is invalid. Please ask the college for a new link.')
  }
  const controller = new AbortController()
  let timedOut = false
  const abort = () => controller.abort()
  const timeout = setTimeout(() => { timedOut = true; controller.abort() }, 20_000)
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) controller.abort()
  try {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/get_shared_student_result`, {
      method: 'POST',
      headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_token: token }),
      signal: controller.signal,
    })
    const payload = await response.json()
    if (!response.ok) {
      if (payload?.code === '57014') throw new Error('The result took too long to load. Please try again.')
      throw new Error(payload?.message || 'Unable to load this result. Please try again.')
    }
    if (!payload?.exam || !payload?.student || !payload?.summary || !Array.isArray(payload.subjects)) {
      throw new Error('This result is unavailable. Please contact the college.')
    }
    return payload as StudentResultPayload
  } catch (error) {
    if (timedOut) throw new Error('Loading timed out. Check your connection and try again.')
    if (error instanceof TypeError) throw new Error('Unable to connect. Check your connection and try again.')
    throw error
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}
