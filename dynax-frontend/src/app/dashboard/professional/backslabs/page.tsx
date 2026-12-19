'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Boxes, Info, Loader2, RotateCcw, Send } from 'lucide-react';
import { toast } from 'sonner';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useCreateBackSlabsJob, useFabricationJobs, useMyPatients } from '@/hooks/useApi';
import { canSubmitFabrication, fabricationJobPath, mostRecentFabricationJob } from '@/lib/fabricationJobs';
import { getBackslabsPatientState } from '@/lib/backslabsPatientState';
import type { BackSlabsMeasurements } from '@/types';

const SELECTED_PATIENT_KEY = 'dynax:backslabs:selected-patient';

const APPROVED_DEFAULTS: BackSlabsMeasurements = {
  hip_knee_length: 15,
  knee_ankle_length: 18,
  upper_thigh_circumference: 26,
  lower_thigh_circumference: 21,
  knee_circumference: 20,
  calf_circumference: 19,
  ankle_circumference: 16,
};

const FIELDS: Array<{ key: keyof BackSlabsMeasurements; label: string }> = [
  { key: 'hip_knee_length', label: 'Hip to knee' },
  { key: 'knee_ankle_length', label: 'Knee to ankle' },
  { key: 'upper_thigh_circumference', label: 'Upper thigh circumference' },
  { key: 'lower_thigh_circumference', label: 'Lower thigh circumference' },
  { key: 'knee_circumference', label: 'Knee circumference' },
  { key: 'calf_circumference', label: 'Calf circumference' },
  { key: 'ankle_circumference', label: 'Ankle circumference' },
];

const jobDateFormatter = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos',
});

export default function BackSlabsPage() {
  const router = useRouter();
  const [patientId, setPatientId] = useState('');
  const [measurements, setMeasurements] = useState<BackSlabsMeasurements>({ ...APPROVED_DEFAULTS });
  const [notes, setNotes] = useState('');
  const [navigating, setNavigating] = useState(false);
  const submissionLock = useRef(false);
  const { data: patientsPage, isLoading: patientsLoading, isError: patientsError } = useMyPatients({ page: 1, page_size: 100 });
  const { data: recentJobsPage, isLoading: recentJobsLoading } = useFabricationJobs({ page: 1, page_size: 5 });
  const createJob = useCreateBackSlabsJob();
  const patients = patientsPage?.data ?? [];
  const recentJobs = recentJobsPage?.data ?? [];
  const currentJob = mostRecentFabricationJob(recentJobs);

  useEffect(() => {
    if (patients.length === 0 || patientId) return;
    const storedPatient = sessionStorage.getItem(SELECTED_PATIENT_KEY);
    if (storedPatient && patients.some((patient) => patient.user_id === storedPatient)) {
      setPatientId(storedPatient);
    }
  }, [patientId, patients]);

  useEffect(() => {
    if (patientId) sessionStorage.setItem(SELECTED_PATIENT_KEY, patientId);
  }, [patientId]);

  const patientState = getBackslabsPatientState(patients.length, patientId);
  const measurementsValid = useMemo(
    () => FIELDS.every(({ key }) => Number.isFinite(measurements[key]) && measurements[key] > 0 && measurements[key] <= 200),
    [measurements],
  );
  const workflowAvailable = canSubmitFabrication(createJob.isPending, navigating);
  const isValid = patientState.hasSelectedPatient && measurementsValid;

  const submit = async () => {
    if (!isValid) {
      toast.error('Select a patient and enter all seven positive measurements.');
      return;
    }
    if (!workflowAvailable || submissionLock.current) return;
    submissionLock.current = true;
    setNavigating(true);
    try {
      const created = await createJob.mutateAsync({
        patient_id: patientId,
        measurements,
        notes,
        idempotencyKey: crypto.randomUUID(),
      });
      toast.success('BackSlabs fabrication queued.');
      router.push(fabricationJobPath(created.id));
    } catch (error) {
      submissionLock.current = false;
      setNavigating(false);
      toast.error(error instanceof Error ? error.message : 'Could not queue fabrication.');
    }
  };

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl p-4 md:p-8">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3 border-b border-slate-200 pb-5">
          <div>
            <Link href="/dashboard/professional/devices/create" className="text-xs font-medium text-slate-500 hover:text-blue-700">&larr; Create a Device</Link>
            <h1 className="mt-1 text-2xl font-semibold text-slate-950">BackSlab fabrication</h1>
            <p className="mt-1 text-sm text-slate-500">Pediatric v1 measurements in centimetres</p>
          </div>
          <button type="button" onClick={() => setMeasurements({ ...APPROVED_DEFAULTS })} className="inline-flex h-9 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <RotateCcw className="h-4 w-4" /> Reset defaults
          </button>
        </div>

        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(360px,0.9fr)]">
          <section>
            <label className="mb-1.5 block text-sm font-medium text-slate-700" htmlFor="backslabs-patient">Patient</label>
            <select id="backslabs-patient" value={patientId} onChange={(event) => setPatientId(event.target.value)} disabled={patientsLoading || patients.length === 0} className="mb-6 h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-100">
              <option value="">Select a connected patient</option>
              {patients.map((patient) => <option key={patient.user_id} value={patient.user_id}>{patient.full_name}</option>)}
            </select>

            {!patientsLoading && !patientsError && !patientState.hasConnectedPatients && (
              <div className="-mt-3 mb-6 border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950" role="status">
                <div className="flex items-start gap-3"><Info className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" /><div><p className="font-semibold">No active connected patients</p><p className="mt-1 text-blue-800">BackSlabs fabrication requires an active patient connection before a job can be generated.</p><Link href="/dashboard/professional/patients" className="mt-2 inline-block font-semibold text-blue-700 underline underline-offset-2">Open patient management</Link>{process.env.NODE_ENV === 'development' && <p className="mt-3 border-t border-blue-200 pt-3 font-mono text-xs text-blue-800">Development: npm run dev:seed:backslabs-patient</p>}</div></div>
              </div>
            )}
            {patientsError && <div className="-mt-3 mb-6 border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">Connected patients could not be loaded. Refresh the page before generating a job.</div>}

            <div className="grid gap-4 sm:grid-cols-2">
              {FIELDS.map(({ key, label }) => (
                <label key={key} className="block text-sm font-medium text-slate-700">{label}<span className="relative mt-1.5 block"><input type="number" min="0.1" max="200" step="0.1" required value={measurements[key]} onChange={(event) => setMeasurements((current) => ({ ...current, [key]: Number(event.target.value) }))} className="h-11 w-full rounded-md border border-slate-300 bg-white px-3 pr-11 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" /><span className="absolute right-3 top-3 text-xs text-slate-400">cm</span></span></label>
              ))}
            </div>

            <label className="mt-5 block text-sm font-medium text-slate-700">Clinical notes<textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className="mt-1.5 w-full rounded-md border border-slate-300 bg-white p-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" /></label>
            <button type="button" onClick={submit} disabled={!isValid || !workflowAvailable} aria-describedby={!isValid ? 'backslabs-disabled-reason' : undefined} className="mt-5 inline-flex h-11 items-center gap-2 rounded-md bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300">
              {!workflowAvailable ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{navigating ? 'Opening job' : createJob.isPending ? 'Queueing fabrication' : 'Queue fabrication'}
            </button>
            {!patientState.hasSelectedPatient && <p id="backslabs-disabled-reason" className="mt-2 text-sm text-slate-600">{patientState.disabledReason}</p>}
          </section>

          <section className="min-w-0 border-l-0 border-slate-200 lg:border-l lg:pl-8">
            <div className="mb-4"><h2 className="text-base font-semibold text-slate-900">Recent fabrication</h2><p className="mt-1 text-sm text-slate-500">Jobs remain available here after refresh or sign-in.</p></div>
            {recentJobsLoading && <div className="flex items-center border-t border-slate-200 py-5 text-sm text-slate-600"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading recent jobs</div>}
            {!recentJobsLoading && recentJobs.length === 0 && <div className="border-t border-slate-200 py-5 text-sm text-slate-500">No BackSlabs fabrication jobs have been submitted yet.</div>}
            <div className="space-y-3">
              {recentJobs.map((job) => (
                <Link key={job.id} href={fabricationJobPath(job.id)} className="block border border-slate-200 bg-white p-4 transition-colors hover:border-blue-300 hover:bg-blue-50">
                  <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="truncate font-semibold text-slate-950">{job.patientLabel}</p><p className="mt-1 text-xs text-slate-500">Created {jobDateFormatter.format(new Date(job.createdAt))}</p></div><span className={`rounded px-2 py-1 text-xs font-semibold ${job.status === 'ready' ? 'bg-emerald-100 text-emerald-700' : job.status === 'failed' ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'}`}>{job.status}</span></div>
                  <div className="mt-4 flex items-center justify-between text-sm"><span className="text-slate-600">{job.progress}% | STL {job.stlReady ? 'ready' : 'pending'} | GLB {job.glbReady ? 'ready' : 'pending'}</span><span className="inline-flex items-center gap-1 font-semibold text-blue-700">{currentJob?.id === job.id && (job.status === 'queued' || job.status === 'processing') ? 'Open current job' : 'Open job'} <ArrowRight className="h-4 w-4" /></span></div>
                </Link>
              ))}
            </div>
            <div className="mt-6 border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600"><Boxes className="mb-2 h-5 w-5 text-slate-400" />Each job has a permanent owner-protected route for progress, preview, and downloads.</div>
          </section>
        </div>
      </div>
    </DashboardLayout>
  );
}
