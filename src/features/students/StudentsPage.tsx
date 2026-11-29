import { ResultSignatures } from '@/features/results/ResultSheet'
import { prepareResultSignatures } from '@/lib/printReportCard'
import { StudentProfileReview } from './StudentProfileReview'
import { StudentAttendanceReport, StudentInformation, StudentResultDetails } from './StudentDetails'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SUBJECT_REVIEW_FIELDS } from '@/lib/studentProfileReview'
import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import { motion } from 'framer-motion'
import { AlertCircle, Check, Copy, Download, Eye, EyeOff, FileSpreadsheet, GraduationCap, KeyRound, Loader2, Printer, RefreshCw, School, ShieldCheck, Trash2, UserCircle, UserRound, X } from 'lucide-react'
import { StudentSearchInput } from '@/components/shared/StudentSearchInput'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { STUDENTS_KEY, useAssignStudentsToClass, useStudents, useUpdateStudent, useDeleteStudent, usePromoteStudents } from '@/hooks/useStudents'
import { useClasses } from '@/hooks/useClasses'
import { useAuth } from '@/contexts/AuthContext'
import { PageHeader, ErrorState, EmptyState } from '@/components/shared/PageHeader'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Card } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from 'sonner'
import type { AcademicYear, BloodGroup, ClassGroup, Student, StudentWithClass, SubjectCourseOption } from '@/types/database'
import { DatePickerInput } from '@/components/shared/DatePickerInput'
import { getStudentProfileMissingRequirements, isValidBangladeshMobile, normalizeBangladeshMobile } from '@/lib/profile'
import { getStudentSubjectErrors } from '@/lib/studentSubjects'
import { Checkbox } from '@/components/ui/checkbox'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { syncZktecoUsers, type ZktecoSyncSummary } from '@/services/zktecoUsers'
import { ADMIN_DASHBOARD_KEY } from '@/hooks/useDashboard'
import { ProfileUploads } from '@/features/profile/ProfileUploads'
import { downloadCsv } from '@/lib/csv'
import {
  createBulkStudentLogins,
  downloadStudentLoginExport,
  type BulkStudentLoginResult,
} from '@/services/studentLogins'
import { BulkStudentUpdateDialog } from './BulkStudentUpdateDialog'
import { GraduationDialog, PendingGraduations } from './GraduationDialog'
import type { GraduationJob } from '@/services/graduation'

import { MoreHorizontal } from 'lucide-react'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

// Database types are maintained manually in this project.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const

const studentSchema = z.object({
  first_name: z.string().min(1, 'Required'),
  last_name: z.string().min(1, 'Required'),
  admission_number: z.string().min(1, 'Required'),
  class_id: z.string().optional(),
  class_group: z.enum(['science', 'humanities', 'business']),
  fourth_subject_id: z.string().optional(),
  optional_subject_2_id: z.string().optional(),
  group_elective_option_id: z.string().optional(),
  group_fourth_option_id: z.string().optional(),
  roll_number: z.number().optional(),
  guardian_phone: z.string().optional().refine(
    value => !value?.trim() || isValidBangladeshMobile(value),
    'Enter a valid Bangladesh mobile number',
  ),
  student_phone: z.string().trim().optional().refine(value => !value || isValidBangladeshMobile(value), 'Enter a valid Bangladesh mobile number'),
  present_address: z.string().trim().max(1000, 'Use 1,000 characters or fewer').optional(),
  permanent_address: z.string().trim().max(1000, 'Use 1,000 characters or fewer').optional(),
  biometric_id: z.string().optional(),
  father_name: z.string().trim().max(120, 'Use 120 characters or fewer').optional(),
  mother_name: z.string().trim().max(120, 'Use 120 characters or fewer').optional(),
  blood_group: z.enum(BLOOD_GROUPS).or(z.literal('')).optional(),
  secondary_phone: z.string().trim().optional().refine(
    value => !value || isValidBangladeshMobile(value),
    'Enter a valid Bangladesh mobile number',
  ),
  humanities_main_option_1_id: z.string().optional(),
  humanities_main_option_2_id: z.string().optional(),
  humanities_main_option_3_id: z.string().optional(),
  humanities_fourth_option_id: z.string().optional(),
}).refine(data => !data.fourth_subject_id || data.fourth_subject_id !== data.optional_subject_2_id, {
  message: 'Choose two different optional subjects',
  path: ['optional_subject_2_id'],
}).superRefine((data, context) => {
  for (const [field, message] of Object.entries(getStudentSubjectErrors(data, undefined, false))) {
    context.addIssue({ code: 'custom', message, path: [field] })
  }
})
type StudentForm = z.infer<typeof studentSchema>
type StudentLoginProgressStage = 'creating' | 'downloading' | 'success' | 'error'

function StudentProfileStatus({ student }: { student: Student }) {
  const missing = getStudentProfileMissingRequirements(student)
  const complete = missing.length === 0
  const Icon = complete ? Check : AlertCircle
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap text-xs ${complete ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive'}`}
      title={complete ? 'Profile photo, phone numbers, addresses and subject choices are complete' : `Missing: ${missing.join(', ')}`}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {complete ? 'Complete' : 'Incomplete'}
    </span>
  )
}

export function StudentsPage() {
  const { data: students, isLoading, error } = useStudents()
  const { data: classes } = useClasses()
  const { data: academicSessions = [] } = useQuery<AcademicYear[]>({
    queryKey: ['academic_years'],
    queryFn: async () => {
      const { data, error } = await db.from('academic_years').select('*')
        .order('start_date', { ascending: false })
      if (error) throw error
      return data as AcademicYear[]
    },
  })
  const { data: courseOptions = [] } = useQuery<SubjectCourseOption[]>({
    queryKey: ['subject-course-options'],
    queryFn: async () => {
      const { data, error } = await db.from('subject_course_options').select('*')
        .eq('is_active', true).order('name')
      if (error) throw error
      return data as SubjectCourseOption[]
    },
  })
  const updateStudent = useUpdateStudent()
  const deleteStudent = useDeleteStudent()
  const promoteStudents = usePromoteStudents()
  const assignStudents = useAssignStudentsToClass()
  const queryClient = useQueryClient()
  const { session, role, can } = useAuth()
  const canWriteStudents = can('students', 'write')
  const isFullAdmin = role === 'admin'
  const canReadStudents = can('students', 'read')
  const canReadReports = can('reports', 'read')
  const canReadResults = can('results', 'read')

  const [search, setSearch] = useState('')
  const [classFilter, setClassFilter] = useState('all')
  const [academicSessionFilter, setAcademicSessionFilter] = useState('all')
  const [studentStatusFilter, setStudentStatusFilter] = useState('current')
  const [graduationOpen, setGraduationOpen] = useState(false)
  const [graduationJob, setGraduationJob] = useState<GraduationJob | null>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [detailsTab, setDetailsTab] = useState('info')
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [editing, setEditing] = useState<StudentWithClass | null>(null)
  const [accountStudent, setAccountStudent] = useState<StudentWithClass | null>(null)
  const [creatingAccount, setCreatingAccount] = useState(false)
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([])
  const [promotionOpen, setPromotionOpen] = useState(false)
  const [targetClassId, setTargetClassId] = useState('')
  const [promotionDate, setPromotionDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [assignmentOpen, setAssignmentOpen] = useState(false)
  const [assignmentClassId, setAssignmentClassId] = useState('')
  const [assignmentDate, setAssignmentDate] = useState(format(new Date(), 'yyyy-MM-dd'))
  const [isSyncingUsers, setIsSyncingUsers] = useState(false)
  const [syncSummary, setSyncSummary] = useState<ZktecoSyncSummary | null>(null)
  const [bulkUpdateOpen, setBulkUpdateOpen] = useState(false)
  const [reissueLoginsOpen, setReissueLoginsOpen] = useState(false)
  const [loginExportMode, setLoginExportMode] = useState<'create' | 'reissue'>('create')
  const [creatingStudentLogins, setCreatingStudentLogins] = useState(false)
  const [pendingLoginExport, setPendingLoginExport] = useState<BulkStudentLoginResult | null>(null)
  const [loginProgressOpen, setLoginProgressOpen] = useState(false)
  const [loginProgressStage, setLoginProgressStage] = useState<StudentLoginProgressStage>('creating')
  const [loginProgressCount, setLoginProgressCount] = useState(0)
  const [loginProgressResult, setLoginProgressResult] = useState<BulkStudentLoginResult | null>(null)
  const [loginProgressError, setLoginProgressError] = useState('')

  const { register, handleSubmit, reset, setValue, watch, formState: { errors, isSubmitting } } = useForm<StudentForm>({
    resolver: zodResolver(studentSchema),
    mode: 'onChange',
  })

  const classId = watch('class_id')
  const classGroup = watch('class_group')
  const groupElectiveOptions = courseOptions.filter(option => option.class_group === classGroup && option.available_as_elective)
  const groupFourthOptions = courseOptions.filter(option => option.class_group === classGroup && option.available_as_fourth)
  const groupElectiveOptionId = watch('group_elective_option_id')
  const groupFourthOptionId = watch('group_fourth_option_id')
  const humanitiesElectiveIds = watch(['humanities_main_option_1_id', 'humanities_main_option_2_id', 'humanities_main_option_3_id'])
  const guardianPhone = watch('guardian_phone')
  const secondaryPhone = watch('secondary_phone')
  const bloodGroup = watch('blood_group')

  const filtered = students?.filter(student => {
    const matchesSearch = `${student.first_name} ${student.last_name} ${student.admission_number}`
      .toLowerCase()
      .includes(search.toLowerCase())
    const matchesClass = classFilter === 'all'
      || (classFilter === 'unassigned' ? !student.class_id : student.class_id === classFilter)

    const matchesSession = academicSessionFilter === 'all'
      || classes?.some(cls => cls.id === student.class_id && cls.academic_year_id === academicSessionFilter)

    const matchesStatus = studentStatusFilter === 'all'
      || (studentStatusFilter === 'graduated' ? Boolean(student.graduated_on) : !student.graduated_on)
    return matchesSearch && matchesClass && matchesSession && matchesStatus
  }) ?? []
  const selectedClassDetails = classes?.find(currentClass => currentClass.id === classFilter)
  const selectedClassGroupLabel = selectedClassDetails?.class_group === 'business'
    ? 'Business Studies'
    : selectedClassDetails?.class_group === 'science'
      ? 'Science'
      : selectedClassDetails?.class_group === 'humanities'
        ? 'Humanities'
        : ''
  const studentListTitle = selectedClassDetails
    ? selectedClassDetails.name + ' - Section ' + selectedClassDetails.section + ' - ' + selectedClassGroupLabel
    : ''
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const pageStart = (currentPage - 1) * pageSize
  const pageStudents = filtered.slice(pageStart, pageStart + pageSize)
  const allPageSelected = pageStudents.length > 0 && pageStudents.every(student => selectedStudentIds.includes(student.id))
  const somePageSelected = pageStudents.some(student => selectedStudentIds.includes(student.id))

  useEffect(() => {
    setPage(1)
    setSelectedStudentIds([])
  }, [search, classFilter, academicSessionFilter, studentStatusFilter])

  useEffect(() => {
    setPage(currentPage)
  }, [currentPage])

  const toggleStudent = (studentId: string, checked: boolean) => {
    setSelectedStudentIds(current => checked
      ? [...new Set([...current, studentId])]
      : current.filter(id => id !== studentId))
  }

  const exportStudentList = () => {
    if (!selectedClassDetails || filtered.length === 0) return

    const rows = filtered.map(student => [
      (student.first_name + ' ' + student.last_name).trim(),
      student.roll_number,
      student.guardian_phone,
    ])
    const classSlug = (selectedClassDetails.name + '-' + selectedClassDetails.section + '-' + selectedClassDetails.class_group)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')

    downloadCsv('students-' + classSlug + '.csv', [
      [studentListTitle, '', ''],
      ['Name', 'Roll', "Parent's Number"],
      ...rows,
    ])
  }

  const printStudentList = async () => {
    if (!selectedClassDetails || filtered.length === 0) return

    const pageStyle = document.createElement('style')
    pageStyle.id = 'student-list-page-style'
    pageStyle.textContent = '@page { size: A4 portrait; margin: 12mm; }'
    document.head.appendChild(pageStyle)

    const cleanup = () => {
      document.body.classList.remove('student-report-printing')
      pageStyle.remove()
    }

    document.body.classList.add('student-report-printing')
    window.addEventListener('afterprint', cleanup, { once: true })
    await prepareResultSignatures(document.querySelector('.student-report-print') ?? document)
    window.print()
  }

  const submitAssignment = async () => {
    if (!assignmentClassId || selectedStudentIds.length === 0) return
    await assignStudents.mutateAsync({
      studentIds: selectedStudentIds,
      targetClassId: assignmentClassId,
      effectiveDate: assignmentDate,
    })
    setAssignmentOpen(false)
    setSelectedStudentIds([])
    setAssignmentClassId('')
  }

  const selectAssignmentTarget = (classId: string) => {
    setAssignmentClassId(classId)
    const targetSession = classes?.find(cls => cls.id === classId)?.academic_years
    if (targetSession) {
      const today = format(new Date(), 'yyyy-MM-dd')
      setAssignmentDate(
        today < targetSession.start_date
          ? targetSession.start_date
          : today > targetSession.end_date
            ? targetSession.end_date
            : today,
      )
    }
  }

  const submitPromotion = async () => {
    if (!targetClassId || selectedStudentIds.length === 0) return
    await promoteStudents.mutateAsync({
      studentIds: selectedStudentIds,
      targetClassId,
      effectiveDate: promotionDate,
    })
    setPromotionOpen(false)
    setSelectedStudentIds([])
    setTargetClassId('')
  }

  const selectPromotionTarget = (classId: string) => {
    setTargetClassId(classId)
    const targetClass = classes?.find(cls => cls.id === classId)
    const targetSession = targetClass?.academic_years
    if (targetSession) {
      const today = format(new Date(), 'yyyy-MM-dd')
      setPromotionDate(
        today < targetSession.start_date
          ? targetSession.start_date
          : today > targetSession.end_date
            ? targetSession.end_date
            : today,
      )
    }
  }

  const syncUsers = async () => {
    setIsSyncingUsers(true)
    try {
      const summary = await syncZktecoUsers()
      setSyncSummary(summary)
      await queryClient.invalidateQueries({ queryKey: [STUDENTS_KEY] })
      if (summary.created > 0) {
        await queryClient.invalidateQueries({ queryKey: [ADMIN_DASHBOARD_KEY] })
      }

      if (summary.received === 0) {
        toast.info('No new ZKTeco users found.')
      } else if (summary.failed > 0 || summary.acknowledgementFailed > 0) {
        toast.warning('ZKTeco sync completed with some issues')
      } else {
        toast.success('ZKTeco users synchronized successfully')
      }
    } catch (syncError) {
      toast.error((syncError as Error).message)
    } finally {
      setIsSyncingUsers(false)
    }
  }

  const createStudentLogins = async (mode: 'create' | 'reissue' = 'create') => {
    if (creatingStudentLogins) return
    if (!pendingLoginExport) setLoginExportMode(mode)
    if (!session) {
      toast.error('Your session has expired. Please sign in again.')
      return
    }

    const studentIds = selectedStudentIds.length > 0
      ? selectedStudentIds
      : filtered.filter(student => student.is_active && !student.profile_id).map(student => student.id)
    if (!pendingLoginExport && studentIds.length === 0) {
      toast.info('Every student in the current list already has a login account.')
      return
    }

    let exportReady = pendingLoginExport
    setLoginProgressCount(pendingLoginExport?.created ?? studentIds.length)
    setLoginProgressResult(pendingLoginExport)
    setLoginProgressError('')
    setLoginProgressStage(pendingLoginExport ? 'downloading' : 'creating')
    setLoginProgressOpen(true)
    setCreatingStudentLogins(true)
    try {
      if (pendingLoginExport) {
        await downloadStudentLoginExport(
          session,
          pendingLoginExport.export_id,
          pendingLoginExport.file_name,
        )
        setPendingLoginExport(null)
        setLoginProgressStage('success')
        return
      }

      const domain = (import.meta.env.VITE_STUDENT_LOGIN_DOMAIN || 'nmdc.edu').trim()
      const result = await createBulkStudentLogins(session, studentIds, domain, mode)
      exportReady = result
      setPendingLoginExport(result)
      setLoginProgressResult(result)
      setLoginProgressStage('downloading')
      await queryClient.invalidateQueries({ queryKey: [STUDENTS_KEY] })
      await downloadStudentLoginExport(session, result.export_id, result.file_name)
      setPendingLoginExport(null)
      setLoginProgressStage('success')
    } catch (loginError) {
      setLoginProgressError((loginError as Error).message)
      setLoginProgressResult(exportReady)
      setLoginProgressStage('error')
    } finally {
      setCreatingStudentLogins(false)
    }
  }

  const refreshEditingStudent = async (studentId: string) => {
    const { data, error } = await db
      .from('students')
      .select('*, classes(id, name, grade, section)')
      .eq('id', studentId)
      .single()
    if (error) throw error
    setEditing(data as StudentWithClass)
    await queryClient.invalidateQueries({ queryKey: [STUDENTS_KEY] })
  }

  const openEdit = (s: StudentWithClass) => {
    setDetailsTab('info')
    setEditing(s)
    reset({
      first_name: s.first_name,
      last_name: s.last_name,
      admission_number: s.admission_number,
      class_id: s.class_id ?? undefined,
      class_group: s.class_group,
      fourth_subject_id: s.fourth_subject_id ?? undefined,
      optional_subject_2_id: s.optional_subject_2_id ?? undefined,
      group_elective_option_id: s.group_elective_option_id ?? undefined,
      group_fourth_option_id: s.group_fourth_option_id ?? undefined,
      humanities_main_option_1_id: s.humanities_main_option_1_id ?? undefined,
      humanities_main_option_2_id: s.humanities_main_option_2_id ?? undefined,
      humanities_main_option_3_id: s.humanities_main_option_3_id ?? undefined,
      humanities_fourth_option_id: s.humanities_fourth_option_id ?? undefined,
      roll_number: s.roll_number ?? undefined,
      guardian_phone: s.guardian_phone ?? undefined,
      student_phone: s.student_phone ?? '',
      present_address: s.present_address ?? '',
      permanent_address: s.permanent_address ?? '',
      biometric_id: s.biometric_id ?? undefined,
      father_name: s.father_name ?? '',
      mother_name: s.mother_name ?? '',
      blood_group: s.blood_group ?? '',
      secondary_phone: s.secondary_phone ?? '',
    })
    setDialogOpen(true)
  }

  const onSubmit = async (data: StudentForm) => {
    const payload: Partial<Student> = {
      first_name: data.first_name,
      last_name: data.last_name,
      admission_number: data.admission_number,
      class_id: data.class_id || null,
      class_group: data.class_group,
      fourth_subject_id: null,
      optional_subject_2_id: null,
      group_elective_option_id: data.class_group === 'business' ? data.group_elective_option_id || null : null,
      group_fourth_option_id: data.group_fourth_option_id || null,
      humanities_main_option_1_id: data.class_group === 'humanities' ? data.humanities_main_option_1_id || null : null,
      humanities_main_option_2_id: data.class_group === 'humanities' ? data.humanities_main_option_2_id || null : null,
      humanities_main_option_3_id: data.class_group === 'humanities' ? data.humanities_main_option_3_id || null : null,
      humanities_fourth_option_id: data.class_group === 'humanities' ? data.group_fourth_option_id || null : null,
      roll_number: data.roll_number ?? null,
      guardian_phone: data.guardian_phone?.trim() || null,
      student_phone: data.student_phone ? normalizeBangladeshMobile(data.student_phone) : null,
      present_address: data.present_address?.trim() || null,
      permanent_address: data.permanent_address?.trim() || null,
      biometric_id: data.biometric_id || null,
      father_name: data.father_name?.trim() || null,
      mother_name: data.mother_name?.trim() || null,
      blood_group: (data.blood_group || null) as BloodGroup | null,
      secondary_phone: data.secondary_phone ? normalizeBangladeshMobile(data.secondary_phone) : null,
    }

    if (!editing || !canWriteStudents) return
    if (isFullAdmin && editing.profile_id) {
      const { error } = await db
        .from('profiles')
        .update({
          full_name: `${data.first_name.trim()} ${data.last_name.trim()}`.trim(),
          father_name: data.father_name?.trim() || null,
          mother_name: data.mother_name?.trim() || null,
          blood_group: (data.blood_group || null) as BloodGroup | null,
          secondary_phone: data.secondary_phone ? normalizeBangladeshMobile(data.secondary_phone) : null,
        })
        .eq('id', editing.profile_id)
      if (error) {
        toast.error(error.message)
        return
      }
    }
    await updateStudent.mutateAsync({ id: editing.id, updates: payload })
    void queryClient.invalidateQueries({ queryKey: ['staff-student-result', editing.id] })
    void queryClient.invalidateQueries({ queryKey: ['staff-student-exams', editing.id] })
    setDialogOpen(false)
    reset({})
  }

  if (isLoading) return <StudentsPageSkeleton />
  if (error) return <ErrorState message={(error as Error).message} />

  return (
    <div className="student-report-screen min-w-0 max-w-full overflow-x-hidden">
      <div className="flex min-w-0 items-start justify-between gap-3">
        <PageHeader title="Students" description={`${students?.length ?? 0} students enrolled`} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon" variant="ghost" className="shrink-0" aria-label="Student list actions">
              <MoreHorizontal className="h-5 w-5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]">
            {isFullAdmin && <>
              <DropdownMenuItem onSelect={() => void createStudentLogins()} disabled={creatingStudentLogins || (!pendingLoginExport && filtered.length === 0)}>
                <KeyRound className="h-4 w-4" />
                {creatingStudentLogins ? 'Processing student logins...' : pendingLoginExport ? 'Retry credentials download' : selectedStudentIds.length > 0 ? `Create logins (${selectedStudentIds.length})` : 'Create student logins'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setReissueLoginsOpen(true)} disabled={creatingStudentLogins || Boolean(pendingLoginExport) || selectedStudentIds.length === 0}>
                <Download className="h-4 w-4" /> Download login CSV{selectedStudentIds.length > 0 ? ` (${selectedStudentIds.length})` : ''}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setBulkUpdateOpen(true)}>
                <FileSpreadsheet className="h-4 w-4" /> Bulk edit
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void syncUsers()} disabled={isSyncingUsers}>
                <RefreshCw className={`h-4 w-4 ${isSyncingUsers ? 'animate-spin' : ''}`} />
                {isSyncingUsers ? 'Syncing users...' : 'Sync ZKTeco users'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>}
            {canWriteStudents && selectedStudentIds.length > 0 && <>
              <DropdownMenuItem onSelect={() => setAssignmentOpen(true)}>
                <School className="h-4 w-4" /> Assign class ({selectedStudentIds.length})
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setPromotionOpen(true)}>
                <GraduationCap className="h-4 w-4" /> Promote ({selectedStudentIds.length})
              </DropdownMenuItem>
              {isFullAdmin && <DropdownMenuItem onSelect={() => { setGraduationJob(null); setGraduationOpen(true) }}>
                <GraduationCap className="h-4 w-4" /> Graduate Class 12 ({selectedStudentIds.length})
              </DropdownMenuItem>}
              <DropdownMenuSeparator />
            </>}
            <DropdownMenuItem onSelect={exportStudentList} disabled={!selectedClassDetails || filtered.length === 0}>
              <Download className="h-4 w-4" /> Export CSV
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={printStudentList} disabled={!selectedClassDetails || filtered.length === 0}>
              <Printer className="h-4 w-4" /> Print
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <AlertDialog open={reissueLoginsOpen} onOpenChange={setReissueLoginsOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Generate login CSV for {selectedStudentIds.length} students?</AlertDialogTitle>
            <AlertDialogDescription>
              Existing accounts will keep their email and receive a new temporary password, replacing their current password. Students without an account will get a new login. The CSV includes each student's email and temporary password.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void createStudentLogins('reissue')}>Generate and download</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={loginProgressOpen}
        onOpenChange={open => {
          if (!open && creatingStudentLogins) return
          setLoginProgressOpen(open)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {loginProgressStage === 'success'
                ? <ShieldCheck className="h-5 w-5 text-emerald-600" />
                : loginProgressStage === 'error'
                  ? <AlertCircle className="h-5 w-5 text-destructive" />
                  : <Loader2 className="h-5 w-5 animate-spin text-primary" />}
              {loginProgressStage === 'success'
                ? 'Student logins are ready'
                : loginProgressStage === 'error'
                  ? 'Student login process needs attention'
                  : 'Preparing student logins'}
            </DialogTitle>
            <DialogDescription>
              {loginProgressStage === 'success'
                ? 'The credentials were downloaded and the private Supabase file was deleted.'
                : loginProgressStage === 'error'
                  ? loginProgressError
                  : `Securely processing ${loginProgressCount} student${loginProgressCount === 1 ? '' : 's'}. Please keep this window open.`}
            </DialogDescription>
          </DialogHeader>

          <Progress
            value={loginProgressStage === 'creating' ? 35 : loginProgressStage === 'downloading' ? 75 : 100}
            className={loginProgressStage === 'error' ? '[&>div]:bg-destructive' : ''}
          />

          <div className="space-y-2 rounded-lg border p-3">
            <StudentLoginProgressStep
              label={loginExportMode === 'reissue' ? 'Generate new temporary passwords' : 'Create secure login accounts'}
              status={loginProgressStage === 'creating' ? 'active' : loginProgressResult ? 'complete' : loginProgressStage === 'error' ? 'error' : 'pending'}
            />
            <StudentLoginProgressStep
              label="Prepare private credentials file"
              status={loginProgressStage === 'creating' ? 'pending' : loginProgressResult ? 'complete' : loginProgressStage === 'error' ? 'error' : 'pending'}
            />
            <StudentLoginProgressStep
              label="Download once and delete from storage"
              status={loginProgressStage === 'downloading' ? 'active' : loginProgressStage === 'success' ? 'complete' : loginProgressStage === 'error' && loginProgressResult ? 'error' : 'pending'}
            />
          </div>

          {loginProgressResult && (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-md bg-emerald-50 p-2 dark:bg-emerald-950/30">
                <p className="text-lg font-semibold text-emerald-700 dark:text-emerald-400">{loginProgressResult.created}</p>
                <p className="text-xs text-muted-foreground">{loginExportMode === 'reissue' ? 'Prepared' : 'Created'}</p>
              </div>
              <div className="rounded-md bg-muted p-2">
                <p className="text-lg font-semibold">{loginProgressResult.skipped}</p>
                <p className="text-xs text-muted-foreground">Skipped</p>
              </div>
              <div className="rounded-md bg-red-50 p-2 dark:bg-red-950/30">
                <p className="text-lg font-semibold text-red-700 dark:text-red-400">{loginProgressResult.failed}</p>
                <p className="text-xs text-muted-foreground">Failed</p>
              </div>
            </div>
          )}

          {Boolean(loginProgressResult?.failures.length) && <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-destructive">
            {loginProgressResult?.failures.map(failure => <li key={failure.student_id}>{failure.name}: {failure.error}</li>)}
          </ul>}

          <DialogFooter>
            {loginProgressStage === 'error' && pendingLoginExport && (
              <Button onClick={() => void createStudentLogins()} disabled={creatingStudentLogins}>
                <Download className="mr-2 h-4 w-4" /> Retry credentials download
              </Button>
            )}
            {(loginProgressStage === 'success' || (loginProgressStage === 'error' && !pendingLoginExport)) && (
              <Button variant={loginProgressStage === 'success' ? 'default' : 'outline'} onClick={() => setLoginProgressOpen(false)}>
                Close
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {isFullAdmin && <BulkStudentUpdateDialog
        open={bulkUpdateOpen}
        onOpenChange={setBulkUpdateOpen}
        students={filtered}
        classes={classes ?? []}
        scopeLabel={studentListTitle || 'current student list'}
        onComplete={async () => {
          await queryClient.invalidateQueries({ queryKey: [STUDENTS_KEY] })
          await queryClient.invalidateQueries({ queryKey: [ADMIN_DASHBOARD_KEY] })
        }}
      />}

      <section aria-label="Student filters" className="mb-3 sm:mb-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <StudentSearchInput value={search} onChange={setSearch} className="sm:max-w-sm" />
            <Select value={studentStatusFilter} onValueChange={setStudentStatusFilter}>
              <SelectTrigger className="w-full sm:w-44" aria-label="Filter student status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="current">Current students</SelectItem>
                <SelectItem value="graduated">Graduated students</SelectItem>
                <SelectItem value="all">All students</SelectItem>
              </SelectContent>
            </Select>
            <Select value={academicSessionFilter} onValueChange={value => {
              setAcademicSessionFilter(value)
              setClassFilter('all')
              setSelectedStudentIds([])
            }}>
              <SelectTrigger className="w-full sm:w-56" aria-label="Filter students by academic session">
                <SelectValue placeholder="All academic sessions" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All academic sessions</SelectItem>
                {academicSessions.map(academicSession => (
                  <SelectItem key={academicSession.id} value={academicSession.id}>
                    {academicSession.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={classFilter} onValueChange={setClassFilter}>
              <SelectTrigger className="w-full sm:w-56" aria-label="Filter students by class">
                <SelectValue placeholder="All classes" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All classes</SelectItem>
                {academicSessionFilter === 'all' && <SelectItem value="unassigned">No class assigned</SelectItem>}
                {classes?.filter(cls => academicSessionFilter === 'all' || cls.academic_year_id === academicSessionFilter).map(currentClass => (
                  <SelectItem key={currentClass.id} value={currentClass.id}>
                    {currentClass.name} ({currentClass.grade}-{currentClass.section})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
      </section>

      {isFullAdmin && <>
        <PendingGraduations onResume={job => { setGraduationJob(job); setGraduationOpen(true) }} />
        <GraduationDialog open={graduationOpen} onOpenChange={setGraduationOpen}
          studentIds={selectedStudentIds} initialJob={graduationJob}
          eligible={selectedStudentIds.every(id => students?.some(student => student.id === id && student.is_active && !student.graduated_on && student.classes?.grade === '12'))}
          onComplete={() => setSelectedStudentIds([])} />
      </>}

      {canWriteStudents && selectedStudentIds.length > 0 && <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 bg-muted px-3 py-2 text-xs">
        <span>{selectedStudentIds.length} students selected.</span>
        {allPageSelected && filtered.some(student => !selectedStudentIds.includes(student.id)) &&
          <button type="button" className="font-medium text-primary underline underline-offset-2"
            onClick={() => setSelectedStudentIds(filtered.map(student => student.id))}>Select all {filtered.length} matching students</button>}
        <button type="button" className="text-muted-foreground underline underline-offset-2" onClick={() => setSelectedStudentIds([])}>Clear selection</button>
      </div>}

      <Card className="gap-0 overflow-hidden rounded-none py-0">
        {filtered.length === 0 ? (
          <EmptyState
            title="No students found"
            description={search || classFilter !== 'all' || academicSessionFilter !== 'all'
              ? 'Try changing the search, academic session, or class filter.'
              : 'Students will appear here when synchronized.'}
          />
        ) : (
          <Table>
  <TableHeader>
    <TableRow>
      {canWriteStudents && (
        <TableHead className="w-8 px-2 sm:w-10 sm:px-3">
          <Checkbox
            checked={allPageSelected ? true : somePageSelected ? 'indeterminate' : false}
            onCheckedChange={checked =>
              setSelectedStudentIds(current => checked === true
                ? [...new Set([...current, ...pageStudents.map(student => student.id)])]
                : current.filter(id => !pageStudents.some(student => student.id === id)))
            }
            aria-label="Select all students on this page"
          />
        </TableHead>
      )}

      <TableHead className="px-2 text-xs sm:px-3 sm:text-sm">
        Name
      </TableHead>

      <TableHead className="px-2 text-xs sm:px-3 sm:text-sm">
        Roll No.
      </TableHead>

      <TableHead className="px-2 text-xs sm:px-3 sm:text-sm">
        Class
      </TableHead>

      <TableHead className="px-2 text-xs sm:px-3 sm:text-sm">
        Guardian Phone
      </TableHead>

      <TableHead className="px-2 text-xs sm:px-3 sm:text-sm">
        Status
      </TableHead>

      <TableHead className="px-2 text-xs sm:px-3 sm:text-sm">
        Profile
      </TableHead>

      <TableHead className="px-2 text-right text-xs sm:px-3 sm:text-sm">
        Actions
      </TableHead>
    </TableRow>
  </TableHeader>

  <TableBody>
    {pageStudents.map((student, i) => (
      <motion.tr
        key={student.id}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: i * 0.02 }}
        className="border-b transition-colors hover:bg-muted/50"
      >
        {canWriteStudents && (
          <TableCell className="px-2 py-1.5 sm:px-3 sm:py-2">
            <Checkbox
              checked={selectedStudentIds.includes(student.id)}
              onCheckedChange={checked =>
                toggleStudent(student.id, checked === true)
              }
              aria-label={`Select ${student.first_name} ${student.last_name}`}
            />
          </TableCell>
        )}

        {/* Name */}
        <TableCell className="px-2 py-1.5 sm:px-3 sm:py-2">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            <Avatar className="h-6 w-6 sm:h-8 sm:w-8">
              {student.photo_url?.trim() && <AvatarImage
                src={student.photo_url}
                alt={`${student.first_name} ${student.last_name}'s profile`}
                className="object-cover"
              />}
              <AvatarFallback className="bg-transparent">
                <UserCircle className="h-6 w-6 text-muted-foreground sm:h-8 sm:w-8" aria-hidden="true" />
              </AvatarFallback>
            </Avatar>

            <div className="min-w-0">
              <p className="max-w-[110px] truncate text-xs font-medium sm:max-w-none sm:text-sm">
                {student.first_name} {student.last_name}
              </p>
            </div>
          </div>
        </TableCell>

        {/* Roll */}
        <TableCell className="px-2 py-1.5 text-xs sm:px-3 sm:py-2 sm:text-sm">
          {student.roll_number ?? '—'}
        </TableCell>

        {/* Class */}
        <TableCell className="px-2 py-1.5 sm:px-3 sm:py-2">
          {student.classes ? (
            <span className="block max-w-[80px] truncate text-[10px] sm:max-w-none sm:text-sm">
              {student.classes.name}
            </span>
          ) : (
            <span className="text-[10px] text-muted-foreground sm:text-sm">
              —
            </span>
          )}
          <span className="block text-[10px] text-muted-foreground">
            {student.class_group === 'business' ? 'Business Studies' : student.class_group === 'science' ? 'Science' : 'Humanities'}
          </span>
        </TableCell>

        {/* Guardian Phone */}
        <TableCell className="px-2 py-1.5 sm:px-3 sm:py-2">
          <p className="max-w-[85px] truncate text-[10px] text-muted-foreground sm:max-w-none sm:text-xs">
            {student.guardian_phone ?? '—'}
          </p>
        </TableCell>

        {/* Status */}
        <TableCell className="px-2 py-1.5 sm:px-3 sm:py-2">
          <Badge
            variant={student.is_active ? 'default' : 'secondary'}
            className="px-1.5 py-0.5 text-[9px] sm:px-2 sm:py-0.5 sm:text-xs"
          >
            {student.graduated_on ? 'Graduated' : student.is_active ? 'Active' : 'Inactive'}
          </Badge>
        </TableCell>

        <TableCell className="px-2 py-1.5 sm:px-3 sm:py-2">
          <StudentProfileStatus student={student} />
        </TableCell>

        {/* Actions */}
        <TableCell className="px-1 py-1.5 text-right sm:px-3 sm:py-2">
          {canReadStudents && <Button variant="ghost" size="icon-sm" onClick={() => openEdit(student)}
            aria-label={`Student details for ${student.first_name} ${student.last_name}`} title="Student details">
            <UserRound className="h-4 w-4" />
          </Button>}
        </TableCell>
      </motion.tr>
    ))}
  </TableBody>
</Table>
        )}
        {filtered.length > 0 && (
          <nav aria-label="Student pagination" className="flex flex-col gap-3 border-t px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <p className="text-sm text-muted-foreground" aria-live="polite">
              Showing {pageStart + 1}–{Math.min(pageStart + pageSize, filtered.length)} of {filtered.length} students
              {selectedStudentIds.length > 0 && <span> · {selectedStudentIds.length} selected</span>}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">Rows per page</span>
              <Select value={String(pageSize)} onValueChange={value => {
                setPageSize(Number(value))
                setPage(1)
              }}>
                <SelectTrigger className="w-20" aria-label="Students per page">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[10, 25, 50, 100].map(size => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}
                </SelectContent>
              </Select>
              <span className="px-1 text-sm text-muted-foreground">Page {currentPage} of {totalPages}</span>
              <Button variant="outline" size="sm" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}>
                Next
              </Button>
            </div>
          </nav>
        )}
      </Card>

      {selectedClassDetails && filtered.length > 0 && (
        <div className="student-report-print" aria-hidden="true">
          <header className="print-report-header">
            <div>
              <h1>{studentListTitle}</h1>
              <p>Student List</p>
            </div>
            <dl>
              <dt>Students</dt>
              <dd>{filtered.length}</dd>
              <dt>Generated</dt>
              <dd>{format(new Date(), 'dd MMM yyyy, hh:mm a')}</dd>
            </dl>
          </header>

          <section className="print-summary-section">
            <table className="print-summary-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Roll</th>
                  <th>Parent's Number</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(student => (
                  <tr key={student.id}>
                    <td>{student.first_name} {student.last_name}</td>
                    <td>{student.roll_number ?? '-'}</td>
                    <td>{student.guardian_phone ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <ResultSignatures />
        </div>
      )}

      <Dialog open={syncSummary !== null} onOpenChange={open => { if (!open) setSyncSummary(null) }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>ZKTeco Sync Complete</DialogTitle>
            <DialogDescription>
              {syncSummary?.received === 0
                ? 'No new ZKTeco users found.'
                : 'Each device user was processed and acknowledged individually.'}
            </DialogDescription>
          </DialogHeader>
          {syncSummary && syncSummary.received > 0 && (
            <div className="space-y-3 py-2">
              <div className="grid grid-cols-2 gap-2 text-sm">
                <SyncSummaryItem label="Users received" value={syncSummary.received} />
                <SyncSummaryItem label="Users created" value={syncSummary.created} />
                <SyncSummaryItem label="Already existed" value={syncSummary.alreadyExisted} />
                <SyncSummaryItem label="Creation failed" value={syncSummary.failed} />
                <SyncSummaryItem label="Acknowledged" value={syncSummary.acknowledged} />
                <SyncSummaryItem label="Remaining pending" value={syncSummary.remainingPending} />
              </div>
              {syncSummary.acknowledgementFailed > 0 && (
                <p className="text-sm text-destructive">
                  {syncSummary.acknowledgementFailed} saved user{syncSummary.acknowledgementFailed === 1 ? ' was' : 's were'} not acknowledged and can be retried.
                </p>
              )}
              {syncSummary.errors.length > 0 && (
                <div className="max-h-32 overflow-y-auto rounded-md border bg-muted/30 p-3">
                  {syncSummary.errors.map((message, index) => (
                    <p key={`${message}-${index}`} className="text-xs text-muted-foreground">{message}</p>
                  ))}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setSyncSummary(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={assignmentOpen} onOpenChange={setAssignmentOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Assign students to class</DialogTitle>
            <DialogDescription>
              Assign {selectedStudentIds.length} selected student{selectedStudentIds.length === 1 ? '' : 's'} to one class. Enrollment history will be updated automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Target class</Label>
              <Select value={assignmentClassId} onValueChange={selectAssignmentTarget}>
                <SelectTrigger><SelectValue placeholder="Select class" /></SelectTrigger>
                <SelectContent>
                  {classes?.filter(cls => cls.is_active && cls.academic_year_id).map(cls => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.name} ({cls.grade}-{cls.section}) · {cls.academic_years?.name ?? 'Academic year'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Assignment date</Label>
              <DatePickerInput
                value={assignmentDate}
                onChange={setAssignmentDate}
                min={classes?.find(cls => cls.id === assignmentClassId)?.academic_years?.start_date}
                max={classes?.find(cls => cls.id === assignmentClassId)?.academic_years?.end_date}
                disabled={!assignmentClassId}
              />
              <p className="text-xs text-muted-foreground">The date must fall within the target class's academic session.</p>
            </div>
            <p className="text-xs text-muted-foreground">
              Subject choices are preserved when the group stays the same. Choices from a different group are cleared and must be assigned again.
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAssignmentOpen(false)}>Cancel</Button>
            <Button type="button" disabled={!assignmentClassId || !assignmentDate || assignStudents.isPending} onClick={submitAssignment}>
              {assignStudents.isPending ? 'Assigning...' : 'Confirm assignment'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={promotionOpen} onOpenChange={setPromotionOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Promote students</DialogTitle>
            <DialogDescription>
              Move {selectedStudentIds.length} selected student{selectedStudentIds.length === 1 ? '' : 's'} to the next class. Their cohort session is preserved when the target class belongs to the same session.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>Target class</Label>
              <Select value={targetClassId} onValueChange={selectPromotionTarget}>
                <SelectTrigger><SelectValue placeholder="Select next class" /></SelectTrigger>
                <SelectContent>
                  {classes?.filter(cls => cls.is_active && cls.academic_year_id).map(cls => (
                    <SelectItem key={cls.id} value={cls.id}>
                      {cls.name} ({cls.grade}-{cls.section}) · {cls.academic_years?.name ?? 'Academic year'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Effective date</Label>
              <DatePickerInput
                value={promotionDate}
                onChange={setPromotionDate}
                min={classes?.find(cls => cls.id === targetClassId)?.academic_years?.start_date}
                max={classes?.find(cls => cls.id === targetClassId)?.academic_years?.end_date}
                disabled={!targetClassId}
              />
              <p className="text-xs text-muted-foreground">The date must fall within the target class's academic year.</p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPromotionOpen(false)}>Cancel</Button>
            <Button
              type="button"
              disabled={!targetClassId || !promotionDate || promoteStudents.isPending}
              onClick={submitPromotion}
            >
              {promoteStudents.isPending ? 'Promoting...' : 'Confirm promotion'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Student details: data for additional tabs is loaded only while open. */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="flex h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:h-[85dvh] sm:max-w-4xl">
          <DialogHeader className="shrink-0 border-b px-4 py-4 pr-12 text-left sm:px-6">
            <div className="flex min-w-0 items-center gap-3">
              <Avatar className="h-11 w-11 shrink-0"><AvatarImage src={editing?.photo_url ?? undefined} alt="" />
                <AvatarFallback><UserRound className="h-5 w-5" /></AvatarFallback></Avatar>
              <div className="min-w-0"><DialogTitle className="truncate">{editing ? `${editing.first_name} ${editing.last_name}` : 'Student details'}</DialogTitle>
                <DialogDescription className="mt-1 truncate">{editing?.admission_number} · {editing?.classes?.name ?? 'No class assigned'}</DialogDescription></div>
            </div>
          </DialogHeader>
          {editing && canReadStudents && <Tabs value={detailsTab} onValueChange={setDetailsTab} className="min-h-0 flex-1 gap-0">
            <TabsList variant="line" aria-label="Student details" className="grid h-auto! w-full shrink-0 grid-cols-3 gap-0 border-b px-2 sm:flex sm:h-10! sm:justify-start sm:px-5 [&_button]:h-8 [&_button]:min-w-0 [&_button]:rounded-none [&_button]:px-1.5 [&_button]:text-xs [&_button]:after:bottom-0 sm:[&_button]:h-full sm:[&_button]:flex-none sm:[&_button]:px-4 sm:[&_button]:text-sm">
              <TabsTrigger value="info">Overview</TabsTrigger>
              {canWriteStudents && <TabsTrigger value="edit">Edit info</TabsTrigger>}
              {canReadReports && <TabsTrigger value="attendance" className="whitespace-normal leading-tight">Attendance &amp; fines</TabsTrigger>}
              {canReadResults && <TabsTrigger value="results">Results</TabsTrigger>}
              {isFullAdmin && <TabsTrigger value="account">Account</TabsTrigger>}
            </TabsList>
            <TabsContent value="info" className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
              {detailsTab === 'info' && <StudentInformation student={editing} courseOptions={courseOptions} />}
            </TabsContent>
            {canReadReports && <TabsContent value="attendance" className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
              {detailsTab === 'attendance' && <StudentAttendanceReport key={editing.id} student={editing} />}
            </TabsContent>}
            {canReadResults && <TabsContent value="results" className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
              {detailsTab === 'results' && <StudentResultDetails key={editing.id} student={editing} />}
            </TabsContent>}
            {isFullAdmin && <TabsContent value="account" className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-6">
              <div className="divide-y">
                {isFullAdmin && <section className="flex flex-col items-start gap-3 pb-5 sm:flex-row sm:items-center sm:justify-between">
                  <div><h3 className="text-sm font-semibold">Student login</h3>
                    <p className="mt-1 text-xs text-muted-foreground">{editing.profile_id ? 'View login details or reset the password.' : 'Create login access for this student.'}</p></div>
                  <Button variant="outline" className="shrink-0" onClick={() => setAccountStudent(editing)}>
                    <KeyRound className="mr-2 h-4 w-4" />{editing.profile_id ? 'Manage student login' : 'Set Up Student Login'}
                  </Button>
                </section>}
                {isFullAdmin && <section className="flex flex-col items-start gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
                  <div><h3 className="text-sm font-semibold">Delete student</h3>
                    <p className="mt-1 text-xs text-muted-foreground">Permanently remove this student record. This cannot be undone.</p></div>
                  <Button variant="outline" className="shrink-0 text-destructive hover:text-destructive" onClick={() => setDeleteId(editing.id)}>
                    <Trash2 className="mr-2 h-4 w-4" />Delete student
                  </Button>
                </section>}
              </div>
            </TabsContent>}
            {canWriteStudents && <TabsContent value="edit" className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          <form onSubmit={handleSubmit(onSubmit)} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6">
            <div className="grid grid-cols-1 gap-4 py-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-2">
                <Label>First Name *</Label>
                <Input {...register('first_name')} aria-invalid={!!errors.first_name} />
                {errors.first_name && <p className="text-xs text-destructive">{errors.first_name.message}</p>}
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Last Name *</Label>
                <Input {...register('last_name')} aria-invalid={!!errors.last_name} />
                {errors.last_name && <p className="text-xs text-destructive">{errors.last_name.message}</p>}
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Admission Number *</Label>
                <Input {...register('admission_number')} aria-invalid={!!errors.admission_number} />
                {errors.admission_number && <p className="text-xs text-destructive">{errors.admission_number.message}</p>}
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Class</Label>
                <Select value={classId} onValueChange={v => {
                  setValue('class_id', v)
                  const nextGroup = classes?.find(c => c.id === v)?.class_group
                  if (nextGroup && nextGroup !== classGroup) {
                    setValue('class_group', nextGroup)
                    setValue('fourth_subject_id', '')
                    setValue('optional_subject_2_id', '')
                    setValue('group_elective_option_id', '')
                    setValue('group_fourth_option_id', '')
                    setValue('humanities_main_option_1_id', '')
                    setValue('humanities_main_option_2_id', '')
                    setValue('humanities_main_option_3_id', '')
                    setValue('humanities_fourth_option_id', '')
                  }
                }}>
                  <SelectTrigger className="h-10 w-full min-w-0 [&>span:first-child]:truncate"><SelectValue placeholder="Select class" /></SelectTrigger>
                  <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
                    {classes?.map(c => (
                      <SelectItem className="whitespace-normal break-words" key={c.id} value={c.id}>{c.name} ({c.grade}-{c.section})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Group *</Label>
                <Select
                  value={classGroup}
                  disabled={Boolean(classId)}
                  onValueChange={value => {
                    setValue('class_group', value as ClassGroup, { shouldValidate: true })
                    setValue('fourth_subject_id', '')
                    setValue('optional_subject_2_id', '')
                    setValue('group_elective_option_id', '')
                    setValue('group_fourth_option_id', '')
                    setValue('humanities_main_option_1_id', '')
                    setValue('humanities_main_option_2_id', '')
                    setValue('humanities_main_option_3_id', '')
                    setValue('humanities_fourth_option_id', '')
                  }}
                >
                  <SelectTrigger className="h-10 w-full min-w-0 [&>span:first-child]:truncate" aria-invalid={!!errors.class_group}><SelectValue placeholder="Select group" /></SelectTrigger>
                  <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
                    <SelectItem className="whitespace-normal break-words" value="science">Science</SelectItem>
                    <SelectItem className="whitespace-normal break-words" value="humanities">Humanities</SelectItem>
                    <SelectItem className="whitespace-normal break-words" value="business">Business Studies</SelectItem>
                  </SelectContent>
                </Select>
                {classId && <p className="text-xs text-muted-foreground"></p>}
                {errors.class_group && <p className="text-xs text-destructive">{errors.class_group.message}</p>}
              </div>
              {classGroup === 'humanities' ? (
                <div className="col-span-full min-w-0 space-y-4">
                  <div>
                    <p className="text-sm font-medium">Humanities subject choices</p>
                    <p className="text-xs text-muted-foreground">Optional for admins. Students must choose three different electives and a fourth subject in their profile. Bangla, English and ICT are compulsory; both papers follow each chosen course.</p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {(['humanities_main_option_1_id', 'humanities_main_option_2_id', 'humanities_main_option_3_id', 'group_fourth_option_id'] as const).map((field, index) => {
                      const current = index === 3 ? groupFourthOptionId : humanitiesElectiveIds[index]
                      const selectedIds = [...humanitiesElectiveIds, groupFourthOptionId]
                      const available = (index === 3 ? groupFourthOptions : groupElectiveOptions)
                        .filter(option => option.id === current || !selectedIds.includes(option.id))
                      return (
                        <div key={field} className="min-w-0 space-y-2">
                          <Label>{index === 3 ? 'Fourth subject' : `Elective subject ${index + 1}`} (optional)</Label>
                          <Select value={current || ''} onValueChange={value => setValue(field, value, { shouldValidate: true })}>
                            <SelectTrigger className="h-10 w-full min-w-0 [&>span:first-child]:truncate" aria-invalid={!!errors[field]}><SelectValue placeholder="Select subject" /></SelectTrigger>
                            <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">{available.map(option => <SelectItem className="whitespace-normal break-words" key={option.id} value={option.id}>{option.name}</SelectItem>)}</SelectContent>
                          </Select>
                          {errors[field] && <p className="text-xs text-destructive">{errors[field]?.message}</p>}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : classGroup !== 'science' ? (
                <div className="col-span-full min-w-0 space-y-4">
                  <div>
                    <p className="text-sm font-medium">Group subject choices</p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {([
                      ['group_elective_option_id', 'Elective subject', groupElectiveOptionId],
                      ['group_fourth_option_id', 'Fourth / optional subject', groupFourthOptionId],
                    ] as const).map(([field, label, current]) => {
                      const available = field === 'group_elective_option_id'
                        ? groupElectiveOptions.filter(option => option.id !== groupFourthOptionId)
                        : groupFourthOptions.filter(option => option.id !== groupElectiveOptionId)
                      return (
                        <div key={field} className="min-w-0 space-y-2">
                          <Label>{label} (optional)</Label>
                          <Select value={current || ''} onValueChange={value => setValue(field, value, { shouldValidate: true })}>
                            <SelectTrigger className="h-10 w-full min-w-0 [&>span:first-child]:truncate" aria-invalid={!!errors[field]}><SelectValue placeholder="Select subject" /></SelectTrigger>
                            <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">{available.map(option => <SelectItem className="whitespace-normal break-words" key={option.id} value={option.id}>{option.name}</SelectItem>)}</SelectContent>
                          </Select>
                          {errors[field] && <p className="text-xs text-destructive">{errors[field]?.message}</p>}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <div className="col-span-full min-w-0 space-y-2">
                  <Label>Fourth subject (optional for admins)</Label>
                  <Select value={groupFourthOptionId || ''} onValueChange={value => setValue('group_fourth_option_id', value, { shouldValidate: true })}>
                    <SelectTrigger className="h-10 w-full min-w-0 [&>span:first-child]:truncate" aria-invalid={!!errors.group_fourth_option_id}><SelectValue placeholder="Select subject" /></SelectTrigger>
                    <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
                      {groupFourthOptions.filter(option => option.id !== groupElectiveOptionId).map(option => <SelectItem className="whitespace-normal break-words" key={option.id} value={option.id}>{option.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">Students must choose their fourth subject in their profile. Both papers follow the choice; the other Science course remains a main subject.</p>
                  {groupFourthOptions.length === 0 && <p className="text-xs text-destructive">No fourth-subject options are configured for this group.</p>}
                  {errors.group_fourth_option_id && <p className="text-xs text-destructive">{errors.group_fourth_option_id.message}</p>}
                </div>
              )}
              <div className="min-w-0 space-y-2">
                <Label>Roll Number</Label>
                <Input type="number" {...register('roll_number', { valueAsNumber: true })} />
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Biometric ID</Label>
                <Input {...register('biometric_id')} placeholder="ZKTeco device ID" />
              </div>
              <div className="min-w-0 space-y-2">
                <Label>Guardian Phone</Label>
                <Input
                  type="tel"
                  inputMode="tel"
                  placeholder="01XXXXXXXXX"
                  {...register('guardian_phone')}
                  aria-invalid={!!errors.guardian_phone}
                />
                {guardianPhone && (
                  <p className={`flex items-center gap-1.5 text-xs ${errors.guardian_phone ? 'text-destructive' : 'text-emerald-600 dark:text-emerald-400'}`} aria-live="polite">
                    {errors.guardian_phone ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
                    {errors.guardian_phone?.message ?? 'Valid Bangladesh mobile number'}
                  </p>
                )}
              </div>
            </div>
            {isFullAdmin && (
              <div className="space-y-4 border-t py-4">
                <div>
                  <h3 className="text-sm font-semibold">Personal profile</h3>
                  <p className="mt-1 text-xs text-muted-foreground">Optional family details and identity documents.</p>
                </div>
                {editing && (
                  <>
                    <ProfileUploads
                      showPhotoPreview
                      student={editing}
                      userId={editing.profile_id ?? editing.id}
                      refreshProfile={() => refreshEditingStudent(editing.id)}
                    />
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="min-w-0 space-y-2">
                        <Label>Father's Name <span className="font-normal text-muted-foreground">(optional)</span></Label>
                        <Input {...register('father_name')} aria-invalid={!!errors.father_name} />
                        {errors.father_name && <p className="text-xs text-destructive">{errors.father_name.message}</p>}
                      </div>
                      <div className="min-w-0 space-y-2">
                        <Label>Mother's Name <span className="font-normal text-muted-foreground">(optional)</span></Label>
                        <Input {...register('mother_name')} aria-invalid={!!errors.mother_name} />
                        {errors.mother_name && <p className="text-xs text-destructive">{errors.mother_name.message}</p>}
                      </div>
                      <div className="min-w-0 space-y-2">
                        <Label>Blood Group <span className="font-normal text-muted-foreground">(optional)</span></Label>
                        <Select
                          value={bloodGroup || 'not-specified'}
                          onValueChange={value => setValue('blood_group', value === 'not-specified' ? '' : value as BloodGroup, { shouldValidate: true })}
                        >
                          <SelectTrigger className="h-10 w-full min-w-0 [&>span:first-child]:truncate" aria-invalid={!!errors.blood_group}><SelectValue placeholder="Select blood group" /></SelectTrigger>
                          <SelectContent position="popper" className="max-w-[calc(100vw-2rem)]">
                            <SelectItem className="whitespace-normal break-words" value="not-specified">Not specified</SelectItem>
                            {BLOOD_GROUPS.map(group => <SelectItem className="whitespace-normal break-words" key={group} value={group}>{group}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        {errors.blood_group && <p className="text-xs text-destructive">{errors.blood_group.message}</p>}
                      </div>
                      <div className="min-w-0 space-y-2">
                        <Label>Secondary Mobile Number <span className="font-normal text-muted-foreground">(optional)</span></Label>
                        <Input type="tel" inputMode="tel" placeholder="01XXXXXXXXX" {...register('secondary_phone')} aria-invalid={!!errors.secondary_phone} />
                        {secondaryPhone && (
                          <p className={`flex items-center gap-1.5 text-xs ${errors.secondary_phone ? 'text-destructive' : 'text-emerald-600 dark:text-emerald-400'}`} aria-live="polite">
                            {errors.secondary_phone ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
                            {errors.secondary_phone?.message ?? 'Valid Bangladesh mobile number'}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="min-w-0 space-y-2 sm:col-span-2">
                        <Label htmlFor="edit-student-phone">Student phone</Label>
                        <Input id="edit-student-phone" type="tel" inputMode="tel" placeholder="01XXXXXXXXX" {...register('student_phone')} aria-invalid={!!errors.student_phone} />
                        {errors.student_phone && <p className="text-xs text-destructive">{errors.student_phone.message}</p>}
                      </div>
                      {(['present_address', 'permanent_address'] as const).map(field => <div key={field} className="min-w-0 space-y-2 sm:col-span-2">
                        <Label htmlFor={`edit-${field}`}>{field === 'present_address' ? 'Present address' : 'Permanent address'}</Label>
                        <Textarea id={`edit-${field}`} rows={2} maxLength={1000} {...register(field)} aria-invalid={!!errors[field]} />
                        {errors[field] && <p className="text-xs text-destructive">{errors[field]?.message}</p>}
                      </div>)}
                      <p className="text-xs text-muted-foreground sm:col-span-2">Students must add a valid phone number and both addresses to complete their profile.</p>
                    </div>
                    <StudentProfileReview key={editing.id} student={editing} onRemoved={async fields => {
                      for (const field of fields) {
                        if (field === 'subjects') {
                          for (const subjectField of SUBJECT_REVIEW_FIELDS) setValue(subjectField, '', { shouldDirty: true, shouldValidate: true })
                        } else if (field !== 'photo_url' && field !== 'birth_certificate_path') {
                          setValue(field, '', { shouldDirty: true, shouldValidate: true })
                        }
                      }
                      await refreshEditingStudent(editing.id)
                    }} />
                  </>
                )}
              </div>
            )}
            </div>
            <DialogFooter className="shrink-0 flex-row border-t px-4 py-3 sm:px-6">
              <Button className="h-10 flex-1 sm:flex-none" type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button className="h-10 flex-1 sm:flex-none" type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Saving...' : 'Update'}
              </Button>
            </DialogFooter>
          </form>
            </TabsContent>}
          </Tabs>}
        </DialogContent>
      </Dialog>

      {/* Delete Confirm */}
      <AlertDialog open={isFullAdmin && !!deleteId} onOpenChange={() => setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Student</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the student record. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (deleteId && isFullAdmin) deleteStudent.mutate(deleteId, { onSuccess: () => {
                  setDialogOpen(false)
                  setEditing(null)
                } })
                setDeleteId(null)
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Create Student Account Dialog */}
      <Dialog open={isFullAdmin && !!accountStudent} onOpenChange={() => setAccountStudent(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Set Up Student Login</DialogTitle>
            <DialogDescription>
              Create, view, and share login access for {accountStudent?.first_name} {accountStudent?.last_name}.
            </DialogDescription>
          </DialogHeader>
          <StudentAccountForm
            student={accountStudent}
            session={session}
            creating={creatingAccount}
            setCreating={setCreatingAccount}
            onClose={() => setAccountStudent(null)}
          />
        </DialogContent>
      </Dialog>

    </div>
  )
}

function StudentsPageSkeleton() {
  return (
    <div className="min-w-0" role="status" aria-label="Loading students" aria-busy="true">
      <PageHeader
        title="Students"
        description="Loading enrolled students..."
        action={(
          <div className="flex gap-2">
            <Skeleton className="h-9 w-32" />
            <Skeleton className="h-9 w-24" />
            <Skeleton className="hidden h-9 w-24 sm:block" />
          </div>
        )}
      />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <Skeleton className="h-10 flex-1 sm:max-w-sm" />
        <Skeleton className="h-10 w-full sm:w-56" />
        <Skeleton className="h-10 w-full sm:w-52" />
      </div>

      <div className="overflow-hidden border">
        <div className="grid grid-cols-[2rem_minmax(10rem,1.5fr)_minmax(7rem,.7fr)_minmax(8rem,.8fr)] items-center gap-3 border-b bg-muted/30 px-3 py-3">
          <Skeleton className="h-4 w-4" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-20" />
        </div>
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="grid min-h-16 grid-cols-[2rem_minmax(10rem,1.5fr)_minmax(7rem,.7fr)_minmax(8rem,.8fr)] items-center gap-3 border-b px-3 last:border-b-0">
            <Skeleton className="h-4 w-4" />
            <div className="space-y-2">
              <Skeleton className="h-3 w-36 max-w-full" />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-7 w-20 rounded-full" />
          </div>
        ))}
      </div>
      <span className="sr-only">Loading student roster</span>
    </div>
  )
}

function StudentLoginProgressStep({
  label,
  status,
}: {
  label: string
  status: 'pending' | 'active' | 'complete' | 'error'
}) {
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
        status === 'complete'
          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400'
          : status === 'active'
            ? 'bg-primary/10 text-primary'
            : status === 'error'
              ? 'bg-destructive/10 text-destructive'
              : 'bg-muted text-muted-foreground'
      }`}>
        {status === 'complete'
          ? <Check className="h-4 w-4" />
          : status === 'active'
            ? <Loader2 className="h-4 w-4 animate-spin" />
            : status === 'error'
              ? <AlertCircle className="h-4 w-4" />
              : <span className="h-2 w-2 rounded-full bg-current opacity-50" />}
      </span>
      <span className={status === 'pending' ? 'text-muted-foreground' : 'font-medium'}>{label}</span>
    </div>
  )
}

function SyncSummaryItem({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  )
}


function StudentAccountForm({ student, session, creating, setCreating, onClose }: {
  student: StudentWithClass | null
  session: { access_token: string } | null
  creating: boolean
  setCreating: (v: boolean) => void
  onClose: () => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [accountExists, setAccountExists] = useState(false)
  const [passwordReady, setPasswordReady] = useState(false)
  const [loadingAccount, setLoadingAccount] = useState(false)
  const queryClient = useQueryClient()

  const makeEmail = (currentStudent: StudentWithClass) => {
    const domain = (import.meta.env.VITE_STUDENT_LOGIN_DOMAIN || 'nmdc.edu').trim()
    const localPart = currentStudent.admission_number.toLowerCase().replace(/[^a-z0-9._-]/g, '')
    return `${localPart || currentStudent.id.slice(0, 8)}@${domain}`
  }

  const makePassword = () => {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
    const lower = 'abcdefghijkmnopqrstuvwxyz'
    const numbers = '23456789'
    const symbols = '!@#$%'
    const all = upper + lower + numbers + symbols
    const random = (characters: string) => characters[crypto.getRandomValues(new Uint32Array(1))[0] % characters.length]
    const chars = [random(upper), random(lower), random(numbers), random(symbols)]
    while (chars.length < 12) chars.push(random(all))
    for (let index = chars.length - 1; index > 0; index -= 1) {
      const swapIndex = crypto.getRandomValues(new Uint32Array(1))[0] % (index + 1)
      ;[chars[index], chars[swapIndex]] = [chars[swapIndex], chars[index]]
    }
    return chars.join('')
  }

  const callAccountApi = async (body: Record<string, unknown>) => {
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-user`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(body),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Student login request failed')
    return result as { email?: string }
  }

  useEffect(() => {
    if (!student) return

    setShowPassword(false)
    setPasswordReady(false)
    setAccountExists(Boolean(student.profile_id))

    if (!student.profile_id) {
      setEmail(makeEmail(student))
      setPassword(makePassword())
      return
    }

    setEmail('')
    setPassword('')
    setLoadingAccount(true)
    callAccountApi({ action: 'get-student-login', student_id: student.id })
      .then(result => setEmail(result.email ?? ''))
      .catch(error => toast.error((error as Error).message))
      .finally(() => setLoadingAccount(false))
    // The selected student is the reset boundary for this form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student?.id])

  if (!student) return null

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(`${label} copied`)
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}`)
    }
  }

  const credentialMessage = passwordReady || !accountExists
    ? `Student login\nName: ${student.first_name} ${student.last_name}\nEmail: ${email}\nPassword: ${password}\n\nPlease change the password after signing in.`
    : `Student login\nName: ${student.first_name} ${student.last_name}\nEmail: ${email}`

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email || accountExists) return
    setCreating(true)
    try {
      const { error: linkError } = await db.rpc('link_student_account_by_email', {
        p_student_id: student.id,
        p_email: email.trim(),
      })

      if (!linkError) {
        await queryClient.invalidateQueries({ queryKey: [STUDENTS_KEY] })
        setAccountExists(true)
        setPassword('')
        setPasswordReady(false)
        toast.success('Existing student login linked successfully')
        return
      }

      if (!linkError.message.includes('No existing student login was found')) {
        throw linkError
      }

      if (!password) {
        throw new Error('No existing login was found. Enter a password to create a new account.')
      }

      await callAccountApi({
        email,
        password,
        full_name: `${student.first_name} ${student.last_name}`,
        role: 'student',
        extra: { student_id: student.id },
      })

      await queryClient.invalidateQueries({ queryKey: [STUDENTS_KEY] })
      setAccountExists(true)
      setPasswordReady(true)
      toast.success('Student account created successfully')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCreating(false)
    }
  }

  const resetPassword = async () => {
    const nextPassword = makePassword()
    setCreating(true)
    try {
      await callAccountApi({
        action: 'reset-student-password',
        student_id: student.id,
        password: nextPassword,
      })
      setPassword(nextPassword)
      setPasswordReady(true)
      setShowPassword(true)
      toast.success('A new temporary password is ready to share')
    } catch (error) {
      toast.error((error as Error).message)
    } finally {
      setCreating(false)
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="space-y-4 py-4">
        {accountExists && (
          <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-950 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <p className="text-sm font-medium">Login account active</p>
              <p className="text-xs opacity-80">
                {passwordReady ? 'Copy the credentials below before closing.' : 'The login email is retained. Generate a new temporary password whenever it needs to be shared again.'}
              </p>
            </div>
          </div>
        )}
        <div className="space-y-2">
          <Label>Email *</Label>
          <div className="flex gap-2">
            <Input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder={loadingAccount ? 'Loading login...' : 'Student login email'}
              readOnly={accountExists}
              disabled={loadingAccount}
              required
            />
            <Button type="button" variant="outline" size="icon" onClick={() => copyText(email, 'Email')} disabled={!email} title="Copy email">
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          {!accountExists && <p className="text-xs text-muted-foreground">Generated from the admission number. You can edit it before creating the account.</p>}
        </div>
        {(!accountExists || passwordReady) && <div className="space-y-2">
          <Label>{accountExists ? 'New temporary password' : 'Temporary password'}</Label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="pr-10 font-mono"
                minLength={8}
                required={!accountExists}
              />
              <Button type="button" variant="ghost" size="icon-sm" className="absolute right-1 top-1/2 -translate-y-1/2" onClick={() => setShowPassword(value => !value)} title={showPassword ? 'Hide password' : 'Show password'}>
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </Button>
            </div>
            {!accountExists && <Button type="button" variant="outline" size="icon" onClick={() => setPassword(makePassword())} title="Generate another password">
              <RefreshCw className="h-4 w-4" />
            </Button>}
            <Button type="button" variant="outline" size="icon" onClick={() => copyText(password, 'Password')} title="Copy password">
              <Copy className="h-4 w-4" />
            </Button>
          </div>
        </div>}
        {accountExists && !passwordReady && (
          <Button type="button" variant="outline" className="w-full" onClick={resetPassword} disabled={creating || loadingAccount}>
            <RefreshCw className="mr-2 h-4 w-4" />
            {creating ? 'Generating...' : 'Generate new temporary password'}
          </Button>
        )}
        {(passwordReady || !accountExists) && (
          <Button type="button" variant="secondary" className="w-full" onClick={() => copyText(credentialMessage, 'Login message')} disabled={!email || !password}>
            <Copy className="mr-2 h-4 w-4" />
            Copy login message
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          For security, passwords are not stored or displayed again. The login email stays available here, and an admin can issue a fresh temporary password at any time.
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{accountExists ? 'Done' : 'Cancel'}</Button>
        {!accountExists && <Button type="submit" disabled={creating || !email || password.length < 8}>
          {creating ? 'Creating...' : 'Create Student Login'}
        </Button>}
      </DialogFooter>
    </form>
  )
}
