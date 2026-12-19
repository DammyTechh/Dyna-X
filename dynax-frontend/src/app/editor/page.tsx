'use client';

import { useState, useRef, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Share2, MessageCircle, ZoomIn, ZoomOut, RotateCcw, Download,
  Eye, Edit3, Layers, X, Send, Copy, Check, SlidersHorizontal,
  Link as LinkIcon, Loader2, ArrowLeft, Upload, Camera, Grid3x3, RotateCw, ScanLine,
  Ruler, CircleDot, Trash2, MapPin, Plus, FileText, Bell, Activity, ShieldCheck,
  Monitor, ExternalLink, Sparkles,
} from 'lucide-react';
import { STUDIO_URL, STUDIO_DESKTOP_URL, canLaunchStudioDesktop } from '@/lib/studio';
import Link from 'next/link';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { tokenStore } from '@/lib/api';
import { Logo } from '@/components/brand/Logo';
import {
  useDeviceComments, useAddDeviceComment, useCreateDeviceShareById, useCreateDeviceMeasurement, useDeleteComment,
  useAddCommentReply, useUpdateCommentStatus, type CommentStatus,
  useDeviceActivity, useDeviceApproval, useApproveDevice,
  useNotifications, useUnreadCount, useMarkAllRead,
} from '@/hooks/useApi';
import { uploadScan, storageConfigured } from '@/lib/storage';
import dynamic from 'next/dynamic';
import {
  type ViewerHandle, type ViewerParams, type Measurement, type MeasureMode, type Vec3Like,
} from '@/components/3d/ModelViewer';

// Three.js viewer is heavy and browser-only — load it client-side to avoid
// any SSR/hydration issues affecting the rest of the editor UI.
const ModelViewer = dynamic(() => import('@/components/3d/ModelViewer'), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center bg-slate-900">
      <Loader2 className="h-8 w-8 animate-spin text-blue-400" />
    </div>
  ),
});

const ACCEPTED_3D = '.glb,.gltf,.stl,.obj';

const DEFAULT_PARAMS: ViewerParams = {
  wireframe: false,
  modelColor: '#94a3b8',
  opacity: 1,
  scale: 1,
  rotationY: 0,
  autoRotate: false,
  background: '#0f172a',
  showGrid: false,
  lightIntensity: 1,
};

const SWATCHES = ['#94a3b8', '#2563eb', '#0d9488', '#f59e0b', '#ef4444', '#a855f7', '#e2e8f0', '#1e293b'];

type Permission = 'view' | 'comment' | 'annotate';

interface ShareLink {
  id: string;
  token: string;
  permission: Permission;
  url: string;
  expires_at?: string;
  created_at: string;
}

interface Comment {
  id: string;
  author_name: string;
  author_role: string;
  content: string;
  created_at: string;
  is_own: boolean;
  // Present only for spatial annotations pinned to a point on the mesh.
  position_x?: number; position_y?: number; position_z?: number;
  normal_x?: number; normal_y?: number; normal_z?: number;
  status: CommentStatus;
  replies: Comment[];
}

function EditorInner() {
  const role = tokenStore.getRole() || 'professional';
  const searchParams = useSearchParams();
  const [deviceId, setDeviceId] = useState<string | undefined>(searchParams.get('device') || undefined);

  // Server-backed collaboration when a device is in context.
  const { data: serverComments } = useDeviceComments(deviceId);
  const addCommentMut = useAddDeviceComment(deviceId);
  const deleteCommentMut = useDeleteComment();
  const addReplyMut = useAddCommentReply();
  const updateStatusMut = useUpdateCommentStatus();
  const { data: activity } = useDeviceActivity(deviceId);
  const { data: approval } = useDeviceApproval(deviceId);
  const approveMut = useApproveDevice();
  const { data: notifData } = useNotifications();
  const { data: unreadData } = useUnreadCount();
  const markAllReadMut = useMarkAllRead();
  const canApprove = role === 'prosthetist' || role === 'orthotist' || role === 'admin';
  const createShareMut = useCreateDeviceShareById();
  const createDeviceMut = useCreateDeviceMeasurement();
  const viewerRef = useRef<ViewerHandle>(null);
  const [params, setParams] = useState<ViewerParams>(DEFAULT_PARAMS);
  const [showProps, setShowProps] = useState(false);
  const [modelStats, setModelStats] = useState<{ vertices: number; triangles: number } | null>(null);
  const setParam = <K extends keyof ViewerParams>(k: K, v: ViewerParams[K]) =>
    setParams((prev) => ({ ...prev, [k]: v }));
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showShare, setShowShare] = useState(false);
  const [showComments, setShowComments] = useState(false);
  const [showMeasure, setShowMeasure] = useState(false);
  const [measureMode, setMeasureMode] = useState<MeasureMode>('none');
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [showAnnotations, setShowAnnotations] = useState(false);
  const [pendingAnnotation, setPendingAnnotation] = useState<{ position: Vec3Like; normal: Vec3Like } | null>(null);
  const [annotationText, setAnnotationText] = useState('');
  const [shareLinks, setShareLinks] = useState<ShareLink[]>([]);
  const [permission, setPermission] = useState<Permission>('comment');
  const [allowGuestComments, setAllowGuestComments] = useState(false);
  const [generatingLink, setGeneratingLink] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [commentText, setCommentText] = useState('');
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CommentStatus>('all');
  const [showActivity, setShowActivity] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showApprove, setShowApprove] = useState(false);
  const [approvalNotes, setApprovalNotes] = useState('');
  const [showMentions, setShowMentions] = useState(false);

  // When a device is in context, mirror server comments into the panel.
  useEffect(() => {
    if (deviceId && Array.isArray(serverComments)) {
      setComments(
        serverComments.map((c) => ({
          id: c.id,
          author_name: c.author_name,
          author_role: c.author_role,
          content: c.content,
          created_at: c.created_at,
          is_own: c.author_role === role,
          position_x: c.position_x, position_y: c.position_y, position_z: c.position_z,
          normal_x: c.normal_x, normal_y: c.normal_y, normal_z: c.normal_z,
          status: c.status || 'open',
          replies: (c.replies || []).map((r) => ({
            id: r.id, author_name: r.author_name, author_role: r.author_role, content: r.content,
            created_at: r.created_at, is_own: r.author_role === role, status: r.status || 'open', replies: [],
          })),
        })),
      );
    }
  }, [deviceId, serverComments, role]);

  // Switching away from annotate mode (e.g. picking Distance instead) leaves
  // the pin unsaved in the viewer — discard the matching popup state too.
  useEffect(() => {
    if (measureMode !== 'annotate') {
      setPendingAnnotation(null);
      setAnnotationText('');
    }
  }, [measureMode]);

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ok = /\.(glb|gltf|stl|obj)$/i.test(file.name);
    if (!ok) {
      toast.error('Unsupported file. Use GLB, GLTF, STL or OBJ.');
      return;
    }
    setUploadedFile(file);
    toast.success(`Loaded ${file.name}`);
  };

  const generateShareLink = async () => {
    setGeneratingLink(true);
    try {
      let targetDeviceId = deviceId;

      // Standalone editor: publish the imported scan so others can open it.
      if (!targetDeviceId) {
        if (!uploadedFile) {
          toast.error('Import a scan first, then share it.');
          return;
        }
        if (!storageConfigured()) {
          toast.error('Storage isn’t configured yet — run the storage migration and set Supabase env vars.');
          return;
        }
        const ownerId = tokenStore.getUserId();
        if (!ownerId) {
          toast.error('Could not identify your account — please sign in again.');
          return;
        }
        toast.message('Uploading scan…');
        const modelUrl = await uploadScan(uploadedFile);
        const device = await createDeviceMut.mutateAsync({
          patient_id: ownerId, // scan is owned by you; no patient needed to share
          device_type: '3d_scan',
          body_region: 'general',
          measurements: {},
          notes: uploadedFile.name,
          model_3d_url: modelUrl,
        });
        targetDeviceId = device.id;
        setDeviceId(device.id); // adopt it so comments persist too
      }

      const share = await createShareMut.mutateAsync({
        deviceId: targetDeviceId!, permission,
        allowGuestComments: permission !== 'view' && allowGuestComments,
      });
      const base = process.env.NEXT_PUBLIC_APP_URL || window.location.origin;
      const newLink: ShareLink = {
        id: share.id,
        token: share.token,
        permission: (share.permission as Permission) || permission,
        url: `${base}/share/${share.token}`,
        created_at: share.created_at,
      };
      setShareLinks((prev) => [newLink, ...prev]);
      toast.success('Share link created — any professional with the link can open this scan.');
    } catch (e) {
      toast.error((e as Error).message || 'Could not create share link');
    } finally {
      setGeneratingLink(false);
    }
  };

  const copyLink = (link: ShareLink) => {
    navigator.clipboard.writeText(link.url);
    setCopiedId(link.id);
    setTimeout(() => setCopiedId(null), 2000);
    toast.success('Link copied!');
  };

  const addComment = () => {
    if (!commentText.trim()) return;
    if (deviceId) {
      addCommentMut.mutate({ content: commentText.trim() }, {
        onError: () => toast.error('Could not post comment'),
      });
      setCommentText('');
      return;
    }
    const newComment: Comment = {
      id: Date.now().toString(),
      author_name: 'You',
      author_role: role,
      content: commentText.trim(),
      created_at: new Date().toISOString(),
      is_own: true,
      status: 'open',
      replies: [],
    };
    setComments((prev) => [...prev, newComment]);
    setCommentText('');
  };

  const toggleDistanceMode = () => {
    if (measureMode === 'distance') viewerRef.current?.stopMeasurementMode();
    else viewerRef.current?.startDistanceMeasurement();
  };

  const toggleCircumferenceMode = () => {
    if (measureMode === 'circumference') viewerRef.current?.stopMeasurementMode();
    else viewerRef.current?.startCircumferenceMeasurement();
  };

  const removeMeasurement = (id: string) => viewerRef.current?.removeMeasurement(id);

  const clearAllMeasurements = () => viewerRef.current?.clearMeasurements();

  const exportAnnotationReport = async () => {
    const { jsPDF } = await import('jspdf');
    const autoTable = (await import('jspdf-autotable')).default;
    const doc = new jsPDF();
    const deviceName = uploadedFile?.name || 'DynaX 3D Scan';
    const dateStr = format(new Date(), 'd MMM yyyy');

    doc.setFontSize(16);
    doc.text(deviceName, 14, 18);
    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.text(`Patient reference: ${deviceId || '—'}`, 14, 25);
    doc.text(`Date: ${dateStr}`, 14, 30);

    const shot = viewerRef.current?.getSnapshotDataUrl();
    let y = 38;
    if (shot) {
      doc.addImage(shot, 'PNG', 14, y, 180, 100);
      y += 106;
    }

    autoTable(doc, {
      startY: y,
      head: [['#', 'Note', 'Author', 'Status', 'Date']],
      body: annotationComments.map((c, i) => [
        String(i + 1), c.content, c.author_name,
        c.status === 'in_progress' ? 'In Progress' : c.status === 'resolved' ? 'Resolved' : 'Open',
        format(new Date(c.created_at), 'd MMM yyyy'),
      ]),
    });

    let finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable?.finalY || y;
    if (measurements.length > 0) {
      finalY += 8;
      doc.setFontSize(11);
      doc.setTextColor(0);
      doc.text('Measurements', 14, finalY);
      autoTable(doc, {
        startY: finalY + 4,
        head: [['Type', 'Value']],
        body: measurements.map((m) => [m.type === 'distance' ? 'Distance' : 'Circumference', `${m.valueMm.toFixed(1)} mm`]),
      });
      finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable?.finalY || finalY;
    }

    if (approval) {
      finalY += 10;
      doc.setFontSize(10);
      doc.setTextColor(22, 101, 52);
      doc.text(`Approved for fabrication on ${format(new Date(approval.approved_at), 'd MMM yyyy')}`, 14, finalY);
    }

    const safeName = deviceName.replace(/\.[^.]+$/, '').replace(/[^a-z0-9]+/gi, '_');
    doc.save(`${safeName}_annotation_report_${format(new Date(), 'yyyy-MM-dd')}.pdf`);
  };

  const copyAllMeasurements = () => {
    if (measurements.length === 0) return;
    const text = measurements
      .map((m) => `${m.type === 'distance' ? 'Distance' : 'Circumference'}: ${m.valueMm.toFixed(1)} mm`)
      .join('\n');
    navigator.clipboard.writeText(text);
    toast.success('Measurements copied!');
  };

  const collaboratorNames = Array.from(new Set(comments.map((c) => c.author_name).filter((n) => n && n !== 'You')));
  const mentionQuery = commentText.match(/@([\w.-]*)$/)?.[1];
  const mentionSuggestions = mentionQuery !== undefined
    ? collaboratorNames.filter((n) => n.toLowerCase().startsWith(mentionQuery.toLowerCase()))
    : [];
  const insertMention = (name: string) => {
    setCommentText((prev) => prev.replace(/@([\w.-]*)$/, `@${name} `));
    setShowMentions(false);
  };

  const annotationComments = comments.filter((c) => c.position_x != null);
  const filteredAnnotations = statusFilter === 'all'
    ? annotationComments
    : annotationComments.filter((c) => c.status === statusFilter);
  const selectedThread = annotationComments.find((c) => c.id === selectedThreadId) || null;

  const statusDot: Record<CommentStatus, string> = { open: 'bg-red-500', in_progress: 'bg-yellow-400', resolved: 'bg-green-500' };
  const statusLabel: Record<CommentStatus, string> = { open: 'Open', in_progress: 'In Progress', resolved: 'Resolved' };

  const changeAnnotationStatus = (commentId: string, status: CommentStatus) => {
    if (approval) {
      toast.error('This case is approved for fabrication — annotation status is locked.');
      return;
    }
    if (!deviceId) {
      setComments((prev) => prev.map((c) => (c.id === commentId ? { ...c, status } : c)));
      return;
    }
    updateStatusMut.mutate({ deviceId, commentId, status }, {
      onError: () => toast.error('Could not update status'),
    });
  };

  const sendReply = () => {
    if (!selectedThreadId || !replyText.trim()) return;
    if (!deviceId) {
      setComments((prev) => prev.map((c) => (c.id === selectedThreadId ? {
        ...c,
        replies: [...c.replies, {
          id: Date.now().toString(), author_name: 'You', author_role: role, content: replyText.trim(),
          created_at: new Date().toISOString(), is_own: true, status: 'open', replies: [],
        }],
      } : c)));
      setReplyText('');
      return;
    }
    addReplyMut.mutate({ deviceId, commentId: selectedThreadId, content: replyText.trim() }, {
      onError: () => toast.error('Could not post reply'),
      onSuccess: () => setReplyText(''),
    });
  };

  const startAddAnnotation = () => {
    if (approval) {
      toast.error('This case is approved for fabrication and locked for new annotations.');
      return;
    }
    if (measureMode === 'annotate') viewerRef.current?.stopMeasurementMode();
    else viewerRef.current?.startAnnotationMode();
  };

  const handleAnnotationPlaced = (position: Vec3Like, normal: Vec3Like) => {
    setPendingAnnotation({ position, normal });
    setAnnotationText('');
  };

  const cancelAnnotation = () => {
    viewerRef.current?.cancelPendingAnnotation();
    setPendingAnnotation(null);
    setAnnotationText('');
  };

  const saveAnnotation = async () => {
    if (!pendingAnnotation || !annotationText.trim()) return;
    const { position, normal } = pendingAnnotation;
    const payload = {
      content: annotationText.trim(),
      position_x: position.x, position_y: position.y, position_z: position.z,
      normal_x: normal.x, normal_y: normal.y, normal_z: normal.z,
    };

    if (deviceId) {
      try {
        const saved = await addCommentMut.mutateAsync(payload);
        viewerRef.current?.confirmPendingAnnotation(saved.id);
      } catch {
        toast.error('Could not save annotation');
        return;
      }
    } else {
      // No device yet (scan hasn't been shared/adopted) — keep it local,
      // same fallback the plain-text comment panel already uses.
      const id = Date.now().toString();
      setComments((prev) => [...prev, {
        id, author_name: 'You', author_role: role, content: payload.content,
        created_at: new Date().toISOString(), is_own: true,
        position_x: payload.position_x, position_y: payload.position_y, position_z: payload.position_z,
        normal_x: payload.normal_x, normal_y: payload.normal_y, normal_z: payload.normal_z,
        status: 'open', replies: [],
      }]);
      viewerRef.current?.confirmPendingAnnotation(id);
    }
    setPendingAnnotation(null);
    setAnnotationText('');
  };

  const removeAnnotation = (id: string) => {
    viewerRef.current?.removeAnnotationPin(id);
    setComments((prev) => prev.filter((c) => c.id !== id));
    if (deviceId) {
      deleteCommentMut.mutate({ deviceId, commentId: id }, {
        onError: () => toast.error('Could not delete annotation — it may reappear on reload'),
      });
    }
  };

  const flyToAnnotation = (id: string) => viewerRef.current?.flyToAnnotation(id);

  const PERM_OPTIONS: { value: Permission; label: string; desc: string; icon: React.ElementType }[] = [
    { value: 'view', label: 'View only', desc: 'Can see the model, no editing', icon: Eye },
    { value: 'comment', label: 'Comment', desc: 'Can view and add comments', icon: MessageCircle },
    { value: 'annotate', label: 'Annotate & Edit', desc: 'Full editing and annotation access', icon: Edit3 },
  ];

  return (
    <div className="flex flex-col h-screen bg-slate-900 text-white overflow-hidden">
      {/* Top bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap px-4 py-3 bg-slate-900 border-b border-slate-800 z-10">
        <div className="flex items-center gap-3">
          <Link href="/dashboard/professional" className="text-slate-400 hover:text-white transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <Logo size={28} asLink={false} light />
          <div className="min-w-0">
            <p className="text-sm font-semibold">3D Scan Editor</p>
            <p className="hidden sm:block text-xs text-slate-400 truncate max-w-[220px]">
              {uploadedFile ? uploadedFile.name : 'Import a scan to begin'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap justify-end">
          {/* Take a scan (opens the DynaX Scanner) */}
          <Link
            href="/scanner"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-teal-600 text-white hover:bg-teal-500 transition-colors"
          >
            <ScanLine className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Take a Scan</span>
          </Link>

          {/* Import scan */}
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_3D}
            onChange={onPickFile}
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 transition-colors"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Import</span>
          </button>

          {/* Wireframe toggle */}
          <button
            onClick={() => setParam('wireframe', !params.wireframe)}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              params.wireframe ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <Layers className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Wireframe</span>
          </button>

          {/* Properties / editing parameters */}
          <button
            onClick={() => { setShowProps((v) => !v); setShowShare(false); setShowComments(false); setShowMeasure(false); setShowAnnotations(false); }}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              showProps ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Properties</span>
          </button>

          {/* Measurements */}
          <button
            onClick={() => { setShowMeasure(!showMeasure); setShowShare(false); setShowProps(false); setShowComments(false); setShowAnnotations(false); }}
            className={cn(
              'relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              showMeasure || measureMode === 'distance' || measureMode === 'circumference' ? 'bg-orange-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <Ruler className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Measurements</span>
            {measurements.length > 0 && (
              <span className="w-4 h-4 rounded-full bg-blue-500 text-white text-[10px] flex items-center justify-center font-bold">
                {measurements.length}
              </span>
            )}
          </button>

          {/* Annotations */}
          <button
            onClick={() => { setShowAnnotations(!showAnnotations); setShowShare(false); setShowProps(false); setShowComments(false); setShowMeasure(false); }}
            className={cn(
              'relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              showAnnotations || measureMode === 'annotate' ? 'bg-yellow-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <MapPin className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Annotations</span>
            {annotationComments.length > 0 && (
              <span className="w-4 h-4 rounded-full bg-blue-500 text-white text-[10px] flex items-center justify-center font-bold">
                {annotationComments.length}
              </span>
            )}
          </button>

          {/* Comments */}
          <button
            onClick={() => { setShowComments(!showComments); setShowShare(false); setShowProps(false); setShowMeasure(false); setShowAnnotations(false); }}
            className={cn(
              'relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              showComments ? 'bg-purple-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Comments</span>
            {comments.length > 0 && (
              <span className="w-4 h-4 rounded-full bg-blue-500 text-white text-[10px] flex items-center justify-center font-bold">
                {comments.length}
              </span>
            )}
          </button>

          {/* Activity */}
          <button
            onClick={() => { setShowActivity(!showActivity); setShowShare(false); setShowComments(false); setShowProps(false); setShowMeasure(false); setShowAnnotations(false); }}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              showActivity ? 'bg-teal-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <Activity className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Activity</span>
          </button>

          {/* Approve for fabrication */}
          {canApprove && (
            <button
              onClick={() => setShowApprove(!showApprove)}
              disabled={!deviceId}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-40',
                approval ? 'bg-green-700 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              )}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{approval ? 'Approved' : 'Approve'}</span>
            </button>
          )}

          {/* Notifications */}
          <div className="relative">
            <button
              onClick={() => setShowNotifications(!showNotifications)}
              className="relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-300 hover:bg-slate-700 transition-colors"
            >
              <Bell className="w-3.5 h-3.5" />
              {!!unreadData?.unread_count && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-red-500 text-white text-[9px] flex items-center justify-center font-bold">
                  {unreadData.unread_count}
                </span>
              )}
            </button>
            {showNotifications && (
              <div className="absolute right-0 top-full mt-2 z-50 w-72 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
                <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700">
                  <span className="text-xs font-semibold text-slate-200">
                    🔔 {unreadData?.unread_count || 0} new notifications
                  </span>
                  <button onClick={() => markAllReadMut.mutate()} className="text-[11px] text-blue-400 hover:text-blue-300">
                    Mark all as read
                  </button>
                </div>
                <div className="max-h-72 overflow-y-auto">
                  {(notifData?.data || []).length === 0 ? (
                    <p className="text-xs text-slate-500 px-3 py-4 text-center">No notifications yet</p>
                  ) : (
                    (notifData?.data || []).map((n) => (
                      <div key={n.id} className="px-3 py-2 border-b border-slate-700/60 last:border-0">
                        <p className="text-xs text-slate-200">{n.title}</p>
                        <p className="text-[10px] text-slate-500 mt-0.5">{format(new Date(n.created_at), 'd MMM, HH:mm')}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Share */}
          <button
            onClick={() => { setShowShare(!showShare); setShowComments(false); setShowProps(false); setShowMeasure(false); setShowAnnotations(false); }}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
              showShare ? 'bg-green-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            )}
          >
            <Share2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Share</span>
          </button>

          {/* Download / Export */}
          <button
            onClick={() => viewerRef.current?.exportGLB(
              uploadedFile ? uploadedFile.name.replace(/\.[^.]+$/, '') + '.glb' : 'dynax-model.glb'
            )}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-300 hover:bg-slate-700 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Export</span>
          </button>

          {/* Do more in DynaX Studio */}
          <StudioMenu />
        </div>
      </div>

      <div className="relative flex-1 overflow-hidden">
        {/* 3D Canvas (always full-size; panels overlay it) */}
        <div className="absolute inset-0">
          <ModelViewer
            apiRef={viewerRef}
            uploadedFile={uploadedFile}
            readOnly={false}
            params={params}
            onLoaded={setModelStats}
            onMeasurementsChange={setMeasurements}
            onMeasureModeChange={setMeasureMode}
            onAnnotationPlaced={handleAnnotationPlaced}
            annotations={annotationComments}
          />

          {/* Empty-state hint when nothing imported */}
          {!uploadedFile && (
            <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 text-center">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="pointer-events-auto inline-flex items-center gap-2 rounded-xl bg-slate-800/80 px-4 py-2.5 text-sm font-medium text-slate-200 backdrop-blur border border-slate-700 hover:bg-slate-700"
              >
                <Upload className="h-4 w-4" /> Import a scan (GLB, GLTF, STL, OBJ)
              </button>
              <p className="mt-2 text-xs text-slate-500">A sample limb is shown for reference</p>
            </div>
          )}

          {/* Canvas controls overlay */}
          <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-slate-800/80 backdrop-blur rounded-xl px-3 py-2 border border-slate-700">
            <button onClick={() => viewerRef.current?.zoomIn()} className="w-8 h-8 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors" title="Zoom in">
              <ZoomIn className="w-4 h-4" />
            </button>
            <button onClick={() => viewerRef.current?.zoomOut()} className="w-8 h-8 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors" title="Zoom out">
              <ZoomOut className="w-4 h-4" />
            </button>
            <div className="w-px h-5 bg-slate-600" />
            <button onClick={() => viewerRef.current?.resetView()} className="w-8 h-8 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors" title="Reset camera">
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              onClick={() => setParam('autoRotate', !params.autoRotate)}
              className={cn('w-8 h-8 rounded-lg flex items-center justify-center transition-colors', params.autoRotate ? 'bg-blue-600 text-white' : 'hover:bg-slate-700')}
              title="Auto-rotate"
            >
              <RotateCw className="w-4 h-4" />
            </button>
            <div className="w-px h-5 bg-slate-600" />
            <button onClick={() => viewerRef.current?.snapshot()} className="w-8 h-8 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors" title="Save snapshot (PNG)">
              <Camera className="w-4 h-4" />
            </button>
            <button onClick={exportAnnotationReport} className="w-8 h-8 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors" title="Export annotation report (PDF)">
              <FileText className="w-4 h-4" />
            </button>
          </div>

          {/* Model info badge */}
          <div className="absolute top-4 left-4 bg-slate-800/80 backdrop-blur rounded-xl px-4 py-2 border border-slate-700 text-xs">
            <p className="font-medium text-slate-200">{uploadedFile ? uploadedFile.name : 'Sample geometry'}</p>
            <p className="text-slate-400">
              {uploadedFile ? `${(uploadedFile.size / 1024 / 1024).toFixed(2)} MB` : 'Import a scan to replace'}
            </p>
            {modelStats && (
              <p className="text-slate-500 mt-0.5">
                {modelStats.triangles.toLocaleString()} tris · {modelStats.vertices.toLocaleString()} verts
              </p>
            )}
          </div>
        </div>

        {/* Properties / editing parameters panel */}
        {showProps && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-indigo-400" /> Model Properties
              </h3>
              <button onClick={() => setShowProps(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-6 text-sm">
              {/* Surface color */}
              <div>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Surface colour</p>
                <div className="flex flex-wrap gap-2">
                  {SWATCHES.map((c) => (
                    <button
                      key={c}
                      onClick={() => setParam('modelColor', c)}
                      style={{ background: c }}
                      className={cn('w-7 h-7 rounded-lg border-2 transition-transform hover:scale-110',
                        params.modelColor === c ? 'border-white' : 'border-transparent')}
                      title={c}
                    />
                  ))}
                  <label className="w-7 h-7 rounded-lg border-2 border-slate-600 overflow-hidden cursor-pointer relative" title="Custom colour">
                    <input type="color" value={params.modelColor}
                      onChange={(e) => setParam('modelColor', e.target.value)}
                      className="absolute inset-0 w-full h-full cursor-pointer opacity-0" />
                    <span className="absolute inset-0 flex items-center justify-center text-[9px] text-slate-300">＋</span>
                  </label>
                </div>
              </div>

              {/* Opacity */}
              <Slider label="Opacity" value={params.opacity} min={0.1} max={1} step={0.05}
                display={`${Math.round(params.opacity * 100)}%`}
                onChange={(v) => setParam('opacity', v)} />

              {/* Scale */}
              <Slider label="Scale" value={params.scale} min={0.2} max={3} step={0.05}
                display={`${params.scale.toFixed(2)}×`}
                onChange={(v) => setParam('scale', v)} />

              {/* Rotation */}
              <Slider label="Rotation (Y)" value={params.rotationY} min={0} max={Math.PI * 2} step={0.05}
                display={`${Math.round((params.rotationY * 180) / Math.PI)}°`}
                onChange={(v) => setParam('rotationY', v)} />

              {/* Lighting */}
              <Slider label="Lighting" value={params.lightIntensity} min={0} max={2} step={0.05}
                display={`${Math.round(params.lightIntensity * 100)}%`}
                onChange={(v) => setParam('lightIntensity', v)} />

              {/* Toggles */}
              <div className="space-y-2 pt-1">
                <Toggle label="Wireframe" icon={Layers} on={params.wireframe} onClick={() => setParam('wireframe', !params.wireframe)} />
                <Toggle label="Auto-rotate" icon={RotateCw} on={params.autoRotate} onClick={() => setParam('autoRotate', !params.autoRotate)} />
                <Toggle label="Show grid" icon={Grid3x3} on={params.showGrid} onClick={() => setParam('showGrid', !params.showGrid)} />
              </div>

              {/* Background */}
              <div>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Background</p>
                <div className="flex gap-2">
                  {['#0f172a', '#1e293b', '#000000', '#334155', '#f8fafc'].map((c) => (
                    <button key={c} onClick={() => setParam('background', c)} style={{ background: c }}
                      className={cn('flex-1 h-8 rounded-lg border-2', params.background === c ? 'border-indigo-400' : 'border-slate-700')} />
                  ))}
                </div>
              </div>

              {/* Reset all */}
              <button
                onClick={() => { setParams(DEFAULT_PARAMS); viewerRef.current?.resetView(); }}
                className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-700 transition-colors text-xs font-medium"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset all
              </button>
            </div>
          </div>
        )}

        {/* Measurements panel */}
        {showMeasure && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <Ruler className="w-4 h-4 text-orange-400" /> Measurements
              </h3>
              <button onClick={() => setShowMeasure(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-sm">
              <p className="text-[11px] text-slate-400 leading-relaxed bg-slate-900/60 rounded-xl p-3 border border-slate-700">
                Pick a tool, then click two points on the model for a distance, or one point for a
                circumference ring at that height. Click the tool again to stop.
              </p>

              {/* Mode buttons */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={toggleDistanceMode}
                  className={cn(
                    'flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold transition-colors',
                    measureMode === 'distance'
                      ? 'border-orange-500 bg-orange-500/10 text-orange-300'
                      : 'border-slate-700 text-slate-300 hover:border-slate-600'
                  )}
                >
                  <Ruler className="w-3.5 h-3.5" /> Distance
                </button>
                <button
                  onClick={toggleCircumferenceMode}
                  className={cn(
                    'flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold transition-colors',
                    measureMode === 'circumference'
                      ? 'border-blue-500 bg-blue-500/10 text-blue-300'
                      : 'border-slate-700 text-slate-300 hover:border-slate-600'
                  )}
                >
                  <CircleDot className="w-3.5 h-3.5" /> Circumference
                </button>
              </div>

              {/* Results list */}
              <div>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                  Results
                </p>
                {measurements.length === 0 ? (
                  <div className="flex flex-col items-center justify-center text-center py-8 text-slate-500">
                    <Ruler className="h-7 w-7 mb-2 text-slate-600" />
                    <p className="text-xs">No measurements yet</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {measurements.map((m) => {
                      const Icon = m.type === 'distance' ? Ruler : CircleDot;
                      return (
                        <div
                          key={m.id}
                          className="flex items-center gap-2 bg-slate-900 rounded-xl px-3 py-2 border border-slate-700"
                        >
                          <Icon className="w-3.5 h-3.5 flex-shrink-0" style={{ color: m.color }} />
                          <span className="flex-1 text-xs font-mono text-slate-200">
                            {m.valueMm.toFixed(1)} mm
                          </span>
                          <button
                            onClick={() => removeMeasurement(m.id)}
                            className="w-6 h-6 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors flex-shrink-0"
                            title="Remove"
                          >
                            <X className="w-3.5 h-3.5 text-slate-400" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Bulk actions */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  onClick={copyAllMeasurements}
                  disabled={measurements.length === 0}
                  className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-700 disabled:opacity-50 disabled:hover:bg-transparent transition-colors text-xs font-medium"
                >
                  <Copy className="w-3.5 h-3.5" /> Copy All
                </button>
                <button
                  onClick={clearAllMeasurements}
                  disabled={measurements.length === 0}
                  className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-slate-700 text-red-300 hover:bg-red-950/40 disabled:opacity-50 disabled:hover:bg-transparent transition-colors text-xs font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Clear All
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Annotations panel */}
        {showAnnotations && !selectedThreadId && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <MapPin className="w-4 h-4 text-yellow-400" /> Annotations
              </h3>
              <button onClick={() => setShowAnnotations(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-sm">
              <p className="text-[11px] text-slate-400 leading-relaxed bg-slate-900/60 rounded-xl p-3 border border-slate-700">
                Click &quot;Add Annotation&quot;, then click a point on the model to drop a pin and leave a note there.
              </p>

              <button
                onClick={startAddAnnotation}
                className={cn(
                  'w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold transition-colors',
                  measureMode === 'annotate'
                    ? 'border-yellow-500 bg-yellow-500/10 text-yellow-300'
                    : 'border-slate-700 text-slate-300 hover:border-slate-600'
                )}
              >
                <Plus className="w-3.5 h-3.5" />
                {measureMode === 'annotate' ? 'Click the model to place a pin…' : 'Add Annotation'}
              </button>

              <div className="flex items-center gap-1.5 flex-wrap">
                {(['all', 'open', 'in_progress', 'resolved'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setStatusFilter(f)}
                    className={cn(
                      'px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors',
                      statusFilter === f
                        ? 'border-blue-500 bg-blue-500/10 text-blue-300'
                        : 'border-slate-700 text-slate-400 hover:border-slate-600'
                    )}
                  >
                    {f === 'all' ? 'All' : statusLabel[f]}
                  </button>
                ))}
              </div>

              <div>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Pinned notes</p>
                {filteredAnnotations.length === 0 ? (
                  <div className="flex flex-col items-center justify-center text-center py-8 text-slate-500">
                    <MapPin className="h-7 w-7 mb-2 text-slate-600" />
                    <p className="text-xs">No annotations yet</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredAnnotations.map((c, i) => (
                      <div
                        key={c.id}
                        className="flex items-start gap-2 bg-slate-900 rounded-xl px-3 py-2 border border-slate-700 hover:border-slate-600 cursor-pointer transition-colors"
                        onClick={() => { flyToAnnotation(c.id); setSelectedThreadId(c.id); }}
                      >
                        <span className="w-5 h-5 flex-shrink-0 rounded-full bg-yellow-500 text-slate-900 text-[10px] font-bold flex items-center justify-center mt-0.5">
                          {i + 1}
                        </span>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs text-slate-200 leading-relaxed">{c.content}</p>
                          <div className="flex items-center gap-2 mt-1">
                            <span className={cn('w-2 h-2 rounded-full', statusDot[c.status])} />
                            <span className="text-[10px] text-slate-500">{statusLabel[c.status]}</span>
                            {c.replies.length > 0 && (
                              <span className="text-[10px] text-slate-500">· {c.replies.length} {c.replies.length === 1 ? 'reply' : 'replies'}</span>
                            )}
                          </div>
                        </div>
                        <select
                          value={c.status}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => changeAnnotationStatus(c.id, e.target.value as CommentStatus)}
                          className="bg-slate-800 border border-slate-700 rounded-lg text-[10px] text-slate-300 px-1 py-1 flex-shrink-0"
                        >
                          <option value="open">Open</option>
                          <option value="in_progress">In Progress</option>
                          <option value="resolved">Resolved</option>
                        </select>
                        <button
                          onClick={(e) => { e.stopPropagation(); removeAnnotation(c.id); }}
                          className="w-6 h-6 rounded-lg hover:bg-slate-700 flex items-center justify-center transition-colors flex-shrink-0"
                          title="Remove"
                        >
                          <X className="w-3.5 h-3.5 text-slate-400" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Annotation thread panel */}
        {showAnnotations && selectedThread && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <button
                onClick={() => setSelectedThreadId(null)}
                className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back
              </button>
              <button onClick={() => { setShowAnnotations(false); setSelectedThreadId(null); }} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm">
              <div className="bg-slate-900 rounded-xl px-3 py-2 border border-slate-700">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold text-slate-200">{selectedThread.author_name}</span>
                  <select
                    value={selectedThread.status}
                    onChange={(e) => changeAnnotationStatus(selectedThread.id, e.target.value as CommentStatus)}
                    className="bg-slate-800 border border-slate-700 rounded-lg text-[10px] text-slate-300 px-1 py-1"
                  >
                    <option value="open">Open</option>
                    <option value="in_progress">In Progress</option>
                    <option value="resolved">Resolved</option>
                  </select>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">{selectedThread.content}</p>
              </div>

              <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                Replies {selectedThread.replies.length > 0 && `(${selectedThread.replies.length})`}
              </p>
              {selectedThread.replies.length === 0 ? (
                <p className="text-xs text-slate-500">No replies yet.</p>
              ) : (
                <div className="space-y-2">
                  {selectedThread.replies.map((r) => (
                    <div key={r.id} className="bg-slate-900/60 rounded-xl px-3 py-2 border border-slate-700 ml-3">
                      <span className="text-[11px] font-semibold text-slate-300">{r.author_name}</span>
                      <p className="text-xs text-slate-300 leading-relaxed">{r.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="border-t border-slate-700 p-3 flex items-center gap-2">
              <input
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') sendReply(); }}
                placeholder="Type a reply…"
                className="flex-1 bg-slate-900 text-xs text-slate-200 placeholder-slate-500 outline-none rounded-lg border border-slate-700 px-3 py-2"
              />
              <button
                onClick={sendReply}
                disabled={!replyText.trim()}
                className="w-8 h-8 flex-shrink-0 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 flex items-center justify-center transition-colors"
              >
                <Send className="w-3.5 h-3.5 text-white" />
              </button>
            </div>
          </div>
        )}

        {/* Pending annotation: note popup (Type note… / Save / Cancel) */}
        {pendingAnnotation && (
          <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-50 w-full max-w-sm bg-slate-800 border border-slate-700 rounded-xl shadow-2xl p-3">
            <div className="flex items-center gap-1.5 mb-2 text-xs font-semibold text-yellow-400">
              <MapPin className="w-3.5 h-3.5" /> New annotation
            </div>
            <textarea
              autoFocus
              value={annotationText}
              onChange={(e) => setAnnotationText(e.target.value)}
              placeholder="Type note…"
              rows={2}
              className="w-full bg-slate-900 text-xs text-slate-200 placeholder-slate-500 outline-none resize-none leading-relaxed rounded-lg border border-slate-700 px-3 py-2"
            />
            <div className="flex justify-end gap-2 mt-2">
              <button
                onClick={cancelAnnotation}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-slate-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={saveAnnotation}
                disabled={!annotationText.trim()}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-yellow-600 hover:bg-yellow-500 disabled:opacity-50 text-slate-900 transition-colors"
              >
                Save
              </button>
            </div>
          </div>
        )}

        {/* Activity panel */}
        {showActivity && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                <Activity className="w-4 h-4 text-teal-400" /> Activity
              </h3>
              <button onClick={() => setShowActivity(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2 text-sm">
              {approval && (
                <div className="bg-green-900/30 border border-green-700 rounded-xl px-3 py-2 text-xs text-green-300">
                  ✅ Approved for fabrication on {format(new Date(approval.approved_at), 'd MMM yyyy')}
                </div>
              )}
              {!activity || activity.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-8">No activity yet</p>
              ) : (
                activity.map((e, i) => (
                  <div key={i} className="flex items-start gap-2 bg-slate-900 rounded-xl px-3 py-2 border border-slate-700">
                    <span className="text-sm">
                      {e.type === 'approval' ? '✅' : e.type === 'status_change' ? '🟢' : e.type === 'invitation_accepted' ? '👤' : e.type === 'comment' ? '💬' : '📍'}
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs text-slate-200">
                        <span className="font-medium">{e.actor}</span> {e.detail}
                      </p>
                      <p className="text-[10px] text-slate-500 mt-0.5">{format(new Date(e.created_at), 'd MMM, HH:mm')}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Approve for fabrication popup */}
        {showApprove && deviceId && (
          <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-50 w-full max-w-sm bg-slate-800 border border-slate-700 rounded-xl shadow-2xl p-3">
            {approval ? (
              <p className="text-xs text-green-300">
                ✅ Already approved for fabrication on {format(new Date(approval.approved_at), 'd MMM yyyy')}
              </p>
            ) : (
              <>
                <div className="flex items-center gap-1.5 mb-2 text-xs font-semibold text-green-400">
                  <ShieldCheck className="w-3.5 h-3.5" /> Approve for Fabrication
                </div>
                <textarea
                  value={approvalNotes}
                  onChange={(e) => setApprovalNotes(e.target.value)}
                  placeholder="Optional sign-off note…"
                  rows={2}
                  className="w-full bg-slate-900 text-xs text-slate-200 placeholder-slate-500 outline-none resize-none leading-relaxed rounded-lg border border-slate-700 px-3 py-2"
                />
                <p className="text-[10px] text-slate-500 mt-2">This will notify all collaborators and lock this case&apos;s annotations.</p>
                <div className="flex justify-end gap-2 mt-2">
                  <button onClick={() => setShowApprove(false)} className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-slate-700 transition-colors">
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      approveMut.mutate({ deviceId, notes: approvalNotes.trim() || undefined }, {
                        onSuccess: () => { toast.success('Approved for fabrication'); setShowApprove(false); setApprovalNotes(''); },
                        onError: () => toast.error('Could not approve device'),
                      });
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-green-600 hover:bg-green-500 text-white transition-colors"
                  >
                    Approve
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Share panel */}
        {showShare && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm">Share 3D Scan</h3>
              <button onClick={() => setShowShare(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {!deviceId && (
                <p className="text-[11px] text-slate-400 leading-relaxed bg-slate-900/60 rounded-xl p-3 border border-slate-700">
                  Sharing uploads this scan and creates a link. Any professional with the link can open it
                  with the permission you choose below — no need to pick a patient.
                </p>
              )}

              {/* Permission selector */}
              <div>
                <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">
                  Link Permission
                </p>
                <div className="space-y-2">
                  {PERM_OPTIONS.map((opt) => {
                    const Icon = opt.icon;
                    return (
                      <button
                        key={opt.value}
                        onClick={() => setPermission(opt.value)}
                        className={cn(
                          'w-full flex items-center gap-3 p-3 rounded-xl border text-left transition-all',
                          permission === opt.value
                            ? 'border-blue-500 bg-blue-500/10'
                            : 'border-slate-700 hover:border-slate-600'
                        )}
                      >
                        <Icon className={cn('w-4 h-4 flex-shrink-0', permission === opt.value ? 'text-blue-400' : 'text-slate-400')} />
                        <div>
                          <p className="text-xs font-semibold text-white">{opt.label}</p>
                          <p className="text-xs text-slate-400">{opt.desc}</p>
                        </div>
                        {permission === opt.value && (
                          <Check className="w-4 h-4 text-blue-400 ml-auto flex-shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Guest commenting toggle */}
              {permission !== 'view' && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-700 hover:border-slate-600 cursor-pointer transition-colors">
                  <input
                    type="checkbox"
                    checked={allowGuestComments}
                    onChange={(e) => setAllowGuestComments(e.target.checked)}
                    className="mt-0.5 w-3.5 h-3.5 accent-blue-500 cursor-pointer"
                  />
                  <div>
                    <p className="text-xs font-semibold text-white">Allow guest comments</p>
                    <p className="text-xs text-slate-400">Visitors can comment without signing in. Name and email required.</p>
                  </div>
                </label>
              )}

              {/* Generate button */}
              <button
                onClick={generateShareLink}
                disabled={generatingLink}
                className="w-full flex items-center justify-center gap-2 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-xl text-sm font-semibold transition-colors"
              >
                {generatingLink ? <Loader2 className="w-4 h-4 animate-spin" /> : <LinkIcon className="w-4 h-4" />}
                Generate Share Link
              </button>

              {/* Generated links */}
              {shareLinks.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">
                    Generated Links
                  </p>
                  <div className="space-y-2">
                    {shareLinks.map((link) => {
                      const PermIcon = PERM_OPTIONS.find((o) => o.value === link.permission)?.icon || Eye;
                      return (
                        <div key={link.id} className="bg-slate-900 rounded-xl p-3 border border-slate-700">
                          <div className="flex items-center gap-2 mb-2">
                            <PermIcon className="w-3.5 h-3.5 text-blue-400" />
                            <span className="text-xs font-medium text-blue-400 capitalize">{link.permission}</span>
                            <span className="text-xs text-slate-500 ml-auto">
                              {format(new Date(link.created_at), 'MMM d, h:mm a')}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <input
                              readOnly
                              value={link.url}
                              className="flex-1 bg-slate-800 text-xs text-slate-300 px-2 py-1.5 rounded-lg border border-slate-700 font-mono truncate"
                            />
                            <button
                              onClick={() => copyLink(link)}
                              className="w-7 h-7 rounded-lg bg-slate-700 hover:bg-slate-600 flex items-center justify-center transition-colors flex-shrink-0"
                            >
                              {copiedId === link.id
                                ? <Check className="w-3.5 h-3.5 text-green-400" />
                                : <Copy className="w-3.5 h-3.5" />
                              }
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="bg-slate-900 rounded-xl p-3 border border-slate-700">
                <p className="text-xs text-slate-400 leading-relaxed">
                  <strong className="text-slate-300">About permissions:</strong>{' '}
                  Recipients with <em>View</em> can only see the model. <em>Comment</em> allows them to leave feedback that returns to you. <em>Annotate</em> gives full editing access.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Comments panel */}
        {showComments && (
          <div className="absolute inset-y-0 right-0 z-40 w-full max-w-sm sm:max-w-md bg-slate-800 border-l border-slate-700 flex flex-col overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
              <h3 className="font-semibold text-sm">Comments ({comments.length})</h3>
              <button onClick={() => setShowComments(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {comments.length === 0 && (
                <div className="flex h-full flex-col items-center justify-center text-center py-10">
                  <MessageCircle className="h-8 w-8 text-slate-600 mb-2" />
                  <p className="text-sm text-slate-400">No comments yet</p>
                  <p className="text-xs text-slate-500 mt-1">Share this scan to collaborate.</p>
                </div>
              )}
              {comments.map((comment) => (
                <div key={comment.id} className={cn('flex gap-2', comment.is_own && 'flex-row-reverse')}>
                  <div className="w-7 h-7 rounded-full bg-gradient-to-br from-blue-500 to-teal-400 flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                    {comment.author_name.charAt(0)}
                  </div>
                  <div className={cn(
                    'flex-1 rounded-xl px-3 py-2.5 text-xs max-w-[85%]',
                    comment.is_own
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-700 text-slate-200'
                  )}>
                    <p className={cn('font-semibold mb-1 text-[11px]', comment.is_own ? 'text-blue-200' : 'text-slate-400')}>
                      {comment.author_name} · {comment.author_role}
                    </p>
                    <p className="leading-relaxed">{comment.content}</p>
                    <p className={cn('text-[10px] mt-1', comment.is_own ? 'text-blue-200' : 'text-slate-500')}>
                      {format(new Date(comment.created_at), 'h:mm a')}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            <div className="p-3 border-t border-slate-700 relative">
              {showMentions && mentionSuggestions.length > 0 && (
                <div className="absolute bottom-full left-3 mb-1 w-48 bg-slate-800 border border-slate-700 rounded-lg shadow-2xl overflow-hidden z-10">
                  {mentionSuggestions.map((n) => (
                    <button
                      key={n}
                      onClick={() => insertMention(n)}
                      className="w-full text-left px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      @{n}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-2 bg-slate-900 rounded-xl border border-slate-700 px-3 py-2">
                <textarea
                  value={commentText}
                  onChange={(e) => { setCommentText(e.target.value); setShowMentions(e.target.value.includes('@')); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addComment(); } }}
                  placeholder="Add a comment… use @name to mention a collaborator"
                  rows={2}
                  className="flex-1 bg-transparent text-xs text-slate-200 placeholder-slate-500 outline-none resize-none leading-relaxed"
                />
                <button
                  onClick={addComment}
                  disabled={!commentText.trim()}
                  className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-700 flex items-center justify-center flex-shrink-0 transition-colors"
                >
                  <Send className="w-3 h-3" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * "Do more" toolbar menu: launch the installed DynaX Studio desktop app via
 * its dynax-studio:// scheme, or open studio.dynax.app. Browsers give no
 * signal when a custom scheme has no handler, so if the page never loses
 * focus shortly after launching we assume Studio isn't installed (or is an
 * older build without the scheme) and point to the download.
 */
function StudioMenu() {
  const [open, setOpen] = useState(false);
  const [desktopOk, setDesktopOk] = useState(false);
  const [maybeMissing, setMaybeMissing] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setDesktopOk(canLaunchStudioDesktop());
    return () => { if (timerRef.current) window.clearTimeout(timerRef.current); };
  }, []);

  const launchDesktop = () => {
    setMaybeMissing(false);
    let handedOff = false;
    const onLeave = () => { handedOff = true; };
    window.addEventListener('blur', onLeave, { once: true });
    document.addEventListener('visibilitychange', onLeave, { once: true });
    window.location.href = STUDIO_DESKTOP_URL;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      window.removeEventListener('blur', onLeave);
      document.removeEventListener('visibilitychange', onLeave);
      if (handedOff) setOpen(false);
      else setMaybeMissing(true);
    }, 2000);
  };

  return (
    <div className="relative">
      <button
        onClick={() => { setOpen((v) => !v); setMaybeMissing(false); }}
        className={cn(
          'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors',
          open ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
        )}
        aria-expanded={open}
      >
        <Sparkles className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Do more</span>
      </button>
      {open && (
        <div className="fixed inset-x-4 top-16 z-50 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80 bg-slate-800 border border-slate-700 rounded-xl shadow-2xl overflow-hidden">
          <div className="flex items-start justify-between gap-2 px-4 py-3 border-b border-slate-700">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-white">
                <Monitor className="w-4 h-4 text-blue-400" /> DynaX Studio
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                Desktop design suite for socket, orthosis and insole workflows. Works offline.
              </p>
            </div>
            <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-white" aria-label="Close">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="p-3 space-y-2">
            {desktopOk && (
              <button
                onClick={launchDesktop}
                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors"
              >
                <Monitor className="w-3.5 h-3.5" /> Open desktop app
              </button>
            )}
            <a
              href={STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                'w-full flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-semibold transition-colors',
                desktopOk
                  ? 'border border-slate-700 text-slate-300 hover:bg-slate-700'
                  : 'bg-blue-600 hover:bg-blue-500 text-white'
              )}
            >
              {desktopOk ? 'Get DynaX Studio' : 'Open DynaX Studio'} <ExternalLink className="w-3.5 h-3.5" />
            </a>
            {maybeMissing && (
              <p className="text-[11px] leading-relaxed text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                Nothing opened? Install or update DynaX Studio from the link above, then try again.
              </p>
            )}
            {!desktopOk && (
              <p className="text-[10px] text-slate-500 text-center">The desktop app runs on Windows 10 / 11.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Slider({ label, value, min, max, step, display, onChange }: {
  label: string; value: number; min: number; max: number; step: number; display: string;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider">{label}</p>
        <span className="text-xs font-mono text-slate-300">{display}</span>
      </div>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-indigo-500 cursor-pointer"
      />
    </div>
  );
}

function Toggle({ label, icon: Icon, on, onClick }: {
  label: string; icon: React.ElementType; on: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-slate-700 hover:border-slate-600 transition-colors"
    >
      <span className="flex items-center gap-2 text-xs text-slate-200">
        <Icon className="w-3.5 h-3.5 text-slate-400" /> {label}
      </span>
      <span className={cn('relative w-9 h-5 rounded-full transition-colors', on ? 'bg-indigo-500' : 'bg-slate-600')}>
        <span className={cn('absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all', on ? 'left-[18px]' : 'left-0.5')} />
      </span>
    </button>
  );
}

export default function EditorPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center bg-slate-900 text-white">
          <Loader2 className="h-8 w-8 animate-spin text-blue-400" />
        </div>
      }
    >
      <EditorInner />
    </Suspense>
  );
}