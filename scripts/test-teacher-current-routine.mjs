import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import React from 'react'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function compile(path) { return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText }
const dateContext = { exports: {} }; vm.runInNewContext(compile('../src/lib/dateTime.ts'), dateContext)
const context = { exports: {}, require: name => { assert.equal(name, '@/lib/dateTime'); return dateContext.exports } }
vm.runInNewContext(compile('../src/lib/teacherRoutine.ts'), context)
const { teacherRoutineState, routineCountdown } = context.exports
const periods = [{ id: 'a', start_time: '08:30:00', end_time: '09:15:00', class_name: 'Science', subject_name: 'Bangla' },
  { id: 'b', start_time: '09:15:00', end_time: '10:00:00', class_name: 'Humanities', subject_name: 'English' }]
const routine = { date: '2026-12-06', server_now: '2026-12-06T02:30:00Z', has_assignments: true, holiday: false, periods }
const at = instant => teacherRoutineState(routine, new Date(instant))
assert.equal(at('2026-12-06T02:29:59Z').status, 'upcoming')
assert.equal(at('2026-12-06T02:30:00Z').current[0].id, 'a', 'Start time is inclusive in Bangladesh time')
assert.equal(at('2026-12-06T03:14:59Z').current[0].id, 'a')
assert.equal(at('2026-12-06T03:15:00Z').current[0].id, 'b', 'End time is exclusive; the next class becomes ongoing')
assert.equal(at('2026-12-06T04:00:00Z').status, 'finished')
assert.equal(at('2026-12-05T18:01:00Z').status, 'upcoming', 'Dhaka calendar day is used across UTC midnight')
assert.equal(at('2026-12-06T18:00:00Z').status, 'refreshing', 'Yesterday’s schedule cannot stay ongoing after local midnight')
const overlapping = { ...routine, periods: [...periods, { id: 'c', start_time: '08:45', end_time: '09:30' }] }
assert.equal(teacherRoutineState(overlapping, new Date('2026-12-06T02:50:00Z')).current.length, 2, 'Simultaneous assigned classes remain visible')
assert.equal(teacherRoutineState({ ...routine, periods: [] }, new Date(routine.server_now)).status, 'empty')
assert.equal(teacherRoutineState({ ...routine, periods: [], has_assignments: false }, new Date(routine.server_now)).status, 'unassigned')
const tomorrow = { ...periods[0], class_date: '2026-12-07', starts_at: '2026-12-07T02:30:00Z', ends_at: '2026-12-07T03:15:00Z' }
const futureRoutine = { ...routine, next: tomorrow }
let futureState = teacherRoutineState(futureRoutine, new Date('2026-12-06T04:00:00Z'))
assert.equal(futureState.status, 'upcoming', 'After today finishes, show the next scheduled day')
assert.equal(futureState.next.class_date, '2026-12-07')
assert.equal(futureState.countdown, '22:30:00')
futureState = teacherRoutineState(futureRoutine, new Date(tomorrow.starts_at))
assert.equal(futureState.status, 'ongoing', 'Countdown automatically changes to ongoing at the scheduled start, including after midnight')
assert.equal(futureState.current[0].id, 'a')
assert.equal(routineCountdown(3661000), '01:01:01')
assert.equal(routineCountdown(2 * 86400000 + 1000), '2d 00:00:01')
assert.equal(routineCountdown(1), '00:00:01')
assert.equal(routineCountdown(-1000), '00:00:00')
const oldZone = process.env.TZ; process.env.TZ = 'America/Los_Angeles'
assert.equal(at('2026-12-06T02:30:00Z').current[0].id, 'a', 'Browser timezone cannot change ongoing status')
if (oldZone === undefined) delete process.env.TZ
else process.env.TZ = oldZone

let cells = [], cursor = 0, nodes = [], payloads = [], pending = []
const element = props => React.createElement('adapter', props, props.children)
const ui = new Proxy({}, { get: () => element })
const formContext = { exports: {}, require(name) {
  if (name === 'react') return { ...React, useEffect() {}, useState(initial) { const index = cursor++; if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial; return [cells[index], value => { cells[index] = value }] } }
  if (name === '@tanstack/react-query') return {
    useQuery: () => ({ data: [{ id: 'teacher-1', full_name: 'Teacher One', is_active: true }], isPending: false, isError: false }),
    useQueryClient: () => ({ invalidateQueries: async () => {} }),
    useMutation: options => ({ mutate() { pending.push(Promise.resolve().then(options.mutationFn).then(options.onSuccess)) } }),
  }
  if (name === '@/services/classRoutines') return { classRoutinesService: { save: async (entry, id) => payloads.push({ entry, id }) } }
  if (name === './RoutineTimetable') return { routineDays: ['Sunday', 'Monday'] }
  if (name === './TeacherWeeklyRoutine') return { TeacherWeeklyRoutine: element }
  if (name === 'sonner') return { toast: { success() {}, error() {} } }
  if (name.startsWith('@/')) return ui
  return require(name)
} }
vm.runInNewContext(compile('../src/features/routines/ClassRoutinePage.tsx') + '\nexports.RoutineForm=RoutineForm;', formContext)
const entry = { ...periods[0], class_id: 'science', day_of_week: 0, teacher_profile_id: 'teacher-1', teacher_name: 'Public teacher name', room: '' }
function visit(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(visit); return }
  if (typeof node.type === 'function') visit(node.type(node.props))
  else { nodes.push(node); visit(node.props.children) }
}
function render(value = entry) { cursor = 0; nodes = []; visit(React.createElement(formContext.exports.RoutineForm, { classId: 'science', entry: value, onSaved() {} })) }
function accountSelect() { return nodes.find(node => node.props.onValueChange && node.props.children?.[0]?.props?.id === 'routine-teacher-account') }
async function submit() { nodes.find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await Promise.all(pending); pending = [] }
render(); assert.equal(accountSelect().props.value, 'teacher-1')
accountSelect().props.onValueChange('none'); render(); await submit()
assert.equal(payloads.at(-1).entry.teacher_profile_id, null)
assert.equal(payloads.at(-1).entry.teacher_name, 'Public teacher name', 'Clearing the private account link preserves the public teacher label')
accountSelect().props.onValueChange('teacher-1'); render(); await submit()
assert.equal(payloads.at(-1).entry.teacher_profile_id, 'teacher-1')
cells = []; cursor = 0; nodes = []; visit(React.createElement(formContext.exports.RoutineForm, { classId: 'science', onSaved() {} }))
assert.equal(accountSelect().props.value, 'none', 'Teacher-account assignment is optional for new periods')
// Render the actual dashboard card to verify the upcoming heading, details and countdown.
let cardData = futureRoutine
const cardContext = { exports: {}, require(name) {
  if (name === 'react') return { ...React, useEffect() {}, useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] } }
  if (name === '@tanstack/react-query') return { useQuery: () => ({ data: cardData, dataUpdatedAt: Date.now(), isError: false }) }
  if (name === '@/contexts/AuthContext') return { useAuth: () => ({ user: { id: 'teacher' }, accessScope: 'teacher-scope' }) }
  if (name === '@/lib/teacherRoutine') return context.exports
  if (name === '@/lib/dateTime') return dateContext.exports
  if (name === 'react-router-dom') return { Link: element }
  if (name.startsWith('@/')) return ui
  return require(name)
} }
vm.runInNewContext(compile('../src/features/dashboard/TeacherCurrentClass.tsx'), cardContext)
cardData = { ...futureRoutine, server_now: '2026-12-06T04:00:00Z' }
nodes = []; visit(React.createElement(cardContext.exports.TeacherCurrentClass))
const textOf = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(textOf).join('') : node?.props ? textOf(node.props.children) : ''
assert.ok(nodes.some(node => textOf(node) === 'Your upcoming class'))
assert.ok(nodes.some(node => node.props.role === 'timer' && textOf(node) === '22:30:00'))
assert.ok(nodes.some(node => textOf(node) === 'Science'))
cardData = { ...futureRoutine, server_now: tomorrow.starts_at }
nodes = []; visit(React.createElement(cardContext.exports.TeacherCurrentClass))
assert.ok(nodes.some(node => textOf(node) === 'Your current class'))
assert.ok(!nodes.some(node => node.props.role === 'timer'))
const timetableContext = { exports: {}, require(name) {
  if (name === '@/lib/dateTime') return dateContext.exports
  if (name.startsWith('@/')) return ui
  return require(name)
} }
vm.runInNewContext(compile('../src/features/routines/RoutineTimetable.tsx'), timetableContext)
let savedRoutine = {
  slots: [{ start_time: '08:30', end_time: '09:15' }, { start_time: '09:15', end_time: '10:00' }],
  days: [{ day_of_week: 0, cells: [[{ ...entry, class_name: 'Class 11 - Science' }, { ...entry, id: 'overlap', class_name: 'Class 12 - Humanities' }], []] }],
  updated_at: '2026-12-05T06:00:00Z',
}
const savedContext = { exports: {}, require(name) {
  if (name === './RoutineTimetable') return timetableContext.exports
  if (name === '@tanstack/react-query') return { useQuery: () => ({ data: savedRoutine, isError: false, isPending: false }) }
  if (name === '@/contexts/AuthContext') return { useAuth: () => ({ user: { id: 'teacher' }, accessScope: 'teacher-scope' }) }
  if (name.startsWith('@/')) return ui
  return require(name)
} }
vm.runInNewContext(compile('../src/features/routines/TeacherWeeklyRoutine.tsx'), savedContext)
nodes = []; visit(React.createElement(savedContext.exports.TeacherWeeklyRoutine))
assert.ok(nodes.some(node => textOf(node) === 'Your weekly routine'))
assert.ok(nodes.some(node => textOf(node) === 'Class 11 - Science'))
assert.ok(nodes.some(node => textOf(node) === 'Class 12 - Humanities'), 'Concurrent classes remain visible together')
assert.ok(nodes.some(node => node.props['aria-label'] === 'No assigned class'), 'Empty periods stay empty')
assert.ok(!nodes.some(node => node.type === 'select' || node.props.onValueChange), 'Teachers do not need to select a class')
savedRoutine = { slots: [], days: [], updated_at: null }
nodes = []; visit(React.createElement(savedContext.exports.TeacherWeeklyRoutine))
assert.ok(nodes.some(node => textOf(node) === 'No routine periods are assigned to your account yet.'))
console.log('Teacher routine timing, optional-account saving and saved combined timetable rendering passed')
