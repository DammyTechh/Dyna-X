import type { FabricationJobSummary, FabricationStatus, GeneratedAsset } from '@/types';

export function fabricationJobPath(jobId: string): string {
  return `/dashboard/professional/backslabs/jobs/${encodeURIComponent(jobId)}`;
}

export function shouldPollFabricationJob(status?: FabricationStatus): boolean {
  return status !== 'ready' && status !== 'failed';
}

export function canSubmitFabrication(createPending: boolean, navigating: boolean): boolean {
  return !createPending && !navigating;
}

export function fabricationJobLoadState(hasJob: boolean, isLoading: boolean, isError: boolean): 'loading' | 'unavailable' | 'loaded' {
  if (isError) return 'unavailable';
  if (isLoading || !hasJob) return 'loading';
  return 'loaded';
}

export function mostRecentFabricationJob(jobs: FabricationJobSummary[]): FabricationJobSummary | undefined {
  return jobs[0];
}

export function fabricationFailureMessage(stage?: string): string {
  return `Processing completed with an error${stage ? ` during ${stage}` : ''}. No files were released. Contact support before submitting another job.`;
}

export function canRefreshFabricationStatus(isFetching: boolean): boolean {
  return !isFetching;
}

export function canRetryFabricationJob(status: FabricationStatus, eligible: boolean, isPending: boolean): boolean {
  return status === 'failed' && eligible && !isPending;
}

export function fabricationEventLabel(type: string, attempt: number): string {
  const suffix = attempt > 0 ? ` (attempt ${attempt})` : '';
  const labels: Record<string, string> = {
    retry_requested: 'Retry requested', retry_queued: 'Retry queued', attempt_started: 'Processing attempt started',
    development_attempt_authorized: 'Development attempt authorized',
    stage_checkpoint: 'Generation stage completed', stalled_detected: 'Worker heartbeat delayed',
    stalled_requeued: 'Recovery attempt queued', attempt_exhausted: 'Processing attempts exhausted',
    attempt_completed: 'Fabrication completed', attempt_failed: 'Processing attempt failed', progress_updated: 'Progress updated',
  };
  return `${labels[type] ?? 'Status updated'}${suffix}`;
}

export function fabricationEventProgress(status: FabricationStatus, type: string, progress: number): string | undefined {
  if (status === 'failed' || type === 'retry_requested' || type === 'retry_queued' || type === 'attempt_started' || type === 'development_attempt_authorized') return undefined;
  return `${Math.max(0, Math.min(progress, 100))}%`;
}

export function displayedFabricationProgress(status: FabricationStatus, progress: number): number {
  const bounded = Math.max(0, Math.min(progress, 100));
  return status === 'failed' && bounded === 100 ? 99 : bounded;
}

export async function refreshFabricationStatus(isFetching: boolean, refetch: () => Promise<unknown>): Promise<boolean> {
  if (!canRefreshFabricationStatus(isFetching)) return false;
  await refetch();
  return true;
}

const safeStages = new Set([
  'Waiting in queue', 'Dispatching to worker', 'Preparing isolated model', 'Generating export files',
  'Complete', 'model isolation', 'model preparation', 'STL export', '3D preview translation',
  'file upload', 'completion reporting', 'model generation', 'Generation stopped', 'Status unavailable',
  'worker accepted', 'searching for existing model copy', 'existing copy recovered', 'new copy created',
  'applying measurements', 'measurement read-back validated', 'regeneration validated', 'Cast part resolved',
  'requesting STL export', 'downloading redirected STL', 'STL validated and hashed', 'starting GLB translation',
  'GLB translation completed', 'selecting and converting Cast preview', 'STL uploaded', 'GLB uploaded',
  'finalising', 'recovering stalled attempt', 'ready', 'failed', 'worker recovery',
]);

export function displayFabricationStage(stage: string): string {
  return safeStages.has(stage) ? stage : 'Status unavailable';
}

export function fabricationQueueSummary(position: number, jobsAhead: number, workerSlotAvailable: boolean, waitingSeconds = 0): string[] {
  return [
    `Queue position ${position}`,
    jobsAhead === 0 ? 'No jobs are ahead.' : `${jobsAhead} ${jobsAhead === 1 ? 'job is' : 'jobs are'} ahead.`,
    `Worker slot: ${workerSlotAvailable ? 'available' : 'currently occupied'}`,
    `Waiting time: ${formatDuration(waitingSeconds)}`,
  ];
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return minutes > 0 ? `${minutes}m ${remainder}s` : `${remainder}s`;
}

export function fabricationWorkerStateLabel(state: 'healthy' | 'delayed' | 'recovering' | 'failed' | 'ready'): string {
  return ({ healthy: 'Healthy', delayed: 'Heartbeat delayed', recovering: 'Recovering', failed: 'Failed', ready: 'Ready' })[state];
}

export function formatFabricationTimestamp(value?: string): string {
  if (!value) return 'Not available';
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Africa/Lagos',
  }).format(new Date(value));
}

export function formatElapsedProcessing(startedAt: string | undefined, completedAt: string | undefined, nowMs: number): string {
  if (!startedAt) return 'Not started';
  const end = completedAt ? new Date(completedAt).getTime() : nowMs;
  const seconds = Math.max(0, Math.floor((end - new Date(startedAt).getTime()) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0 ? `${hours}h ${minutes}m ${remainder}s` : `${minutes}m ${remainder}s`;
}

export function readyDownloadKinds(status: FabricationStatus, assets: GeneratedAsset[]): Array<'stl' | 'glb'> {
  if (status !== 'ready') return [];
  return (['stl', 'glb'] as const).filter((kind) => assets.some((asset) => asset.kind === kind));
}
