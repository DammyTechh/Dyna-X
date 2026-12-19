'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Download, FileBox, Loader2, RefreshCw, RotateCcw, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useFabricationJob, useRetryFabricationJob } from '@/hooks/useApi';
import { canRefreshFabricationStatus, canRetryFabricationJob, displayedFabricationProgress, displayFabricationStage, fabricationEventLabel, fabricationEventProgress, fabricationFailureMessage, fabricationJobLoadState, fabricationQueueSummary, fabricationWorkerStateLabel, formatElapsedProcessing, formatFabricationTimestamp, readyDownloadKinds, refreshFabricationStatus, shouldPollFabricationJob } from '@/lib/fabricationJobs';
import { createAssetObjectUrl, fetchAuthenticatedAssetBlob, replaceAssetObjectUrl, revokeAssetObjectUrl, scheduleRevokeAssetObjectUrl } from '@/lib/assetBlobs';
import type { GeneratedAsset } from '@/types';

const ModelViewer = dynamic(() => import('@/components/3d/ModelViewer'), { ssr: false });

const MEASUREMENT_FIELDS = [
  ['hip_knee_length', 'Hip to knee'],
  ['knee_ankle_length', 'Knee to ankle'],
  ['upper_thigh_circumference', 'Upper thigh circumference'],
  ['lower_thigh_circumference', 'Lower thigh circumference'],
  ['knee_circumference', 'Knee circumference'],
  ['calf_circumference', 'Calf circumference'],
  ['ankle_circumference', 'Ankle circumference'],
] as const;

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export default function BackSlabsJobPage({ params }: { params: { jobId: string } }) {
  const { data: job, dataUpdatedAt, isLoading, isError, isFetching, refetch } = useFabricationJob(params.jobId);
  const [previewFile, setPreviewFile] = useState<File>();
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const retryJob = useRetryFabricationJob();
  const retryKey = useRef<string | undefined>(undefined);
  const glb = job?.assets.find((asset) => asset.kind === 'glb');
  const loadState = fabricationJobLoadState(Boolean(job), isLoading, isError);
  const automaticUpdates = shouldPollFabricationJob(job?.status);
  const queueSummary = job?.queue ? fabricationQueueSummary(job.queue.position, job.queue.jobsAhead, job.queue.workerSlotAvailable, job.queue.waitingSeconds) : [];

  useEffect(() => {
    if (job?.status !== 'processing') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [job?.status]);

  useEffect(() => {
    if (job?.status !== 'ready' || !glb) {
      setPreviewFile(undefined);
      if (previewObjectUrl) {
        revokeAssetObjectUrl(previewObjectUrl, 'preview');
        setPreviewObjectUrl(null);
      }
      return;
    }
    let active = true;
    setPreviewFile(undefined);
    void (async () => {
      try {
        const blob = await fetchAuthenticatedAssetBlob(`/fabrication/assets/${glb.id}/download`);
        if (!active) return;
        const file = new File([blob], glb.fileName, { type: blob.type || glb.mimeType });
        const nextUrl = createAssetObjectUrl(blob, 'preview');
        setPreviewObjectUrl((currentUrl) => replaceAssetObjectUrl(currentUrl, nextUrl, 'preview'));
        setPreviewFile(file);
      } catch {
        toast.error('The protected 3D preview could not be loaded.');
      }
    })();
    return () => { active = false; };
  }, [glb?.id, job?.status]);

  useEffect(() => () => {
    if (previewObjectUrl) {
      revokeAssetObjectUrl(previewObjectUrl, 'preview');
    }
  }, [previewObjectUrl]);

  const download = async (asset: GeneratedAsset) => {
    try {
      const blob = await fetchAuthenticatedAssetBlob(`/fabrication/assets/${asset.id}/download`);
      const href = createAssetObjectUrl(blob, 'manual');
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = asset.fileName;
      anchor.click();
      scheduleRevokeAssetObjectUrl(href, 'manual', 0);
    } catch {
      toast.error(`${asset.fileName} could not be downloaded.`);
    }
  };

  const retry = async () => {
    if (!job || !canRetryFabricationJob(job.status, job.retry.eligible, retryJob.isPending)) return;
    if (!window.confirm('Retry this same fabrication job? Its patient, measurements and previous attempt history will be preserved.')) return;
    retryKey.current ??= crypto.randomUUID();
    try {
      await retryJob.mutateAsync({ jobId: job.id, idempotencyKey: retryKey.current });
      toast.success('The same fabrication job has been queued for another attempt.');
      await refetch();
    } catch {
      toast.error('This fabrication job could not be retried. Refresh its status and review the retry reason.');
    }
  };

  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl p-4 md:p-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-5">
          <div>
            <Link href="/dashboard/professional/backslabs" className="mb-3 inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:text-blue-800">
              <ArrowLeft className="h-4 w-4" /> Back to BackSlabs
            </Link>
            <h1 className="text-2xl font-semibold text-slate-950">Fabrication job</h1>
            <p className="mt-1 font-mono text-xs text-slate-500">{params.jobId}</p>
          </div>
          <Link href="/dashboard/professional/backslabs" className="inline-flex h-10 items-center rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            New fabrication
          </Link>
        </div>

        {loadState === 'loading' && (
          <div className="flex min-h-64 items-center justify-center border border-slate-200 bg-white text-sm text-slate-600">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading fabrication job
          </div>
        )}

        {loadState === 'unavailable' && (
          <div className="flex gap-3 border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900" role="alert">
            <TriangleAlert className="h-5 w-5 shrink-0" />
            <div><p className="font-semibold">Job unavailable</p><p className="mt-1">This job does not exist or is not available to your account.</p></div>
          </div>
        )}

        {job && (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,0.9fr)_minmax(380px,1.1fr)]">
            <section className="space-y-6">
              <div className="border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Patient</p><p className="mt-1 font-semibold text-slate-950">{job.patientLabel}</p></div>
                  <span className={`rounded px-2.5 py-1 text-xs font-semibold ${job.status === 'ready' ? 'bg-emerald-100 text-emerald-700' : job.status === 'failed' ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'}`}>{job.status}</span>
                </div>
                <div className="mt-5">
                  <div className="mb-2 flex justify-between text-sm text-slate-600"><span>Progress</span><span>{displayedFabricationProgress(job.status, job.progress)}%</span></div>
                  <div className="h-2 overflow-hidden rounded bg-slate-200"><div className="h-full bg-blue-600 transition-all" style={{ width: `${displayedFabricationProgress(job.status, job.progress)}%` }} /></div>
                </div>
                <div className="mt-5 grid gap-3 border-t border-slate-200 pt-4 text-sm sm:grid-cols-2">
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Generation stage</p><p className="mt-1 font-medium text-slate-900">{displayFabricationStage(job.stage)}</p></div>
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Attempt</p><p className="mt-1 font-medium text-slate-900">{job.attemptNumber || 'Not started'}</p></div>
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Elapsed processing</p><p className="mt-1 font-medium text-slate-900">{formatElapsedProcessing(job.startedAt, job.completedAt, now)}</p></div>
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Last progress update</p><p className="mt-1 font-medium text-slate-900">{formatFabricationTimestamp(job.lastProgressAt)}</p></div>
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Last worker heartbeat</p><p className="mt-1 font-medium text-slate-900">{formatFabricationTimestamp(job.lastHeartbeatAt)}</p></div>
                  <div><p className="text-xs font-semibold uppercase text-slate-500">Worker state</p><p className="mt-1 font-medium text-slate-900">{fabricationWorkerStateLabel(job.workerState)}</p></div>
                </div>
                {job.status === 'queued' && job.queue && (
                  <div className="mt-5 border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
                    <p className="font-semibold">{queueSummary[0]}</p>
                    <p className="mt-1">{queueSummary[1]}</p>
                    <p className="mt-1">{queueSummary[2]}</p>
                    <p className="mt-1">{queueSummary[3]}</p>
                  </div>
                )}
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
                  <div className="text-xs text-slate-500">
                    <p className="font-medium text-slate-700">{automaticUpdates ? 'Automatic updates active' : 'Automatic updates stopped'}</p>
                    <p className="mt-1">Last refreshed: {formatFabricationTimestamp(dataUpdatedAt ? new Date(dataUpdatedAt).toISOString() : undefined)}</p>
                  </div>
                  <button type="button" onClick={() => void refreshFabricationStatus(isFetching, refetch)} disabled={!canRefreshFabricationStatus(isFetching)} className="inline-flex h-9 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60">
                    <RefreshCw className={`h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} /> {isFetching ? 'Refreshing' : 'Refresh status'}
                  </button>
                </div>
                {job.status === 'failed' && (
                  <div className="mt-5 space-y-4 border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                    <div className="flex gap-3"><TriangleAlert className="h-5 w-5 shrink-0" /> {fabricationFailureMessage(job.failureStage)}</div>
                    {job.retry.eligible ? (
                      <div>
                        <p className="mb-3 text-red-900">Retrying keeps this fabrication job and its previous attempt history. It does not create a new patient measurement or job.</p>
                        <button type="button" onClick={() => void retry()} disabled={!canRetryFabricationJob(job.status, job.retry.eligible, retryJob.isPending)} className="inline-flex h-10 items-center gap-2 rounded-md bg-red-700 px-4 font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-60">
                          {retryJob.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                          {retryJob.isPending ? 'Queuing retry' : 'Retry fabrication'}
                        </button>
                      </div>
                    ) : <p className="font-medium text-red-900">Retry unavailable: {job.retry.reason}</p>}
                  </div>
                )}
              </div>

              <div className="border border-slate-200 bg-white p-5">
                <h2 className="font-semibold text-slate-950">Submitted measurements</h2>
                <dl className="mt-4 grid gap-x-5 gap-y-3 sm:grid-cols-2">
                  {MEASUREMENT_FIELDS.map(([key, label]) => (
                    <div key={key} className="flex justify-between gap-4 border-b border-slate-100 pb-2 text-sm">
                      <dt className="text-slate-600">{label}</dt><dd className="font-semibold text-slate-950">{job.measurements[key]} cm</dd>
                    </div>
                  ))}
                </dl>
              </div>

              <div className="border border-slate-200 bg-white p-5">
                <h2 className="font-semibold text-slate-950">Attempt history</h2>
                <ol className="mt-4 space-y-3">
                  {job.events.map((event, index) => (
                    <li key={`${event.createdAt}-${index}`} className="border-l-2 border-slate-200 pl-4 text-sm">
                      <p className="font-medium text-slate-900">{fabricationEventLabel(event.type, event.attempt)}</p>
                      <p className="mt-1 text-xs text-slate-500">{[fabricationEventProgress(event.status, event.type, event.progress), formatFabricationTimestamp(event.createdAt), event.stage ? displayFabricationStage(event.stage) : undefined].filter(Boolean).join(' | ')}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </section>

            <section className="space-y-5">
              <div className="border border-slate-200 bg-white p-5">
                <h2 className="font-semibold text-slate-950">Generated model</h2>
                {job.status === 'ready' ? (
                  <div className="mt-4 aspect-[4/5] min-h-[360px] overflow-hidden rounded-md border border-slate-200 bg-slate-950">
                    {previewFile ? <ModelViewer uploadedFile={previewFile} readOnly /> : <div className="flex h-full items-center justify-center text-sm text-slate-400"><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading protected preview</div>}
                  </div>
                ) : (
                  <div className="mt-4 flex min-h-64 items-center justify-center border border-dashed border-slate-300 bg-slate-50 px-6 text-center text-sm text-slate-600">
                    <FileBox className="mr-3 h-6 w-6 text-slate-400" /> Files will appear here when fabrication is ready.
                  </div>
                )}
              </div>

              {job.status === 'ready' && (
                <div className="border border-slate-200 bg-white p-5">
                  <h2 className="font-semibold text-slate-950">Files</h2>
                  <div className="mt-4 space-y-3">
                    {job.assets.map((asset) => (
                      <div key={asset.id} className="flex flex-wrap items-center justify-between gap-3 border border-slate-200 p-3">
                        <div className="min-w-0"><p className="text-sm font-semibold text-slate-950">{asset.fileName}</p><p className="mt-1 break-all text-xs text-slate-500">{asset.kind.toUpperCase()} | {formatBytes(asset.byteSize)} | SHA-256 {asset.sha256}</p></div>
                        <button type="button" onClick={() => download(asset)} className="inline-flex h-9 items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
                          <Download className="h-4 w-4" /> Download {asset.kind.toUpperCase()}
                        </button>
                      </div>
                    ))}
                    {readyDownloadKinds(job.status, job.assets).length === 0 && <p className="text-sm text-amber-700">The job is ready but its downloadable files are unavailable.</p>}
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
