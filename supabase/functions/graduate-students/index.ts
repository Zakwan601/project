import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import postgres from 'npm:postgres@3.4.7';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Client-Info, Apikey',
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function env(key: string) { const value = Deno.env.get(key); if (!value) throw new Error(`${key} is not configured`); return value; }
function response(status: number, data: unknown) { return new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } }); }
function checked<T>({ data, error }: { data: T; error: { message: string } | null }): T { if (error) throw new Error(error.message); return data; }

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { headers });
  if (request.method !== 'POST') return response(405, { error: 'Method not allowed' });
  let archive: ReturnType<typeof postgres> | undefined;
  let jobId: string | undefined;
  let leaseToken: string | undefined;
  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const authorization = request.headers.get('Authorization');
    if (!authorization) return response(401, { error: 'Authentication required' });
    const body = await request.json();
    // Permit the service key to run the storage health check only, never a graduation.
    let serviceHealthCheck = body.action === 'check' && authorization === `Bearer ${env('SUPABASE_SERVICE_ROLE_KEY')}`;
    const user = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { global: { headers: { Authorization: authorization } } });
    let actor: string | undefined;
    if (!serviceHealthCheck) {
      const { data: auth, error } = await user.auth.getUser();
      if (error || !auth.user) {
        // A rotated, valid service credential can differ from the runtime's injected credential.
        // Only service_role has SELECT permission on this private table. Read zero rows to verify it.
        if (body.action === 'check') {
          const access = await user.from('student_graduation_items').select('student_id').limit(0);
          serviceHealthCheck = !access.error;
        }
        if (!serviceHealthCheck) return response(401, { error: 'Invalid session' });
      } else {
        const profile = checked(await db.from('profiles').select('role,is_active').eq('id', auth.user.id).single());
        if (profile.role !== 'admin' || !profile.is_active) return response(403, { error: 'Only a full administrator can graduate students' });
        actor = auth.user.id;
      }
    }
    if (!['check', 'start', 'step'].includes(body.action)) return response(400, { error: 'Invalid graduation action' });

    const encodedCa = env('ARCHIVE_DATABASE_CA_BASE64').replace(/\s+/g, '');
    const lines = encodedCa.match(/.{1,64}/g);
    if (!lines) throw new Error('Archive certificate is invalid');
    archive = postgres(env('ARCHIVE_DATABASE_URL'), {
      ssl: { ca: `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----`, rejectUnauthorized: true },
      max: 1, prepare: false, connect_timeout: 15, idle_timeout: 5,
    });
    // A committed write/read/delete probe checks storage, privileges and connectivity before ANY source change.
    await archive.unsafe(`CREATE TABLE IF NOT EXISTS public.student_graduation_archive (
      job_id uuid NOT NULL, student_id uuid NOT NULL, graduation_date date NOT NULL,
      source_checksum text NOT NULL, payload jsonb NOT NULL, archived_at timestamptz NOT NULL DEFAULT now(),
      revision integer NOT NULL DEFAULT 0,
      PRIMARY KEY(job_id,student_id)
    )`);
    await archive.unsafe('ALTER TABLE public.student_graduation_archive ENABLE ROW LEVEL SECURITY');
    await archive.unsafe('REVOKE ALL ON public.student_graduation_archive FROM PUBLIC');
    const probe = crypto.randomUUID();
    await archive.unsafe("INSERT INTO public.student_graduation_archive(job_id,student_id,graduation_date,source_checksum,payload) VALUES($1,$1,current_date,'probe','{}')", [probe]);
    const read = await archive.unsafe('SELECT source_checksum FROM public.student_graduation_archive WHERE job_id=$1', [probe]);
    if (read[0]?.source_checksum !== 'probe') throw new Error('Archive write/read verification failed');
    await archive.unsafe('DELETE FROM public.student_graduation_archive WHERE job_id=$1', [probe]);
    const privileges = await archive.unsafe("SELECT has_table_privilege(current_user,'public.device_logs_archive','SELECT') AND has_table_privilege(current_user,'public.device_logs_archive','INSERT') AND has_table_privilege(current_user,'public.device_logs_archive','UPDATE') AS ready");
    if (privileges[0]?.ready !== true) throw new Error('Archive punch storage is not writable');
    if (body.action === 'check') return response(200, { ready: true });
    if (body.action === 'start') {
      if (!Array.isArray(body.studentIds) || !body.studentIds.length || body.studentIds.some((id: unknown) => typeof id !== 'string' || !uuid.test(id))) {
        return response(400, { error: 'Choose valid students' });
      }
      if (typeof body.graduationDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.graduationDate)) return response(400, { error: 'Choose a graduation date' });
      jobId = checked(await db.rpc('start_student_graduation', { p_ids: body.studentIds, p_date: body.graduationDate, p_actor: actor }));
    } else {
      if (typeof body.jobId !== 'string' || !uuid.test(body.jobId)) return response(400, { error: 'Invalid graduation job' });
      jobId = body.jobId;
      const job = checked(await db.from('student_graduation_jobs').select('*').eq('id', jobId).single());
      if (job.status === 'complete') return response(200, { job });
      leaseToken = crypto.randomUUID();
      const claimed = checked(await db.rpc('claim_student_graduation', { p_job: jobId, p_token: leaseToken }));
      if (!claimed) { leaseToken = undefined; return response(200, { job, busy: true }); }
      const item = checked(await db.rpc('prepare_student_graduation', { p_job: jobId, p_token: leaseToken }));
      if (!item) throw new Error('No pending student found');
      const payload = JSON.stringify(item.snapshot);
      const punchPayload = JSON.stringify(item.snapshot.device_logs.map((log: Record<string, unknown>) => {
        const record = item.snapshot.attendance_records.find((row: Record<string, unknown>) => row.id === log.attendance_record_id);
        const session = record && item.snapshot.attendance_sessions.find((row: Record<string, unknown>) => row.id === record.session_id);
        const day = new Date(String(log.punched_at)).toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
        const enrollment = item.snapshot.student_enrollments.find((row: Record<string, string | null>) => row.started_on! <= day && (!row.ended_on || row.ended_on >= day));
        return { ...log, class_id: session?.class_id ?? enrollment?.class_id ?? item.snapshot.students[0].class_id };
      }));
      await archive.begin(async tx => {
        const saved = await tx.unsafe(`INSERT INTO public.student_graduation_archive(job_id,student_id,graduation_date,source_checksum,payload,revision)
          VALUES($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT(job_id,student_id) DO UPDATE
          SET payload=excluded.payload, source_checksum=excluded.source_checksum, archived_at=now(),revision=excluded.revision
          WHERE student_graduation_archive.revision<=excluded.revision RETURNING student_id`,
          [jobId!, item.student_id, job.graduation_date, item.checksum, payload, item.revision]);
        if (saved.length !== 1) throw new Error('A newer copy of this student is already archived. Resume to check progress.');
        // The existing archived-punches screen continues to work for graduates.
        await tx.unsafe(`INSERT INTO public.device_logs_archive
          (id,device_id,class_id,student_biometric_id,punched_at,processed,attendance_record_id,raw_data,source_created_at,archived_at)
          SELECT l.id,l.device_id,l.class_id,l.student_biometric_id,l.punched_at,l.processed,l.attendance_record_id,l.raw_data,l.created_at,now()
          FROM jsonb_to_recordset($1::jsonb) AS l(id uuid,device_id uuid,class_id uuid,student_biometric_id text,
            punched_at timestamptz,processed boolean,attendance_record_id uuid,raw_data jsonb,created_at timestamptz)
          ON CONFLICT(id) DO UPDATE SET device_id=excluded.device_id,class_id=excluded.class_id,
            student_biometric_id=excluded.student_biometric_id,punched_at=excluded.punched_at,processed=excluded.processed,
            attendance_record_id=excluded.attendance_record_id,raw_data=excluded.raw_data,source_created_at=excluded.source_created_at`, [punchPayload]);
      });
      // Verify the committed copy, including complete JSON content, before asking the source to finalize.
      const verification = await archive.unsafe(`SELECT payload=$3::jsonb AND source_checksum=$4 AS verified
        FROM public.student_graduation_archive WHERE job_id=$1 AND student_id=$2`, [jobId!, item.student_id, payload, item.checksum]);
      if (verification[0]?.verified !== true) throw new Error('Archive content verification failed; source data was retained');
      const punches = await archive.unsafe(`SELECT count(*)::int AS count FROM public.device_logs_archive a
        JOIN jsonb_to_recordset($1::jsonb) AS l(id uuid,device_id uuid,class_id uuid,student_biometric_id text,
          punched_at timestamptz,processed boolean,attendance_record_id uuid,raw_data jsonb,created_at timestamptz)
        ON a.id=l.id WHERE a.device_id IS NOT DISTINCT FROM l.device_id AND a.class_id IS NOT DISTINCT FROM l.class_id
        AND a.student_biometric_id=l.student_biometric_id AND a.punched_at=l.punched_at AND a.processed=l.processed
        AND a.attendance_record_id IS NOT DISTINCT FROM l.attendance_record_id AND a.raw_data IS NOT DISTINCT FROM l.raw_data
        AND a.source_created_at IS NOT DISTINCT FROM l.created_at`, [punchPayload]);
      if (punches[0]?.count !== item.snapshot.device_logs.length) throw new Error('Archived punch verification failed; source data was retained');
      checked(await db.rpc('finish_student_graduation', { p_job: jobId, p_token: leaseToken, p_student: item.student_id, p_checksum: item.checksum }));
    }
    const job = checked(await db.from('student_graduation_jobs').select('*').eq('id', jobId).single());
    return response(200, { job });
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Graduation could not continue';
    const message = /ENOTFOUND|ECONNREFUSED|CONNECT_TIMEOUT|ETIMEDOUT|getaddrinfo/.test(detail)
      ? 'The archive database is unavailable. No source data was removed in this step. Restore the archive connection before continuing.'
      : detail;
    if (jobId && leaseToken) await db.from('student_graduation_jobs').update({ status: 'paused', error: message, phase: 'Paused safely — resume to continue', updated_at: new Date().toISOString() }).eq('id', jobId).eq('lease_token', leaseToken);
    return response(400, { error: message, jobId });
  } finally {
    if (jobId && leaseToken) await db.from('student_graduation_jobs').update({ lease_token: null, lease_until: null }).eq('id', jobId).eq('lease_token', leaseToken);
    await archive?.end({ timeout: 5 }).catch(() => {});
  }
});
