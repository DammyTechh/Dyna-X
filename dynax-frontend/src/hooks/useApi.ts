import { useQuery, useMutation, useQueryClient, UseQueryOptions } from '@tanstack/react-query';
import { apiGet, apiPost, apiPostWithHeaders, apiPatch, apiDelete, apiGetPaginated } from '@/lib/api';
import { authService } from '@/lib/auth';
import { shouldPollFabricationJob } from '@/lib/fabricationJobs';
import { useAuthStore } from '@/store/auth';
import type {
  AuthResponse, ProfessionalProfile, PatientProfile, Appointment,
  TherapySession, ClinicalNote, CarePlan, CarePlanTask, PatientRecord, TheraPay, FollowUp, Conversation, Message,
  Notification, AIConversation, AdminStats, User, PaginationParams,
  PaginatedResponse, DeviceMeasurement,
  RehabCreditPlan, RehabCreditPlanDetail, RehabSessionRelease, RehabPendingPayout,
  BackSlabsMeasurements, FabricationJob, FabricationJobSummary, FabricationRetryResult,
} from '@/types';

// ─── Keys ─────────────────────────────────────────────────────────────────────
export const qk = {
  me: ['auth', 'me'],
  professionalProfile: ['professional', 'profile'],
  patientProfile: ['patient', 'profile'],
  myPatients: (p?: PaginationParams) => ['professional', 'patients', p],
  patient: (id: string) => ['professional', 'patients', id],
  myProfessionals: ['patient', 'professionals'],
  appointments: (role: string, p?: PaginationParams) => [role, 'appointments', p],
  appointment: (id: string) => ['appointment', id],
  sessions: (role: string, p?: PaginationParams) => [role, 'sessions', p],
  session: (id: string) => ['session', id],
  notes: (patientId: string, p?: PaginationParams) => ['emr', 'notes', patientId, p],
  carePlans: (patientId?: string) => ['emr', 'care-plans', patientId],
  devices: (patientId?: string) => ['emr', 'devices', patientId],
  therapayPlans: (p?: PaginationParams) => ['therapay', 'plans', p],
  therapayBalance: (patientId: string) => ['therapay', 'balance', patientId],
  rehabCreditPlans: (p?: PaginationParams) => ['rehab-credit', 'plans', p],
  rehabCreditPlan: (id: string) => ['rehab-credit', 'plans', id],
  rehabPendingPayouts: ['rehab-credit', 'payouts', 'pending'],
  conversations: ['messages', 'conversations'],
  messages: (convId: string, p?: PaginationParams) => ['messages', convId, p],
  notifications: (p?: PaginationParams) => ['notifications', p],
  notifUnread: ['notifications', 'unread-count'],
  aiHistory: (p?: PaginationParams) => ['ai', 'history', p],
  adminStats: ['admin', 'stats'],
  adminUsers: (p?: PaginationParams) => ['admin', 'users', p],
  adminProfessionals: (status?: string) => ['admin', 'professionals', status],
  adminPatients: (p?: PaginationParams) => ['admin', 'patients', p],
  adminAnalytics: (period: string) => ['admin', 'analytics', period],
  adminAuditLogs: (p?: PaginationParams) => ['admin', 'audit-logs', p],
  fabricationJobs: (p?: PaginationParams & { status?: string; patient_id?: string }) => ['fabrication', 'jobs', p],
};

// ─── Auth ─────────────────────────────────────────────────────────────────────
export const useMe = () =>
  useQuery({ queryKey: qk.me, queryFn: () => authService.me(), retry: false });

export const useLogin = () => {
  const { setUser } = useAuthStore();
  return useMutation({
    mutationFn: ({ email, password }: { email: string; password: string }) =>
      authService.login(email, password),
    onSuccess: (data) => setUser(data.user),
  });
};

export const useRegister = () =>
  useMutation({
    mutationFn: (payload: { email: string; password: string; full_name: string; role: string }) =>
      authService.register(payload),
  });

export const useVerifyEmail = () =>
  useMutation({
    mutationFn: (payload: { email: string; code: string }) =>
      authService.verifyEmail(payload.email, payload.code),
  });

export const useResendVerification = () =>
  useMutation({
    mutationFn: (email: string) => authService.resendVerification(email),
  });

export const useMarkTourSeen = () => {
  const { user, setUser } = useAuthStore();
  return useMutation({
    mutationFn: () => authService.markTourSeen(),
    onSuccess: () => {
      if (user) setUser({ ...user, tour_seen_at: new Date().toISOString() });
    },
  });
};

export const useLogout = () => {
  const { clearAuth } = useAuthStore();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => authService.logout(),
    onSettled: () => { clearAuth(); qc.clear(); },
  });
};

// ─── Professional ─────────────────────────────────────────────────────────────
export const useProfessionalProfile = () =>
  useQuery<ProfessionalProfile>({ queryKey: qk.professionalProfile, queryFn: () => apiGet('/professional/profile') });

export const useUpdateProfessionalProfile = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<ProfessionalProfile>) => apiPatch('/professional/profile', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.professionalProfile }),
  });
};

export const useGeneratePersonalCode = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiPost<{ personal_code: string }>('/professional/generate-code'),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.professionalProfile }),
  });
};

export const useMyPatients = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<PatientProfile>>({
    queryKey: qk.myPatients(params),
    queryFn: () => apiGetPaginated('/professional/patients', params as Record<string, unknown>),
  });

export const usePatient = (patientId: string) =>
  useQuery<PatientProfile>({
    queryKey: qk.patient(patientId),
    queryFn: () => apiGet(`/professional/patients/${patientId}`),
    enabled: !!patientId,
  });

// ─── Patient ──────────────────────────────────────────────────────────────────
export const usePatientProfile = () =>
  useQuery<PatientProfile>({ queryKey: qk.patientProfile, queryFn: () => apiGet('/patient/profile') });

export const useUpdatePatientProfile = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<PatientProfile>) => apiPatch('/patient/profile', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.patientProfile }),
  });
};

export const useConnectToProfessional = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pin: string) => apiPost('/patient/connect', { pin }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.myProfessionals }),
  });
};

// Professional issues a one-time DX-PIN to a patient's email.
export const useShareDxPin = () =>
  useMutation({
    mutationFn: (patient_email: string) =>
      apiPost<{ sent: boolean }>('/professional/share-code', { patient_email }),
  });

export const useMyProfessionals = () =>
  useQuery<ProfessionalProfile[]>({ queryKey: qk.myProfessionals, queryFn: () => apiGet('/patient/professionals') });

// ─── Appointments ─────────────────────────────────────────────────────────────
export const useProfessionalAppointments = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<Appointment>>({
    queryKey: qk.appointments('professional', params),
    queryFn: () => apiGetPaginated('/professional/appointments', params as Record<string, unknown>),
  });

export const usePatientAppointments = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<Appointment>>({
    queryKey: qk.appointments('patient', params),
    queryFn: () => apiGetPaginated('/patient/appointments', params as Record<string, unknown>),
  });

export const useCreateAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      patient_id: string; title: string; scheduled_at: string;
      duration_minutes: number; session_type: string; description?: string; meeting_url?: string;
    }) => apiPost<Appointment>('/professional/appointments', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['professional', 'appointments'] }),
  });
};

export const useCancelAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost(`/professional/appointments/${id}/cancel`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['professional', 'appointments'] }),
  });
};

// Professional approves/rejects/updates a request via status.
export const useUpdateAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, scheduled_at }: { id: string; status?: string; scheduled_at?: string }) =>
      apiPatch<Appointment>(`/professional/appointments/${id}`, { status, scheduled_at }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['professional', 'appointments'] }),
  });
};

// Patient requests an appointment with a connected professional.
export const useRequestAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      professional_id: string; title: string; scheduled_at: string;
      duration_minutes: number; session_type: string; description?: string;
    }) => apiPost<Appointment>('/patient/appointments', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', 'appointments'] }),
  });
};

// Patient cancels their own appointment.
export const useCancelPatientAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiPost(`/patient/appointments/${id}/cancel`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', 'appointments'] }),
  });
};

// Patient proposes a new time.
export const useReschedulePatientAppointment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, scheduled_at }: { id: string; scheduled_at: string }) =>
      apiPatch<Appointment>(`/patient/appointments/${id}/reschedule`, { scheduled_at }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', 'appointments'] }),
  });
};

// ─── Sessions ─────────────────────────────────────────────────────────────────
export const useProfessionalSessions = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<TherapySession>>({
    queryKey: qk.sessions('professional', params),
    queryFn: () => apiGetPaginated('/professional/sessions', params as Record<string, unknown>),
  });

export const usePatientSessions = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<TherapySession>>({
    queryKey: qk.sessions('patient', params),
    queryFn: () => apiGetPaginated('/patient/sessions', params as Record<string, unknown>),
  });

export const useCreateSession = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      patient_id: string; session_date: string; duration_minutes: number;
      session_type: string; subjective_note?: string; objective_note?: string;
      assessment_note?: string; plan_note?: string;
    }) => apiPost<TherapySession>('/professional/sessions', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['professional', 'sessions'] }),
  });
};

// ─── EMR ──────────────────────────────────────────────────────────────────────
export const useClinicalNotes = (patientId: string, params?: PaginationParams) =>
  useQuery<PaginatedResponse<ClinicalNote>>({
    queryKey: qk.notes(patientId, params),
    queryFn: () => apiGetPaginated('/emr/notes', { patient_id: patientId, ...params } as Record<string, unknown>),
    enabled: !!patientId,
  });

export const useCreateNote = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      patient_id: string; note_type: string; title: string;
      content: string; diagnosis_codes?: string[]; is_confidential?: boolean;
    }) => apiPost<ClinicalNote>('/emr/notes', data),
    onSuccess: (_, vars) => qc.invalidateQueries({ queryKey: ['emr', 'notes', vars.patient_id] }),
  });
};

export const useCarePlans = (patientId?: string) =>
  useQuery<CarePlan[]>({
    queryKey: qk.carePlans(patientId),
    queryFn: () => apiGet('/emr/care-plans', patientId ? { patient_id: patientId } : undefined),
  });

// Patient's own care plans — uses the patient route (the /emr route is gated to
// professionals, which is why plans never showed on the patient dashboard).
export const usePatientCarePlans = () =>
  useQuery<CarePlan[]>({
    queryKey: ['patient', 'care-plans'],
    queryFn: () => apiGet('/patient/care-plans'),
  });

// ── Patient Records (professional clinical documentation) ──
export const usePatientRecords = () =>
  useQuery<PatientRecord[]>({ queryKey: ['emr', 'patient-records'], queryFn: () => apiGet('/emr/patient-records') });

export const useCreatePatientRecord = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<PatientRecord>) => apiPost<PatientRecord>('/emr/patient-records', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['emr', 'patient-records'] }),
  });
};

export const useUpdatePatientRecord = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<PatientRecord> }) =>
      apiPatch<PatientRecord>(`/emr/patient-records/${id}`, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['emr', 'patient-records'] }),
  });
};

// Patient ticks care-plan tasks complete (sends the full updated task list).
export const useUpdateCarePlanTasks = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ planId, tasks }: { planId: string; tasks: CarePlanTask[] }) =>
      apiPatch<CarePlan>(`/patient/care-plans/${planId}/tasks`, { tasks }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', 'care-plans'] }),
  });
};

export const useCreateCarePlan = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patient_id: string; title: string; description?: string; goals?: string[]; start_date: string; end_date?: string; tasks?: CarePlanTask[]; shared_with_patient?: boolean }) =>
      apiPost<CarePlan>('/emr/care-plans', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['emr', 'care-plans'] }),
  });
};

export const useDeviceMeasurements = (patientId?: string) =>
  useQuery<DeviceMeasurement[]>({
    queryKey: qk.devices(patientId),
    queryFn: () => apiGet('/emr/devices', patientId ? { patient_id: patientId } : undefined),
  });

export const useCreateDeviceMeasurement = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patient_id: string; device_type: string; body_region: string; measurements: Record<string, unknown>; notes?: string; model_3d_url?: string; stl_file_url?: string }) =>
      apiPost<DeviceMeasurement>('/emr/devices', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['emr', 'devices'] }),
  });
};

export const useCreateBackSlabsJob = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patient_id: string; measurements: BackSlabsMeasurements; notes?: string; idempotencyKey: string }) =>
      apiPostWithHeaders<FabricationJob>('/fabrication/backslabs', {
        patient_id: data.patient_id,
        measurements: data.measurements,
        notes: data.notes,
      }, { 'X-Idempotency-Key': data.idempotencyKey }),
    onSuccess: (job) => qc.setQueryData(['fabrication', 'job', job.id], job),
  });
};

export const useFabricationJob = (jobId?: string) =>
  useQuery<FabricationJob>({
    queryKey: ['fabrication', 'job', jobId],
    queryFn: () => apiGet<FabricationJob>(`/fabrication/jobs/${jobId}`),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return shouldPollFabricationJob(status) ? 3000 : false;
    },
  });

export const useFabricationJobs = (params?: PaginationParams & { status?: string; patient_id?: string }) =>
  useQuery<PaginatedResponse<FabricationJobSummary>>({
    queryKey: qk.fabricationJobs(params),
    queryFn: () => apiGetPaginated('/fabrication/jobs', params as Record<string, unknown>),
    refetchInterval: (query) => query.state.data?.data.some((job) => job.status === 'queued' || job.status === 'processing') ? 5000 : false,
  });

export const useRetryFabricationJob = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, idempotencyKey }: { jobId: string; idempotencyKey: string }) =>
      apiPostWithHeaders<FabricationRetryResult>(`/fabrication/jobs/${jobId}/retry`, {}, { 'X-Idempotency-Key': idempotencyKey }),
    onSuccess: (result) => {
      qc.setQueryData(['fabrication', 'job', result.job.id], result.job);
      qc.invalidateQueries({ queryKey: ['fabrication', 'jobs'] });
    },
  });
};

// ─── TheraPay ─────────────────────────────────────────────────────────────────
export const useTherapayPlans = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<TheraPay>>({
    queryKey: qk.therapayPlans(params),
    queryFn: () => apiGetPaginated('/therapay/plans', params as Record<string, unknown>),
  });

export const useCreateTherapayPlan = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patient_id: string; plan_type: string; total_amount: number; sessions_total?: number }) =>
      apiPost<TheraPay>('/therapay/plans', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['therapay', 'plans'] }),
  });
};

export const usePatientBalance = (patientId: string) =>
  useQuery({
    queryKey: qk.therapayBalance(patientId),
    queryFn: () => apiGet<{ outstanding: number; credits: number }>(`/therapay/balance/${patientId}`),
    enabled: !!patientId,
  });

export const useRecordPayment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ planId, amount, notes }: { planId: string; amount: number; notes?: string }) =>
      apiPost(`/therapay/plans/${planId}/payments`, { amount, notes }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['therapay', 'plans'] }),
  });
};

export const useApplyTherapay = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { plan_type: string; requested_amount?: number; sessions_requested?: number; reason?: string }) =>
      apiPost('/therapay/apply', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['therapay', 'applications'] }),
  });
};

export const useTherapayApplications = (params?: PaginationParams, enabled = true) =>
  useQuery({
    queryKey: ['therapay', 'applications', params],
    queryFn: () => apiGetPaginated('/therapay/applications', params as Record<string, unknown>),
    enabled,
  });

export const useReviewApplication = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, notes }: { id: string; status: 'approved' | 'rejected'; notes?: string }) =>
      apiPost(`/therapay/applications/${id}/review`, { status, notes }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['therapay', 'applications'] }),
  });
};

// ─── Rehab Credit ─────────────────────────────────────────────────────────────
// Mediloan-backed financing. DynaX records session confirmations and what an
// admin reports from Mediloan — it never collects repayment from patients.

// Role-aware list: a patient sees their own plans, a physio sees plans assigned
// to them, an admin sees all.
export const useRehabCreditPlans = (params?: PaginationParams, enabled = true) =>
  useQuery<PaginatedResponse<RehabCreditPlan>>({
    queryKey: qk.rehabCreditPlans(params),
    queryFn: () => apiGetPaginated('/rehab-credit/plans', params as Record<string, unknown>),
    enabled,
  });

// Full detail: plan + its session releases + the Mediloan repayment schedule.
export const useRehabCreditPlan = (planId?: string) =>
  useQuery<RehabCreditPlanDetail>({
    queryKey: qk.rehabCreditPlan(planId || ''),
    queryFn: () => apiGet(`/rehab-credit/plans/${planId}`),
    enabled: !!planId,
  });

export const useApplyForRehabCredit = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { total_credit_amount: number; reason?: string }) =>
      apiPost<RehabCreditPlan>('/patient/rehab-credit/apply', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rehab-credit'] }),
  });
};

// Shared confirm route — the backend reads the caller's role from the JWT to
// decide whether this records the patient's or the physio's confirmation.
export const useConfirmRehabSession = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (releaseId: string) =>
      apiPost<RehabSessionRelease>(`/rehab-credit/sessions/${releaseId}/confirm`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rehab-credit'] }),
  });
};

export const useReviewRehabCreditPlan = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ planId, ...body }: {
      planId: string; decision: 'approve' | 'reject'; physio_id?: string;
      session_rate?: number; sessions_total?: number; duration_months?: number;
      mediloan_ref?: string; notes?: string;
    }) => apiPost<RehabCreditPlan>(`/admin/rehab-credit/plans/${planId}/review`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rehab-credit'] }),
  });
};

export const useRehabPendingPayouts = (enabled = true) =>
  useQuery<RehabPendingPayout[]>({
    queryKey: qk.rehabPendingPayouts,
    queryFn: () => apiGet('/admin/rehab-credit/payouts/pending'),
    enabled,
  });

export const useMarkRehabSessionPaid = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (releaseId: string) =>
      apiPost<RehabSessionRelease>(`/admin/rehab-credit/sessions/${releaseId}/mark-paid`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rehab-credit'] }),
  });
};

export const useMarkRehabRepayment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ checkId, status }: { checkId: string; status: 'on_time' | 'missed' }) =>
      apiPost<RehabCreditPlan>(`/admin/rehab-credit/repayment/${checkId}/mark`, { status }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rehab-credit'] }),
  });
};

// ─── Follow-ups ───────────────────────────────────────────────────────────────
export const useProfessionalFollowUps = () =>
  useQuery<FollowUp[]>({ queryKey: ['emr', 'follow-ups'], queryFn: () => apiGet('/emr/follow-ups') });

export const usePatientFollowUps = () =>
  useQuery<FollowUp[]>({ queryKey: ['patient', 'follow-ups'], queryFn: () => apiGet('/patient/follow-ups') });

export const useCreateFollowUp = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { patient_id: string; cadence?: string; due_date: string; note?: string }) =>
      apiPost<FollowUp>('/emr/follow-ups', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['emr', 'follow-ups'] }),
  });
};

export const useRespondFollowUp = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, response, needs_reevaluation }: { id: string; response: string; needs_reevaluation: boolean }) =>
      apiPost<FollowUp>(`/patient/follow-ups/${id}/respond`, { response, needs_reevaluation }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['patient', 'follow-ups'] }),
  });
};

export const useAnnounce = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { title: string; body: string; audience?: string }) =>
      apiPost('/admin/announce', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
};

// ─── Messaging ────────────────────────────────────────────────────────────────
export const useConversations = () =>
  useQuery<Conversation[]>({ queryKey: qk.conversations, queryFn: () => apiGet('/messages/conversations'), refetchInterval: 8000 });

export const useMessages = (conversationId: string, params?: PaginationParams) =>
  useQuery<PaginatedResponse<Message>>({
    queryKey: qk.messages(conversationId, params),
    queryFn: () => apiGetPaginated(`/messages/conversations/${conversationId}/messages`, params as Record<string, unknown>),
    enabled: !!conversationId,
    refetchInterval: 5000, // poll every 5s
  });

export const useSendMessage = (conversationId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (content: string) =>
      apiPost<Message>(`/messages/conversations/${conversationId}/messages`, { content }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.messages(conversationId) }),
  });
};

// Get-or-create a conversation with another user (by their USER id).
// The backend route param is historically named ":conversation_id" but it is
// actually the *target user* id — passing it returns/creates the 1:1 thread.
export const useStartConversation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (targetUserId: string) =>
      apiPost<Conversation>(`/messages/conversations/${targetUserId}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.conversations }),
  });
};

// Patient/professional opens (or returns) their conversation with an admin.
export const useStartAdminConversation = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiPost<Conversation>('/messages/admin'),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.conversations }),
  });
};

// Admin connects a patient (by id OR email) to a professional via dxpin/connection.
export const useAssignProfessional = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { professional_id: string; role: string; patient_id?: string; patient_email?: string }) =>
      apiPost('/admin/assign', data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }),
  });
};

// ─── Notifications ────────────────────────────────────────────────────────────
export const useNotifications = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<Notification>>({
    queryKey: qk.notifications(params),
    queryFn: () => apiGetPaginated('/notifications', params as Record<string, unknown>),
    refetchInterval: 30000,
  });

export const useUnreadCount = () =>
  useQuery<{ unread_count: number }>({
    queryKey: qk.notifUnread,
    queryFn: () => apiGet('/notifications/unread-count'),
    refetchInterval: 15000,
  });

export const useMarkAllRead = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiPost('/notifications/read-all'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
};

// ─── AI ───────────────────────────────────────────────────────────────────────
export const useAIQuery = () =>
  useMutation({
    mutationFn: (data: { input: string; conversation_id?: string; context?: string }) =>
      apiPost<AIConversation>('/ai/query', data),
  });

export const useAIHistory = (params?: PaginationParams) =>
  useQuery<PaginatedResponse<AIConversation>>({
    queryKey: qk.aiHistory(params),
    queryFn: () => apiGetPaginated('/ai/history', params as Record<string, unknown>),
  });

export const useGenerateSOAPNote = () =>
  useMutation({
    mutationFn: (context: Record<string, unknown>) =>
      apiPost<{ soap_note: string }>('/ai/generate/soap-note', context),
  });

export const useGenerateCarePlan = () =>
  useMutation({
    mutationFn: (patientId: string) =>
      apiPost<{ suggestion: string }>(`/ai/generate/care-plan/${patientId}`),
  });

// ─── Admin ────────────────────────────────────────────────────────────────────
export const useAdminStats = () =>
  useQuery<AdminStats>({ queryKey: qk.adminStats, queryFn: () => apiGet('/admin/stats') });

export const useAdminUsers = (params?: PaginationParams) =>
  useQuery({ queryKey: qk.adminUsers(params), queryFn: () => apiGetPaginated<User>('/admin/users', params as Record<string, unknown>) });

export const useAdminProfessionals = (status?: string, enabled = true) =>
  useQuery({
    queryKey: qk.adminProfessionals(status),
    queryFn: () => apiGetPaginated('/admin/professionals', status ? { status } : undefined),
    enabled,
  });

export const useApproveProfessional = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, is_approved, notes }: { id: string; is_approved: boolean; notes?: string }) =>
      apiPost(`/admin/professionals/${id}/approve`, { is_approved, notes }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'professionals'] }),
  });
};

export const useAdminPatients = (params?: PaginationParams, enabled = true) =>
  useQuery({ queryKey: qk.adminPatients(params), queryFn: () => apiGetPaginated('/admin/patients', params as Record<string, unknown>), enabled });

export const useAdminAnalytics = (period = 'month') =>
  useQuery({ queryKey: qk.adminAnalytics(period), queryFn: () => apiGet<Record<string, unknown>>(`/admin/analytics?period=${period}`) });

export const useAdminAuditLogs = (params?: PaginationParams) =>
  useQuery({ queryKey: qk.adminAuditLogs(params), queryFn: () => apiGetPaginated('/admin/audit-logs', params as Record<string, unknown>) });

// ─── 3D editor: device share + comments ───────────────────────────────────────
export interface DeviceShare {
  id: string; device_id: string; token: string; permission: string; url?: string; created_at: string;
}
// Optional spatial annotation — a point on the mesh (+ face normal) a
// comment is pinned to. Undefined/omitted on plain text comments.
export interface CommentPosition {
  position_x: number; position_y: number; position_z: number;
  normal_x?: number; normal_y?: number; normal_z?: number;
}

export type CommentStatus = 'open' | 'in_progress' | 'resolved';

export interface DeviceComment extends Partial<CommentPosition> {
  id: string; device_id: string; author_id: string; author_name: string; author_role: string; content: string; created_at: string;
  parent_id?: string; resolved_at?: string; resolved_by?: string;
  status: CommentStatus;
  is_guest?: boolean;
  guest_name?: string;
  replies?: DeviceComment[];
}

export type AddCommentPayload = { content: string } & Partial<CommentPosition>;

export const useDeviceComments = (deviceId?: string) =>
  useQuery({
    queryKey: ['device-comments', deviceId],
    queryFn: () => apiGet<DeviceComment[]>(`/emr/devices/${deviceId}/comments`),
    enabled: !!deviceId,
  });

export const useAddDeviceComment = (deviceId?: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: AddCommentPayload) => apiPost<DeviceComment>(`/emr/devices/${deviceId}/comments`, payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['device-comments', deviceId] }),
  });
};

export const useCreateDeviceShare = (deviceId?: string) =>
  useMutation({
    mutationFn: ({ permission, allowGuestComments }: { permission: string; allowGuestComments?: boolean }) =>
      apiPost<DeviceShare>(`/emr/devices/${deviceId}/share`, { permission, allow_guest_comments: !!allowGuestComments }),
  });

// Variant that takes the device id at call time — needed when the device was
// just created in the same handler (state hasn't re-rendered the hook yet).
export const useCreateDeviceShareById = () =>
  useMutation({
    mutationFn: ({ deviceId, permission, allowGuestComments }: { deviceId: string; permission: string; allowGuestComments?: boolean }) =>
      apiPost<DeviceShare>(`/emr/devices/${deviceId}/share`, { permission, allow_guest_comments: !!allowGuestComments }),
  });

export const useAddDeviceCommentById = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ deviceId, ...payload }: { deviceId: string } & AddCommentPayload) =>
      apiPost<DeviceComment>(`/emr/devices/${deviceId}/comments`, payload),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['device-comments', v.deviceId] }),
  });
};

// Deletes a comment (text or pinned annotation). Backend restricts this to
// the comment's author or a clinician/admin role.
export const useDeleteComment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ deviceId, commentId }: { deviceId: string; commentId: string }) =>
      apiDelete<null>(`/emr/devices/${deviceId}/comments/${commentId}`),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['device-comments', v.deviceId] }),
  });
};

export const useAddCommentReply = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ deviceId, commentId, content }: { deviceId: string; commentId: string; content: string }) =>
      apiPost<DeviceComment>(`/emr/devices/${deviceId}/comments/${commentId}/replies`, { content }),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['device-comments', v.deviceId] }),
  });
};

export const useUpdateCommentStatus = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ deviceId, commentId, status }: { deviceId: string; commentId: string; status: CommentStatus }) =>
      apiPatch<DeviceComment>(`/emr/devices/${deviceId}/comments/${commentId}/status`, { status }),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['device-comments', v.deviceId] }),
  });
};

export interface ActivityEvent { type: string; actor: string; detail: string; created_at: string }

export const useDeviceActivity = (deviceId?: string) =>
  useQuery({
    queryKey: ['device-activity', deviceId],
    queryFn: () => apiGet<ActivityEvent[]>(`/emr/devices/${deviceId}/activity`),
    enabled: !!deviceId,
  });

export interface DeviceApproval {
  id: string; device_id: string; approved_by: string; approved_by_name?: string; approved_at: string; notes?: string;
}

export const useDeviceApproval = (deviceId?: string) =>
  useQuery({
    queryKey: ['device-approval', deviceId],
    queryFn: () => apiGet<DeviceApproval | null>(`/emr/devices/${deviceId}/approval`),
    enabled: !!deviceId,
  });

export const useApproveDevice = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ deviceId, notes }: { deviceId: string; notes?: string }) =>
      apiPost<DeviceApproval>(`/emr/devices/${deviceId}/approve`, { notes }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['device-approval', v.deviceId] });
      qc.invalidateQueries({ queryKey: ['device-activity', v.deviceId] });
    },
  });
};

export const useSharedDevice = (token?: string) =>
  useQuery({
    queryKey: ['shared-device', token],
    queryFn: () => apiGet<{ device: Record<string, unknown>; permission: string; allow_guest_comments: boolean }>(`/shared/${token}`),
    enabled: !!token,
    retry: false,
  });

// ── Guest commenting ─────────────────────────────────────────────────────────
// Public route (no JWT) — guest identity is passed in the payload, not a
// bearer token. Lives outside /emr since the whole /emr group requires auth.

export type GuestCommentPayload = { content: string; guest_name: string; guest_email: string };

// Public comment thread for a share link (works for guests and signed-in
// visitors alike — the backend gates by the share link's permission).
export const useSharedComments = (token?: string, enabled = true) =>
  useQuery({
    queryKey: ['shared-comments', token],
    queryFn: () => apiGet<DeviceComment[]>(`/shared/${token}/comments`),
    enabled: !!token && enabled,
  });

export const useAddGuestComment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ token, ...payload }: { token: string } & GuestCommentPayload) =>
      apiPost<DeviceComment>(`/shared/${token}/comments`, payload),
    onSuccess: (_d, v) => qc.invalidateQueries({ queryKey: ['shared-comments', v.token] }),
  });
};

// ── Collaboration invitations ────────────────────────────────────────────────

export interface CreateInvitationPayload { email: string; permission: string; message?: string }

export const useCreateInvitation = () =>
  useMutation({
    mutationFn: ({ deviceId, ...payload }: { deviceId: string } & CreateInvitationPayload) =>
      apiPost<{ invitation_id: string; expires_at: string }>(`/emr/devices/${deviceId}/invitations`, payload),
  });

export interface InvitationInfo {
  invitation: {
    id: string; device_id: string; email: string; permission: string;
    accepted_at?: string | null; expires_at: string;
  };
  device: Record<string, unknown>;
  inviter_name: string;
}

export const useInvitation = (token?: string) =>
  useQuery({
    queryKey: ['invitation', token],
    queryFn: () => apiGet<InvitationInfo>(`/invitations/${token}`),
    enabled: !!token,
    retry: false,
  });

export const useAcceptInvitation = () =>
  useMutation({
    mutationFn: (token: string) => apiPost<DeviceShare>(`/invitations/${token}/accept`, {}),
  });
