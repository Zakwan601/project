import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { webcrypto } from 'node:crypto'
import ts from 'typescript'

const source = readFileSync(new URL('../supabase/functions/graduate-students/index.ts', import.meta.url), 'utf8')
const file = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
const code = ts.transpileModule(file.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getText(file)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText
const jobId = '10000000-0000-4000-8000-000000000001'
const studentId = '20000000-0000-4000-8000-000000000001'

async function scenario(options = {}, body = { action: 'step', jobId }) {
  const events = []
  let handler, probe
  const job = { id: jobId, graduation_date: '2026-11-29', total: 1, completed: 0, status: options.complete ? 'complete' : 'running' }
  const db = {
    from(table) {
      const query = {
        select() { return this }, eq() { return this }, update(values) { events.push(['update', table, values]); return this },
        async single() { return { data: table === 'profiles' ? { role: options.role ?? 'admin', is_active: true } : job, error: null } },
        async limit() { return { data: [], error: options.rotatedService ? null : { message: 'Permission denied' } } },
        then(resolve) { return Promise.resolve({ data: null, error: null }).then(resolve) },
      }
      return query
    },
    async rpc(name) {
      events.push(['rpc', name])
      if (name === 'start_student_graduation') return { data: jobId, error: null }
      if (name === 'claim_student_graduation') return { data: !options.busy, error: null }
      if (name === 'prepare_student_graduation') return { data: { student_id: studentId, checksum: 'checksum', revision: 1,
        snapshot: { students: [{ class_id: jobId }], attendance_records: [], attendance_sessions: [], student_enrollments: [],
          device_logs: [{ id: jobId, punched_at: '2026-11-28T03:00:00Z', processed: true }] } }, error: null }
      if (name === 'finish_student_graduation') {
        if (options.changed) return { data: null, error: { message: 'Student data changed; nothing was removed' } }
        job.completed = 1; job.status = 'complete'
        return { data: null, error: null }
      }
      throw new Error(`Unexpected RPC ${name}`)
    },
    auth: { async getUser() { return { data: { user: { id: studentId } }, error: options.invalid ? new Error('Invalid') : null } } },
  }
  const archive = {
    async unsafe(sql, args = []) {
      events.push(['archive', sql])
      if (options.offline) throw new Error('Archive unavailable')
      if (sql.includes("'probe','{}'")) probe = args[0]
      if (sql.startsWith('SELECT source_checksum')) { assert.ok(probe); return [{ source_checksum: 'probe' }] }
      if (sql.includes('has_table_privilege')) return [{ ready: !options.readOnly }]
      if (sql.includes('RETURNING student_id')) return options.stale ? [] : [{ student_id: studentId }]
      if (sql.includes('INSERT INTO public.device_logs_archive') && options.copyFails) throw new Error('Punch copy failed')
      if (sql.startsWith('SELECT payload=')) {
        if (options.disconnectAfterCopy) throw new Error('ECONNREFUSED')
        return [{ verified: !options.unverified }]
      }
      if (sql.startsWith('SELECT count(*)')) return [{ count: options.missingPunch ? 0 : 1 }]
      return []
    },
    async begin(fn) { events.push(['transaction']); return fn(this) },
    async end() { events.push(['closed']) },
  }
  const context = vm.createContext({
    crypto: webcrypto, Request, Response, console,
    createClient: () => db,
    postgres: () => { events.push(['archive-open']); return archive },
    Deno: { env: { get: key => key === 'SUPABASE_SERVICE_ROLE_KEY' ? 'service-key' : 'test-value' }, serve: fn => { handler = fn } },
  })
  vm.runInContext(code, context)
  const response = await handler(new Request('https://test/graduate-students', {
    method: 'POST', headers: { Authorization: `Bearer ${options.service ? 'service-key' : options.rotatedService ? 'rotated-service-key' : 'admin-token'}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
  return { status: response.status, data: await response.json(), events }
}

const called = (result, name) => result.events.some(event => event[0] === 'rpc' && event[1] === name)
const start = { action: 'start', studentIds: [studentId], graduationDate: '2026-11-29' }
for (const options of [{ offline: true }, { readOnly: true }]) {
  const result = await scenario(options, start)
  assert.equal(result.status, 400)
  assert.equal(called(result, 'start_student_graduation'), false, 'Unhealthy archives must prevent even creating a job')
  const resumed = await scenario(options)
  assert.equal(resumed.status, 400)
  assert.equal(called(resumed, 'claim_student_graduation'), false, 'Every resumed student batch must pass a fresh archive health check')
  assert.equal(called(resumed, 'prepare_student_graduation'), false, 'An unhealthy archive must prevent preparing source data')
  assert.equal(called(resumed, 'finish_student_graduation'), false, 'An unhealthy archive must never finalize a student')
}
const started = await scenario({}, start)
assert.equal(started.status, 200)
assert.ok(started.events.findIndex(e => e[0] === 'archive' && e[1].startsWith('SELECT source_checksum')) < started.events.findIndex(e => e[0] === 'rpc'), 'Write/read health check precedes source changes')
for (const options of [{ unverified: true }, { copyFails: true }, { missingPunch: true }, { stale: true }, { disconnectAfterCopy: true }]) {
  const result = await scenario(options)
  assert.equal(result.status, 400)
  assert.equal(called(result, 'finish_student_graduation'), false, 'Unverified copies must never finalize graduation or delete source punches')
  assert.ok(result.events.some(e => e[0] === 'update' && e[2].status === 'paused'), 'Failure is resumable')
}
const changed = await scenario({ changed: true })
assert.equal(changed.status, 400)
assert.match(changed.data.error, /nothing was removed/)
const successful = await scenario()
assert.equal(successful.data.job.status, 'complete')
assert.equal(called(successful, 'finish_student_graduation'), true)
assert.ok(successful.events.findIndex(e => e[0] === 'archive' && e[1].startsWith('SELECT source_checksum')) < successful.events.findIndex(e => e[0] === 'rpc' && e[1] === 'claim_student_graduation'), 'Each student batch checks archive write/read access before changing source job state')
assert.ok(successful.events.findIndex(e => e[0] === 'archive' && e[1].startsWith('SELECT count(*)')) < successful.events.findIndex(e => e[0] === 'rpc' && e[1] === 'finish_student_graduation'), 'Copied punches are verified before source removal')
const busy = await scenario({ busy: true })
assert.equal(busy.data.busy, true)
assert.equal(called(busy, 'prepare_student_graduation'), false, 'Concurrent requests cannot copy the same student')
const completed = await scenario({ complete: true })
assert.equal(called(completed, 'claim_student_graduation'), false, 'Completed jobs are idempotent')
for (const role of ['teacher', 'sub_admin', 'student']) {
  const result = await scenario({ role })
  assert.equal(result.status, 403)
  assert.equal(result.events.length, 0, 'Non-admin users never access the archive')
}
const health = await scenario({ service: true, invalid: true }, { action: 'check' })
assert.equal(health.data.ready, true)
assert.equal(health.events.some(e => e[0] === 'rpc'), false, 'Service health checks cannot change student data')
assert.equal((await scenario({ service: true, invalid: true }, start)).status, 401, 'Service health access cannot graduate students')
assert.equal((await scenario({ rotatedService: true, invalid: true }, { action: 'check' })).data.ready, true, 'Rotated service credentials are checked through database permissions')
assert.equal((await scenario({ invalid: true }, { action: 'check' })).status, 401, 'Invalid users cannot use the service health fallback')
console.log('Graduation archive outage, verification, retry, concurrency and authorization tests passed')
