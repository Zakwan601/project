import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import React from 'react'
import ts from 'typescript'

const require = createRequire(import.meta.url)
let role = 'admin', nodes = [], frame, cursor, frames = new Map()
const students = Array.from({ length: 61 }, (_, i) => ({
  id: `student-${i}`, first_name: 'Student', last_name: String(i), admission_number: String(28000 + i),
  class_id: i < 40 ? 'science' : 'business', class_group: 'science', is_active: i !== 60,
  graduated_on: i === 60 ? '2026-11-28' : null,
  classes: { id: i < 40 ? 'science' : 'business', name: 'Class 12', grade: '12', section: 'Science' },
}))
const element = props => React.createElement('adapter', props, props.children)
const ui = new Proxy({}, { get: (_, name) => name === 'Dialog' || name === 'AlertDialog' ? props => props.open ? element(props) : null : element })
const fakeReact = { ...React, useEffect() {}, useRef: value => ({ current: value }), useState(initial) {
  const current = frame, index = cursor++
  if (!(index in current)) current[index] = typeof initial === 'function' ? initial() : initial
  return [current[index], value => { current[index] = typeof value === 'function' ? value(current[index]) : value }]
} }
const source = readFileSync(new URL('../src/features/students/StudentsPage.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
const context = { exports: {}, require(name) {
  if (name === 'react') return fakeReact
  if (name === '@tanstack/react-query') return { useQuery: () => ({ data: [] }), useQueryClient: () => ({ invalidateQueries: async () => {} }) }
  if (name === 'framer-motion') return { motion: new Proxy({}, { get: () => element }) }
  if (name === '@/contexts/AuthContext') return { useAuth: () => ({ role, can: () => true }) }
  if (name === '@/hooks/useStudents') return new Proxy({ STUDENTS_KEY: 'students', useStudents: () => ({ data: role === 'admin' ? students : students.slice(0, 40) }) }, { get: (target, key) => target[key] ?? (() => ({})) })
  if (name === '@/hooks/useClasses') return { useClasses: () => ({ data: [] }) }
  if (name === '@/lib/profile') return { getStudentProfileMissingRequirements: () => [], isValidBangladeshMobile: () => true }
  if (name === 'react-hook-form') return { useForm: () => ({ register: () => ({}), handleSubmit: fn => fn, watch: () => undefined, formState: { errors: {} } }) }
  if (name.startsWith('@/') || name.startsWith('./')) return ui
  return require(name)
} }
vm.runInNewContext(code.replaceAll('import.meta.env', '({})'), context)
function visit(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach(visit); return }
  if (typeof node.type === 'function') {
    const saved = [frame, cursor]
    if (!frames.has(node.type)) frames.set(node.type, [])
    frame = frames.get(node.type); cursor = 0
    const rendered = node.type(node.props)
    ;[frame, cursor] = saved
    visit(rendered)
  } else { nodes.push(node); visit(node.props?.children) }
}
function render() { nodes = []; visit(React.createElement(context.exports.StudentsPage)) }
const pageCheckbox = () => nodes.find(node => node.props['aria-label'] === 'Select all students on this page')
const selectAll = count => nodes.find(node => node.props.children?.join?.('') === `Select all ${count} matching students`)
const selected = () => nodes.filter(node => node.props['aria-label']?.startsWith('Select Student ') && node.props.checked === true)
const selectedCount = count => nodes.some(node => node.props.children?.join?.('') === `${count} students selected.`)

render()
assert.equal(selected().length, 0)
assert.equal(Boolean(selectAll(60)), false)
pageCheckbox().props.onCheckedChange(true); render()
assert.equal(selected().length, 25)
assert.equal(selectedCount(25), true)
assert.ok(selectAll(60), 'Page selection offers all matching students beyond pagination, excluding alumni')
selectAll(60).props.onClick(); render()
assert.equal(selectedCount(60), true)
assert.equal(Boolean(selectAll(60)), false)
pageCheckbox().props.onCheckedChange(false); render()
assert.equal(selectedCount(35), true, 'Unchecking a page preserves selected students on other pages')
nodes.find(node => node.props.children === 'Clear selection').props.onClick(); render()
assert.equal(selectedCount(0), false)

role = 'teacher'; frames = new Map(); render()
pageCheckbox().props.onCheckedChange(true); render()
assert.ok(selectAll(40), 'Teacher selects only their server-scoped roster')
assert.equal(Boolean(selectAll(60)), false)
selectAll(40).props.onClick(); render()
assert.equal(selectedCount(40), true)
assert.equal(nodes.some(node => node.props.children?.join?.('').includes('Graduate Class 12')), false, 'Graduation is hidden from teachers')
console.log('Student pagination selection, clearing, alumni filtering and teacher-scope UI tests passed')
