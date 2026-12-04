import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import React from 'react'
import ts from 'typescript'

const require = createRequire(import.meta.url)
let auth = { user: { id: 'teacher-a' }, profile: { sub_admin_label: 'teacher', is_active: true, is_open_account: false }, accessScope: 'scope-a', can: (_key, access = 'read') => access === 'read' }
let writable = [{ exam_id: 'exam-a', exam_subject_id: 'bangla-exam-subject', class_id: 'science' }]
let failed = false, queryOptions = [], nodes = [], cells = [], cursor = 0, pending = [], calls = []
const classes = [{ id: 'science', name: 'Science', class_group: 'science' }, { id: 'humanities', name: 'Humanities', class_group: 'humanities' }]
const data = { assignments: [{ class_id: 'humanities', subject_id: 'english-h' }], classIds: ['science', 'humanities'],
  subjects: [{ id: 'bangla-1', name: 'Bangla 1', code: '101', class_group: 'science' },
    { id: 'bangla-2', name: 'Bangla 2', code: '102', class_group: 'science' }, { id: 'ict', name: 'ICT', code: '275', class_group: 'science' },
    { id: 'english-h', name: 'English', code: '107', class_group: 'humanities' }],
  groups: [{ id: 'bangla', name: 'Bangla', code: '101+102', class_group: 'science', first_paper_subject_id: 'bangla-1', second_paper_subject_id: 'bangla-2' }] }
const element = props => React.createElement('adapter', props, props.children)
const ui = new Proxy({}, { get: () => element })
const db = { async rpc(name, payload) { calls.push({ name, payload }); data.assignments = structuredClone(payload.p_assignments); return { error: null } } }
function load(path) {
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const context = { exports: {}, require(name) {
    if (name === 'react') return { ...React, useState(initial) { const index = cursor++; if (!(index in cells)) cells[index] = initial; return [cells[index], value => { cells[index] = typeof value === 'function' ? value(cells[index]) : value }] } }
    if (name === '@tanstack/react-query') return {
      useQuery(options) { queryOptions.push(options); return { data: options.queryKey[0] === 'result-mark-access' ? writable : data, isError: failed, error: failed ? Error('Access lookup failed') : null } },
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: options => ({ mutate() { pending.push(Promise.resolve().then(options.mutationFn).then(() => options.onSuccess?.())) } }),
    }
    if (name === '@/contexts/AuthContext') return { useAuth: () => auth }
    if (name === '@/hooks/useClasses') return { useClasses: () => ({ data: classes }) }
    if (name === '@/lib/supabase') return { supabase: db }
    if (name === 'sonner') return { toast: { success() {}, error() {} } }
    if (name.startsWith('@/')) return ui
    return require(name)
  } }
  vm.runInNewContext(code, context)
  return context.exports
}
const { useResultMarkAccess } = load('../src/hooks/useResultMarkAccess.ts')
assert.equal(useResultMarkAccess().canEditSubject('bangla-exam-subject'), true)
assert.equal(useResultMarkAccess().canEditSubject('english-exam-subject'), false)
assert.equal(useResultMarkAccess().canEditExam('exam-other'), false)
auth.profile.is_open_account = true
assert.equal(useResultMarkAccess().canEnterMarks, false, 'Shared accounts cannot reuse cached editing grants')
auth.profile.is_open_account = false; auth.profile.is_active = false
assert.equal(useResultMarkAccess().canEnterMarks, false, 'Inactive accounts cannot reuse cached editing grants')
auth.profile.is_active = true; failed = true
assert.equal(useResultMarkAccess().canEnterMarks, false, 'Permission lookup errors fail closed')
failed = false; auth.can = () => false
assert.equal(useResultMarkAccess().canEnterMarks, false, 'Removing Results read access also removes editing')
auth.can = () => true; auth.profile.sub_admin_label = 'sub_admin'
assert.equal(useResultMarkAccess().canEditSubject('any-subject'), true, 'Full results writers retain access')
auth.user.id = 'another-account'; auth.accessScope = 'different-scope'; useResultMarkAccess()
assert.equal(queryOptions.at(-1).queryKey[1], 'another-account')
assert.equal(queryOptions.at(-1).queryKey[2], 'different-scope')

const { TeacherResultAssignments } = load('../src/features/access/TeacherResultAssignments.tsx')
function visit(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(visit); return }
  if (typeof node.type === 'function') visit(node.type(node.props))
  else { nodes.push(node); visit(node.props.children) }
}
function text(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  return node?.props ? text(node.props.children) : ''
}
function render(props = {}) { nodes = []; cursor = 0; visit(React.createElement(TeacherResultAssignments, { profileId: 'teacher-a', active: true, shared: false, ...props })) }
const checkbox = name => nodes.find(node => node.type === 'label' && text(node).includes(name)).props.children[0].props
render()
assert.equal(checkbox('Bangla').checked, false)
checkbox('Bangla').onCheckedChange(true); render()
assert.equal(checkbox('Bangla').checked, true)
nodes.find(node => node.props.children === 'Save result subjects').props.onClick()
await Promise.all(pending); pending = []; render()
assert.equal(calls.at(-1).name, 'set_teacher_result_subjects')
assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1).payload.p_assignments)).sort((a, b) => a.subject_id.localeCompare(b.subject_id)),
  [{ class_id: 'science', subject_id: 'bangla-1' }, { class_id: 'science', subject_id: 'bangla-2' }, { class_id: 'humanities', subject_id: 'english-h' }])
assert.equal(checkbox('Bangla').checked, true, 'Saved paired-paper grants are reflected in the UI')
render({ shared: true })
assert.ok(nodes.some(node => text(node).includes('shared account, so results remain read-only')))
assert.ok(!nodes.some(node => node.props.children === 'Save result subjects'), 'Shared accounts have no editing-grant action')
render({ active: false })
assert.equal(checkbox('Bangla').disabled, true)
failed = true; render()
assert.ok(nodes.some(node => node.props.role === 'alert'))
console.log('Teacher subject assignment UI, paired-paper saving, class preservation, shared/inactive restrictions, revocation and cache isolation passed')
