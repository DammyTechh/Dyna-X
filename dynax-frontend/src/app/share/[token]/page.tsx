'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { isAxiosError } from 'axios';
import { MessageCircle, Send, Eye, Edit3, Lock, Loader2, X, SlidersHorizontal, RotateCw, UserPlus, UserCircle, WifiOff, RefreshCw } from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { Logo } from '@/components/brand/Logo';
import { tokenStore } from '@/lib/api';
import {
  useSharedDevice, useDeviceComments, useAddDeviceCommentById, useCreateInvitation,
  useSharedComments, useAddGuestComment,
} from '@/hooks/useApi';
import dynamic from 'next/dynamic';
import { type ViewerParams } from '@/components/3d/ModelViewer';
const ModelViewer = dynamic(() => import('@/components/3d/ModelViewer'), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center bg-slate-900">
      <Loader2 className="h-8 w-8 animate-spin text-blue-400" />
    </div>
  ),
});

type Permission = 'view' | 'comment' | 'annotate' | 'full';

const DEFAULT_PARAMS: ViewerParams = {
  wireframe: false, modelColor: '#94a3b8', opacity: 1, scale: 1, rotationY: 0,
  autoRotate: false, background: '#0f172a', showGrid: false, lightIntensity: 1,
};

const GUEST_IDENTITY_KEY = 'dynax_guest_identity';

interface GuestIdentity { name: string; email: string }

function loadGuestIdentity(): GuestIdentity | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(GUEST_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.name === 'string' && typeof parsed.email === 'string') return parsed;
  } catch {
    /* ignore malformed storage */
  }
  return null;
}

function saveGuestIdentity(identity: GuestIdentity) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(GUEST_IDENTITY_KEY, JSON.stringify(identity));
}

export default function SharePage({ params }: { params: { token: string } }) {
  const { token } = params;
  const { data, isLoading, error, refetch, isRefetching } = useSharedDevice(token);

  // A DNS/network failure (no response ever came back) and a real "this
  // token doesn't exist" 404 look identical from `error` alone, but they
  // mean very different things to the visitor — one is "check your
  // connection and retry", the other is "ask the owner for a new link".
  // axios leaves `error.response` unset when the request never completed
  // (offline, DNS failure, timeout), and sets it whenever the server did
  // reply, even with a 4xx/5xx.
  const isNetworkError = !!error && isAxiosError(error) && !error.response;

  const device = (data?.device || {}) as Record<string, unknown>;
  const deviceId = typeof device.id === 'string' ? device.id : undefined;
  const modelUrl = typeof device.model_3d_url === 'string' ? device.model_3d_url : undefined;
  const deviceType = typeof device.device_type === 'string' ? device.device_type : '';
  const bodyRegion = typeof device.body_region === 'string' ? device.body_region : '';
  const caseName = (typeof device.notes === 'string' && device.notes) ||
    (deviceType ? `${deviceType}${bodyRegion ? ' — ' + bodyRegion : ''}` : 'Shared 3D scan');
  const permission = ((data?.permission as Permission) || 'view') as Permission;

  const isLoggedIn = !!tokenStore.getAccess?.();
  const canComment = (permission === 'comment' || permission === 'annotate' || permission === 'full');
  const canAnnotate = (permission === 'annotate' || permission === 'full');
  const allowGuestComments = !!data?.allow_guest_comments;
  const isGuestCommenter = !isLoggedIn && canComment && allowGuestComments;
  // Signed-in users without guest access on a comment-capable link still see
  // the sign-in banner; guest-enabled links skip it in favor of the guest box.
  const needsAuthPrompt = !isLoggedIn && permission !== 'view' && !allowGuestComments;
  const redirectTarget = `/share/${token}`;

  const [showComments, setShowComments] = useState(false);
  const [showProps, setShowProps] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePermission, setInvitePermission] = useState<'comment' | 'annotate' | 'full'>('comment');
  const [inviteMessage, setInviteMessage] = useState('');
  const [inviteSent, setInviteSent] = useState(false);
  const createInvitation = useCreateInvitation();
  const [text, setText] = useState('');
  const [viewParams, setViewParams] = useState<ViewerParams>(DEFAULT_PARAMS);
  const setParam = <K extends keyof ViewerParams>(k: K, v: ViewerParams[K]) =>
    setViewParams((prev) => ({ ...prev, [k]: v }));

  // Server-backed comments (only fetch when allowed + signed in).
  const { data: serverComments } = useDeviceComments(
    canComment && isLoggedIn ? deviceId : undefined,
  );
  // Guest visitors read the same thread through the public route instead
  // (the /emr comments endpoint requires a JWT).
  const { data: guestVisibleComments } = useSharedComments(token, isGuestCommenter);
  const comments = isLoggedIn ? serverComments : guestVisibleComments;
  const addComment = useAddDeviceCommentById();
  const addGuestComment = useAddGuestComment();

  const [guestIdentity, setGuestIdentity] = useState<GuestIdentity | null>(null);
  const [editingGuestIdentity, setEditingGuestIdentity] = useState(false);
  const [guestNameInput, setGuestNameInput] = useState('');
  const [guestEmailInput, setGuestEmailInput] = useState('');
  const [guestText, setGuestText] = useState('');

  useEffect(() => {
    const saved = loadGuestIdentity();
    if (saved) {
      setGuestIdentity(saved);
    } else {
      setEditingGuestIdentity(true);
    }
  }, []);

  const confirmGuestIdentity = () => {
    const name = guestNameInput.trim();
    const email = guestEmailInput.trim();
    if (!name || !email) return;
    const identity = { name, email };
    saveGuestIdentity(identity);
    setGuestIdentity(identity);
    setEditingGuestIdentity(false);
  };

  const startEditGuestIdentity = () => {
    setGuestNameInput(guestIdentity?.name || '');
    setGuestEmailInput(guestIdentity?.email || '');
    setEditingGuestIdentity(true);
  };

  const submitGuestComment = async () => {
    if (!guestText.trim() || !guestIdentity) return;
    try {
      await addGuestComment.mutateAsync({
        token, content: guestText.trim(), guest_name: guestIdentity.name, guest_email: guestIdentity.email,
      });
      setGuestText('');
    } catch {
      /* surfaced below */
    }
  };

  const PERM_LABELS: Record<Permission, { label: string; icon: React.ElementType; color: string }> = {
    view: { label: 'View only', icon: Eye, color: 'bg-slate-700 text-slate-300' },
    comment: { label: 'Can comment', icon: MessageCircle, color: 'bg-purple-900/60 text-purple-300' },
    annotate: { label: 'Can edit & annotate', icon: Edit3, color: 'bg-blue-900/60 text-blue-300' },
    full: { label: 'Full access', icon: Edit3, color: 'bg-emerald-900/60 text-emerald-300' },
  };
  const perm = PERM_LABELS[permission];
  const PermIcon = perm.icon;

  const sendInvite = async () => {
    if (!inviteEmail.trim() || !deviceId) return;
    try {
      await createInvitation.mutateAsync({
        deviceId, email: inviteEmail.trim(), permission: invitePermission,
        message: inviteMessage.trim() || undefined,
      });
      setInviteSent(true);
      setInviteEmail('');
      setInviteMessage('');
    } catch {
      /* surfaced via mutation error state */
    }
  };

  const submitComment = async () => {
    if (!text.trim() || !deviceId) return;
    try {
      await addComment.mutateAsync({ deviceId, content: text.trim() });
      setText('');
    } catch {
      /* surfaced below */
    }
  };

  if (isLoading) {
    return (
      <div className="h-screen bg-slate-900 flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-blue-400 mx-auto mb-3" />
          <p className="text-slate-400 text-sm">Loading shared scan…</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="h-screen bg-slate-900 flex items-center justify-center px-6">
        <div className="text-center max-w-sm">
          {isNetworkError ? (
            <>
              <WifiOff className="w-10 h-10 text-slate-600 mx-auto mb-3" />
              <h1 className="text-white font-semibold mb-1">Couldn&apos;t reach DynaX</h1>
              <p className="text-slate-400 text-sm mb-4">
                This looks like a connection problem, not a broken link — check your network and try again.
              </p>
            </>
          ) : (
            <>
              <Lock className="w-10 h-10 text-slate-600 mx-auto mb-3" />
              <h1 className="text-white font-semibold mb-1">Link unavailable</h1>
              <p className="text-slate-400 text-sm mb-4">This share link is invalid or has expired. Ask the owner to send a new one.</p>
            </>
          )}
          <button
            onClick={() => refetch()}
            disabled={isRefetching}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 transition-colors"
          >
            {isRefetching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white overflow-hidden">
      {/* Top bar */}
      <div className="flex items-center justify-between px-4 py-3 bg-slate-900 border-b border-slate-800 z-10">
        <div className="flex items-center gap-3">
          <Logo asLink={false} size={26} light />
          <div>
            <p className="text-sm font-semibold truncate max-w-[200px] md:max-w-none">{caseName}</p>
            <p className="text-xs text-slate-400">Shared on DynaX</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={cn('hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium', perm.color)}>
            <PermIcon className="w-3.5 h-3.5" />
            {perm.label}
          </span>
          {isLoggedIn && deviceId && (
            <button
              onClick={() => { setShowInvite((v) => !v); setShowComments(false); setShowProps(false); }}
              className={cn('flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                showInvite ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700')}
            >
              <UserPlus className="w-3.5 h-3.5" />
              Invite
            </button>
          )}
          {canAnnotate && isLoggedIn && (
            <button
              onClick={() => { setShowProps((v) => !v); setShowComments(false); setShowInvite(false); }}
              className={cn('flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                showProps ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700')}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Edit
            </button>
          )}
          {(canComment && isLoggedIn) || isGuestCommenter ? (
            <button
              onClick={() => { setShowComments(!showComments); setShowProps(false); setShowInvite(false); }}
              className={cn('flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
                showComments ? 'bg-purple-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700')}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              Comments{comments ? ` (${comments.length})` : ''}
            </button>
          ) : null}
        </div>
      </div>

      {permission === 'view' && (
        <div className="flex items-center gap-2 px-4 py-2 bg-slate-800/50 border-b border-slate-700 text-xs text-slate-400">
          <Lock className="w-3.5 h-3.5" />
          You have view-only access to this scan.
        </div>
      )}

      {/* Guests can't place annotation pins — hide the Annotate button
          entirely (handled by `canAnnotate && isLoggedIn` above) and explain
          why instead of leaving it silently absent. */}
      {!isLoggedIn && canAnnotate && (
        <div className="flex items-center gap-2 px-4 py-2 bg-slate-800/50 border-b border-slate-700 text-xs text-slate-400">
          <Lock className="w-3.5 h-3.5" />
          Sign in to add annotation pins.
        </div>
      )}

      {needsAuthPrompt && (
        <div className="flex flex-col gap-2 px-4 py-3 bg-blue-950/40 border-b border-blue-900/60">
          <div className="flex items-center gap-2 text-sm font-medium text-blue-200">
            <Lock className="w-4 h-4 flex-shrink-0" />
            Sign in to add comments and annotations
          </div>
          <div className="flex items-center gap-2">
            <Link
              href={`/auth/login?redirect=${encodeURIComponent(redirectTarget)}`}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
            >
              Sign In
            </Link>
            <Link
              href={`/auth/register?redirect=${encodeURIComponent(redirectTarget)}&role=prosthetist`}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
            >
              Create Account
            </Link>
          </div>
          <p className="text-xs text-blue-300/80">
            Already have an account? Your annotations will be saved to this case automatically after signing in.
          </p>
        </div>
      )}

      {isGuestCommenter && editingGuestIdentity && (
        <div className="flex flex-col gap-2.5 px-4 py-3 bg-blue-950/40 border-b border-blue-900/60">
          <div className="flex items-center gap-2 text-sm font-medium text-blue-200">
            <MessageCircle className="w-4 h-4 flex-shrink-0" />
            Leave a comment as guest
          </div>
          <div className="grid sm:grid-cols-2 gap-2 max-w-xl">
            <input
              type="text"
              value={guestNameInput}
              onChange={(e) => setGuestNameInput(e.target.value)}
              placeholder="Dr. John Smith"
              className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-blue-600"
            />
            <input
              type="email"
              value={guestEmailInput}
              onChange={(e) => setGuestEmailInput(e.target.value)}
              placeholder="john@clinic.com"
              className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-blue-600"
            />
          </div>
          <div>
            <button
              onClick={confirmGuestIdentity}
              disabled={!guestNameInput.trim() || !guestEmailInput.trim()}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white transition-colors"
            >
              Continue
            </button>
          </div>
          <p className="text-xs text-blue-300/80">
            Have a DynaX account?{' '}
            <Link href={`/auth/login?redirect=${encodeURIComponent(redirectTarget)}`} className="underline hover:text-blue-200">
              Sign in
            </Link>{' '}
            for full access including annotation pins.
          </p>
        </div>
      )}

      <div className="relative flex-1 overflow-hidden">
        {/* 3D viewer (always full-size; panels overlay it) */}
        <div className="absolute inset-0">
          {modelUrl ? (
            <ModelViewer modelUrl={modelUrl} readOnly={!canAnnotate} params={viewParams} />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-center px-6">
              <p className="text-slate-400 text-sm max-w-xs">
                This shared record has no 3D model attached.
              </p>
            </div>
          )}
        </div>

        {/* Properties / editing panel (annotate permission) */}
        {showProps && canAnnotate && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm">Edit &amp; Annotate</h3>
              <button onClick={() => setShowProps(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <SToggle label="Wireframe" value={viewParams.wireframe} onChange={(v) => setParam('wireframe', v)} />
              <div>
                <label className="text-xs text-slate-400 block mb-1.5">Surface colour</label>
                <input type="color" value={viewParams.modelColor}
                  onChange={(e) => setParam('modelColor', e.target.value)}
                  className="w-full h-9 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer" />
              </div>
              <SSlider label="Opacity" value={viewParams.opacity} min={0.1} max={1} step={0.05}
                display={`${Math.round(viewParams.opacity * 100)}%`} onChange={(v) => setParam('opacity', v)} />
              <SSlider label="Scale" value={viewParams.scale} min={0.2} max={3} step={0.1}
                display={`${viewParams.scale.toFixed(1)}×`} onChange={(v) => setParam('scale', v)} />
              <SSlider label="Rotation" value={viewParams.rotationY} min={0} max={Math.PI * 2} step={0.05}
                display={`${Math.round((viewParams.rotationY * 180) / Math.PI)}°`} onChange={(v) => setParam('rotationY', v)} />
              <SSlider label="Light" value={viewParams.lightIntensity} min={0.2} max={2.5} step={0.1}
                display={viewParams.lightIntensity.toFixed(1)} onChange={(v) => setParam('lightIntensity', v)} />
              <SToggle label="Auto-rotate" value={viewParams.autoRotate} onChange={(v) => setParam('autoRotate', v)} />
              <button
                onClick={() => setViewParams(DEFAULT_PARAMS)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium bg-slate-700 hover:bg-slate-600 text-slate-200 transition-colors"
              >
                <RotateCw className="w-3.5 h-3.5" /> Reset view
              </button>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Adjust the model to highlight areas. Leave a comment to send your notes back to the owner.
              </p>
            </div>
          </div>
        )}

        {/* Invite collaborator panel */}
        {showInvite && isLoggedIn && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm">Invite Collaborator</h3>
              <button onClick={() => setShowInvite(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {inviteSent && (
                <div className="bg-emerald-950/40 border border-emerald-900/60 text-emerald-300 text-xs rounded-lg px-3 py-2">
                  Invitation sent.
                </div>
              )}
              <div>
                <label className="text-xs text-slate-400 block mb-1.5">Email</label>
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="colleague@clinic.com"
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-200 placeholder-slate-500 outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1.5">Can</label>
                <select
                  value={invitePermission}
                  onChange={(e) => setInvitePermission(e.target.value as 'comment' | 'annotate' | 'full')}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-200 outline-none focus:border-emerald-600"
                >
                  <option value="comment">Comment</option>
                  <option value="annotate">Comment &amp; annotate</option>
                  <option value="full">Full access</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1.5">Note (optional)</label>
                <textarea
                  value={inviteMessage}
                  onChange={(e) => setInviteMessage(e.target.value)}
                  placeholder="Optional message…"
                  rows={3}
                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-200 placeholder-slate-500 outline-none resize-none focus:border-emerald-600"
                />
              </div>
              <button
                onClick={sendInvite}
                disabled={!inviteEmail.trim() || createInvitation.isPending}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-700 text-white transition-colors"
              >
                {createInvitation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                Send Invitation
              </button>
              {createInvitation.isError && (
                <p className="text-xs text-red-400">Could not send invitation. You may not have permission to invite on this case.</p>
              )}
            </div>
          </div>
        )}

        {/* Comments sidebar */}
        {showComments && ((canComment && isLoggedIn) || isGuestCommenter) && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm">Comments</h3>
              <button onClick={() => setShowComments(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {comments && comments.length > 0 ? (
                comments.map((c) => (
                  <div key={c.id} className="bg-slate-700 rounded-xl px-3 py-2.5">
                    <p className="text-xs font-semibold text-slate-300 mb-1 flex items-center gap-1.5">
                      {c.is_guest ? <UserCircle className="w-3 h-3 text-slate-400" /> : null}
                      {c.is_guest ? c.guest_name : c.author_name}
                      {c.is_guest ? (
                        <span className="px-1.5 py-0.5 rounded bg-slate-600 text-slate-300 text-[10px] font-medium">Guest</span>
                      ) : (
                        <span className="text-slate-500 font-normal">· {c.author_role}</span>
                      )}
                    </p>
                    <p className="text-xs text-slate-200 leading-relaxed">{c.content}</p>
                    <p className="text-[10px] text-slate-500 mt-1">{format(new Date(c.created_at), 'MMM d, h:mm a')}</p>
                  </div>
                ))
              ) : (
                <p className="text-sm text-slate-500 text-center py-10">No comments yet.</p>
              )}
            </div>

            {isLoggedIn && (
              <div className="p-3 border-t border-slate-700">
                <div className="flex items-end gap-2 bg-slate-900 rounded-xl border border-slate-700 px-3 py-2">
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitComment(); } }}
                    placeholder="Leave a comment…"
                    rows={2}
                    className="flex-1 bg-transparent text-xs text-slate-200 placeholder-slate-500 outline-none resize-none"
                  />
                  <button
                    onClick={submitComment}
                    disabled={!text.trim() || addComment.isPending}
                    className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-700 flex items-center justify-center flex-shrink-0 transition-colors"
                  >
                    {addComment.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            )}

            {isGuestCommenter && guestIdentity && !editingGuestIdentity && (
              <div className="p-3 border-t border-slate-700">
                <div className="flex items-center justify-between mb-1.5 px-0.5">
                  <p className="text-[11px] text-slate-400">
                    Commenting as <span className="text-slate-200 font-medium">{guestIdentity.name}</span>
                  </p>
                  <button onClick={startEditGuestIdentity} className="text-[11px] text-blue-400 hover:underline">
                    Edit
                  </button>
                </div>
                <div className="flex items-end gap-2 bg-slate-900 rounded-xl border border-slate-700 px-3 py-2">
                  <textarea
                    value={guestText}
                    onChange={(e) => setGuestText(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitGuestComment(); } }}
                    placeholder="Type your comment…"
                    rows={2}
                    maxLength={2000}
                    className="flex-1 bg-transparent text-xs text-slate-200 placeholder-slate-500 outline-none resize-none"
                  />
                  <button
                    onClick={submitGuestComment}
                    disabled={!guestText.trim() || addGuestComment.isPending}
                    className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-700 flex items-center justify-center flex-shrink-0 transition-colors"
                  >
                    {addGuestComment.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                  </button>
                </div>
                {addGuestComment.isError && (
                  <p className="text-[11px] text-red-400 mt-1.5">
                    {(addGuestComment.error as Error)?.message || 'Could not post comment. Please try again.'}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SSlider({ label, value, min, max, step, display, onChange }: {
  label: string; value: number; min: number; max: number; step: number; display: string;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="text-xs text-slate-400">{label}</label>
        <span className="text-xs text-slate-300 font-medium">{display}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-indigo-500 cursor-pointer"
      />
    </div>
  );
}

function SToggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!value)}
      className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 hover:border-slate-600 transition-colors"
    >
      <span className="text-xs text-slate-300">{label}</span>
      <span className={cn('w-9 h-5 rounded-full transition-colors relative', value ? 'bg-indigo-500' : 'bg-slate-600')}>
        <span className={cn('absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all', value ? 'left-[18px]' : 'left-0.5')} />
      </span>
    </button>
  );
}