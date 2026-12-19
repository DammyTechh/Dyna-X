import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  canSubmitFabrication,
  canRetryFabricationJob,
  canRefreshFabricationStatus,
  displayFabricationStage,
  displayedFabricationProgress,
  fabricationQueueSummary,
  fabricationWorkerStateLabel,
  fabricationJobLoadState,
  fabricationFailureMessage,
  fabricationEventLabel,
  fabricationEventProgress,
  fabricationJobPath,
  mostRecentFabricationJob,
  formatFabricationTimestamp,
  refreshFabricationStatus,
  readyDownloadKinds,
  shouldPollFabricationJob,
} from '../src/lib/fabricationJobs.ts';

test('BackSlabs listing uses the named fabrication-jobs hook export', () => {
  const hooks = readFileSync(new URL('../src/hooks/useApi.ts', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../src/app/dashboard/professional/backslabs/page.tsx', import.meta.url), 'utf8');

  assert.match(hooks, /export const useFabricationJobs\s*=\s*\([^)]*\)\s*=>\s*\n?\s*useQuery/);
  assert.match(page, /import\s*\{[^}]*\buseFabricationJobs\b[^}]*\}\s*from\s*['"]@\/hooks\/useApi['"]/s);
  assert.match(page, /\buseFabricationJobs\s*\(/);
});

test('submission resolves to a persistent job-details URL', () => {
  assert.equal(fabricationJobPath('job-id'), '/dashboard/professional/backslabs/jobs/job-id');
});

test('URL identity can restore the same job without session state', () => {
  const jobId = 'persistent-job-id';
  assert.equal(fabricationJobPath(jobId).split('/').at(-1), jobId);
});

test('missing or unauthorized jobs use the same safe unavailable state', () => {
  assert.equal(fabricationJobLoadState(false, false, true), 'unavailable');
  assert.equal(fabricationJobLoadState(false, true, false), 'loading');
  assert.equal(fabricationJobLoadState(true, false, false), 'loaded');
});

test('failed jobs show a safe stage without exposing an internal error', () => {
  assert.equal(fabricationFailureMessage('model isolation'), 'Processing completed with an error during model isolation. No files were released. Contact support before submitting another job.');
  assert.equal(fabricationFailureMessage(), 'Processing completed with an error. No files were released. Contact support before submitting another job.');
});

test('recent-job recovery selects the newest server-ordered result', () => {
  const jobs = [
    { id: 'newest', status: 'queued' as const },
    { id: 'older', status: 'ready' as const },
  ] as Parameters<typeof mostRecentFabricationJob>[0];
  assert.equal(mostRecentFabricationJob(jobs)?.id, 'newest');
  assert.equal(mostRecentFabricationJob([]), undefined);
});

test('queued and processing jobs poll while terminal jobs stop', () => {
  assert.equal(shouldPollFabricationJob('queued'), true);
  assert.equal(shouldPollFabricationJob('processing'), true);
  assert.equal(shouldPollFabricationJob('ready'), false);
  assert.equal(shouldPollFabricationJob('failed'), false);
});

test('manual refresh refetches only when no refresh is already running', async () => {
  let refreshes = 0;
  const refresh = async () => { refreshes += 1; };
  assert.equal(canRefreshFabricationStatus(false), true);
  assert.equal(await refreshFabricationStatus(false, refresh), true);
  assert.equal(await refreshFabricationStatus(true, refresh), false);
  assert.equal(refreshes, 1);
});

test('last-updated display is deterministic and handles missing timestamps', () => {
  assert.equal(formatFabricationTimestamp(), 'Not available');
  assert.match(formatFabricationTimestamp('2026-08-06T08:00:00Z'), /6 Aug 2026/);
});

test('queue position exposes counts, waiting time and slot state without job identities', () => {
  assert.deepEqual(fabricationQueueSummary(3, 2, false, 75), ['Queue position 3', '2 jobs are ahead.', 'Worker slot: currently occupied', 'Waiting time: 1m 15s']);
  assert.deepEqual(fabricationQueueSummary(1, 0, true, 4), ['Queue position 1', 'No jobs are ahead.', 'Worker slot: available', 'Waiting time: 4s']);
});

test('worker heartbeat states remain safe and distinguish delay from failure', () => {
  assert.equal(fabricationWorkerStateLabel('healthy'), 'Healthy');
  assert.equal(fabricationWorkerStateLabel('delayed'), 'Heartbeat delayed');
  assert.equal(fabricationWorkerStateLabel('recovering'), 'Recovering');
  assert.equal(fabricationWorkerStateLabel('failed'), 'Failed');
  assert.equal(fabricationWorkerStateLabel('ready'), 'Ready');
});

test('generation stages are restricted to safe display labels', () => {
  assert.equal(displayFabricationStage('Preparing isolated model'), 'Preparing isolated model');
  assert.equal(displayFabricationStage('private internal detail'), 'Status unavailable');
});

test('ready jobs expose only existing STL and GLB actions', () => {
  const assets = [
    { id: '1', kind: 'stl' as const, fileName: 'cast.stl', mimeType: 'model/stl', byteSize: 10, sha256: 'a', createdAt: '' },
    { id: '2', kind: 'glb' as const, fileName: 'cast.glb', mimeType: 'model/gltf-binary', byteSize: 20, sha256: 'b', createdAt: '' },
  ];
  assert.deepEqual(readyDownloadKinds('ready', assets), ['stl', 'glb']);
  assert.deepEqual(readyDownloadKinds('processing', assets), []);
});

test('creation and navigation both prevent duplicate submission', () => {
  assert.equal(canSubmitFabrication(false, false), true);
  assert.equal(canSubmitFabrication(true, false), false);
  assert.equal(canSubmitFabrication(false, true), false);
});

test('retry is visible only for an eligible failed job and prevents duplicate clicks', () => {
  assert.equal(canRetryFabricationJob('failed', true, false), true);
  assert.equal(canRetryFabricationJob('failed', true, true), false);
  assert.equal(canRetryFabricationJob('failed', false, false), false);
  assert.equal(canRetryFabricationJob('processing', true, false), false);
  assert.equal(canRetryFabricationJob('ready', true, false), false);
});

test('attempt history uses safe user-facing labels', () => {
  assert.equal(fabricationEventLabel('attempt_failed', 1), 'Processing attempt failed (attempt 1)');
  assert.equal(fabricationEventLabel('retry_queued', 2), 'Retry queued (attempt 2)');
  assert.equal(fabricationEventLabel('private_event', 2), 'Status updated (attempt 2)');
});

test('failed and retry bookkeeping never present as successful progress', () => {
  assert.equal(fabricationEventProgress('failed', 'attempt_failed', 100), undefined);
  assert.equal(fabricationEventProgress('queued', 'retry_requested', 100), undefined);
  assert.equal(fabricationEventProgress('processing', 'progress_updated', 60), '60%');
  assert.equal(displayedFabricationProgress('failed', 100), 99);
  assert.equal(displayedFabricationProgress('failed', 60), 60);
  assert.equal(displayedFabricationProgress('ready', 100), 100);
});
