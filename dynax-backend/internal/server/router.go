package server

import (
	"net/http"

	"github.com/gin-gonic/gin"
	swaggerFiles "github.com/swaggo/files"
	ginSwagger "github.com/swaggo/gin-swagger"

	"github.com/dynalimb/dynax-backend/internal/auth"
	"github.com/dynalimb/dynax-backend/internal/config"
	adminH "github.com/dynalimb/dynax-backend/internal/handlers/admin"
	aiH "github.com/dynalimb/dynax-backend/internal/handlers/ai"
	authH "github.com/dynalimb/dynax-backend/internal/handlers/auth"
	callsH "github.com/dynalimb/dynax-backend/internal/handlers/calls"
	emrH "github.com/dynalimb/dynax-backend/internal/handlers/emr"
	notifH "github.com/dynalimb/dynax-backend/internal/handlers/notifications"
	patientH "github.com/dynalimb/dynax-backend/internal/handlers/patient"
	profH "github.com/dynalimb/dynax-backend/internal/handlers/professional"
	rehabH "github.com/dynalimb/dynax-backend/internal/handlers/rehabcredit"
	msgH "github.com/dynalimb/dynax-backend/internal/handlers/sessions"
	therapayH "github.com/dynalimb/dynax-backend/internal/handlers/therapay"
	"github.com/dynalimb/dynax-backend/internal/middleware"
	"github.com/dynalimb/dynax-backend/internal/models"
	"github.com/dynalimb/dynax-backend/internal/scanner"
	"github.com/dynalimb/dynax-backend/internal/studio"
	"github.com/dynalimb/dynax-backend/internal/studiousage"

	swaggerDocs "github.com/dynalimb/dynax-backend/docs/swagger" // swagger docs
)

// Handlers aggregates all route handler dependencies.
type Handlers struct {
	Auth          *authH.Handler
	Professional  *profH.Handler
	Patient       *patientH.Handler
	EMR           *emrH.Handler
	TheraPay      *therapayH.Handler
	Admin         *adminH.Handler
	Notifications *notifH.Handler
	AI            *aiH.Handler
	Messaging     *msgH.Handler
	Calls         *callsH.Handler
	RehabCredit   *rehabH.Handler
	Studio        *studio.Handler
	StudioUsage   *studiousage.Handler
	Scanner       *scanner.Handler
}

// NewRouter constructs and returns the gin engine with all routes registered.
func NewRouter(cfg *config.Config, jwtMgr *auth.Manager, h *Handlers) *gin.Engine {
	if cfg.App.Env == "production" {
		gin.SetMode(gin.ReleaseMode)
	}

	r := gin.New()

	// ── Global middleware ──────────────────────────────────────────────────────
	rl := middleware.NewRateLimiterStore(cfg.Security.RateLimitRPS, cfg.Security.RateLimitBurst)

	r.Use(
		middleware.Recovery(),
		middleware.RequestID(),
		middleware.SecurityHeaders(),
		middleware.CORS(cfg),
		middleware.RequestLogger(),
		middleware.RateLimit(rl),
	)

	// ── Health check (public) ─────────────────────────────────────────────────
	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{
			"status":  "ok",
			"service": cfg.App.Name,
			"version": cfg.App.Version,
		})
	})

	// ── Swagger UI ────────────────────────────────────────────────────────────
	// Serve the spec ourselves for doc.json (avoids gin-swagger's template
	// render path, which returned 500), and delegate everything else under
	// /swagger/ to the UI handler. A single wildcard route avoids gin's
	// static-vs-wildcard conflict panic.
	swaggerUI := ginSwagger.WrapHandler(
		swaggerFiles.NewHandler(),
		ginSwagger.URL("/swagger/doc.json"),
	)
	r.GET("/swagger/*any", func(c *gin.Context) {
		if c.Param("any") == "/doc.json" {
			c.Data(http.StatusOK, "application/json; charset=utf-8", swaggerDocs.SwaggerJSON)
			return
		}
		swaggerUI(c)
	})

	// ── API v1 ────────────────────────────────────────────────────────────────
	v1 := r.Group("/api/v1")

	// ── Public auth routes (no JWT required) ──────────────────────────────────
	authGroup := v1.Group("/auth")
	{
		authGroup.POST("/register", h.Auth.Register)
		authGroup.POST("/login", h.Auth.Login)
		authGroup.POST("/refresh", h.Auth.RefreshToken)
		authGroup.POST("/forgot-password", h.Auth.ForgotPassword)
		authGroup.POST("/reset-password", h.Auth.ResetPassword)
		authGroup.POST("/verify-email", h.Auth.VerifyEmail)
		authGroup.POST("/resend-verification", h.Auth.ResendVerification)
	}

	// ── Public share view (no JWT) ────────────────────────────────────────────
	v1.GET("/shared/:token", h.EMR.GetSharedDevice)

	// ── DynaX Studio device endpoints (bearer ingestion token; public) ────────
	// The desktop app authenticates with its own "<uuid>.<secret>" ingestion
	// token, independent of the platform JWT.
	v1.POST("/events", h.Studio.IngestEvents)
	v1.GET("/releases/current", h.Studio.CurrentRelease)
	// Stable public download link. Resolves the artefact from
	// DYNAX_RELEASE_ARTIFACT_URL, verifies it exists, then redirects -- so a
	// renamed or missing object surfaces as a readable 503 from this API
	// instead of a raw storage error in the user's browser tab.
	v1.GET("/releases/current/download", h.Studio.DownloadCurrent)
	// HEAD must be registered explicitly: gin matches methods exactly, so a
	// GET-only route answers 404 to HEAD. The download page probes this URL
	// with HEAD before navigating, and the updater may too.
	v1.HEAD("/releases/current/download", h.Studio.DownloadCurrent)

	// ── Protected routes (JWT required) ───────────────────────────────────────
	protected := v1.Group("")
	protected.Use(middleware.Authenticate(jwtMgr))
	{
		// ── Auth (self) ────────────────────────────────────────────────────────
		protected.GET("/auth/me", h.Auth.Me)
		protected.POST("/auth/logout", h.Auth.Logout)
		protected.POST("/auth/change-password", h.Auth.ChangePassword)

		// ── Notifications (all roles) ─────────────────────────────────────────
		notif := protected.Group("/notifications")
		{
			notif.GET("", h.Notifications.ListNotifications)
			notif.GET("/unread-count", h.Notifications.GetUnreadCount)
			notif.POST("/read-all", h.Notifications.MarkAllRead)
			notif.POST("/:notification_id/read", h.Notifications.MarkRead)
			notif.GET("/preferences", h.Notifications.GetPreferences)
			notif.PATCH("/preferences", h.Notifications.UpdatePreferences)
			notif.GET("/push/vapid-key", h.Notifications.VapidPublicKey)
			notif.POST("/push/subscribe", h.Notifications.SubscribePush)
		}

		// ── Calls (all roles) ─────────────────────────────────────────────────
		protected.POST("/calls/notify", h.Calls.Notify)

		// ── Rehab Credit — shared routes (all roles) ──────────────────────────
		// Mediloan-backed financing. These are role-aware rather than
		// role-gated: the service scopes what each caller can see and which
		// side of a session confirmation their role records.
		rehab := protected.Group("/rehab-credit")
		{
			rehab.GET("/plans", h.RehabCredit.ListPlans)
			rehab.GET("/plans/:plan_id", h.RehabCredit.GetPlan)
			rehab.POST("/sessions/:release_id/confirm", h.RehabCredit.ConfirmSession)
		}

		// ── DynaX Studio usage analytics (admin + professionals) ──────────────
		// The desktop app relays consented export events here with the
		// clinician's normal platform access token. Separate from the
		// ingestion-token telemetry on POST /events above: this one is
		// account-scoped and forwards a pseudonymous user id to GA4.
		studioUsage := protected.Group("/studio/usage")
		studioUsage.Use(middleware.RequireAdminOrProfessional())
		{
			studioUsage.POST("/events", h.StudioUsage.Ingest)
		}

		// ── DynaX Studio administration (admin only) ──────────────────────────
		studioAdmin := protected.Group("/studio")
		studioAdmin.Use(middleware.RequireAdmin())
		{
			studioAdmin.POST("/tokens", h.Studio.CreateToken)
			studioAdmin.GET("/tokens", h.Studio.ListTokens)
			studioAdmin.POST("/tokens/:token_id/revoke", h.Studio.RevokeToken)
		}

		// ── DynaX Scanner (video → 3D reconstruction) ─────────────────────────
		scannerGroup := protected.Group("/scanner")
		{
			scannerGroup.GET("/capture/config", h.Scanner.CaptureConfig)
			scannerGroup.GET("/scans", h.Scanner.ListScans)
			scannerGroup.POST("/scans", h.Scanner.CreateScan)
			scannerGroup.POST("/device-scans", h.Scanner.UploadDeviceScan)
			scannerGroup.GET("/scans/:id", h.Scanner.GetScan)
			scannerGroup.PUT("/scans/:id/input", h.Scanner.UploadInput)
			scannerGroup.POST("/scans/:id/reconstruction", h.Scanner.StartReconstruction)
			scannerGroup.GET("/assets/:id/download", h.Scanner.DownloadAsset)
		}

		// ── Messaging (all roles) ─────────────────────────────────────────────
		msg := protected.Group("/messages")
		{
			msg.GET("/conversations", h.Messaging.ListConversations)
			msg.POST("/admin", h.Messaging.StartAdminConversation)
			msg.POST("/conversations/:conversation_id", h.Messaging.GetOrCreateConversation)
			msg.GET("/conversations/:conversation_id/messages", h.Messaging.GetMessages)
			msg.POST("/conversations/:conversation_id/messages", h.Messaging.SendMessage)
			msg.POST("/conversations/:conversation_id/read", h.Messaging.MarkConversationRead)
		}

		// ── AI assistant (all roles) ──────────────────────────────────────────
		aiGroup := protected.Group("/ai")
		{
			aiGroup.POST("/query", h.AI.Query)
			aiGroup.GET("/history", h.AI.GetHistory)
			aiGroup.GET("/conversations/:conversation_id", h.AI.GetConversation)
			aiGroup.DELETE("/conversations/:conversation_id", h.AI.DeleteConversation)

			// Professional-only AI tools
			aiPro := aiGroup.Group("")
			aiPro.Use(middleware.RequireAdminOrProfessional())
			{
				aiPro.POST("/generate/soap-note", h.AI.GenerateSOAPNote)
				aiPro.POST("/generate/care-plan/:patient_id", h.AI.GenerateCarePlanSuggestion)
			}
		}

		// ── Patient routes ────────────────────────────────────────────────────
		patient := protected.Group("/patient")
		patient.Use(middleware.RequireRole(models.RolePatient))
		{
			patient.GET("/profile", h.Patient.GetProfile)
			patient.PATCH("/profile", h.Patient.UpdateProfile)
			patient.POST("/connect", h.Patient.ConnectToProfessional)
			patient.DELETE("/connect/:professional_id", h.Patient.DisconnectFromProfessional)
			patient.GET("/professionals", h.Patient.GetMyProfessionals)
			patient.GET("/appointments", h.Patient.GetAppointments)
			patient.POST("/appointments", h.Patient.RequestAppointment)
			patient.POST("/appointments/:appointment_id/cancel", h.Patient.CancelAppointment)
			patient.PATCH("/appointments/:appointment_id/reschedule", h.Patient.RescheduleAppointment)
			patient.GET("/sessions", h.Patient.GetSessions)
			patient.GET("/care-plans", h.Patient.GetCarePlans)
			patient.PATCH("/care-plans/:plan_id/tasks", h.Patient.UpdateCarePlanTasks)
			patient.GET("/follow-ups", h.Patient.ListFollowUps)
			patient.POST("/follow-ups/:follow_up_id/respond", h.Patient.RespondFollowUp)
			patient.GET("/rehab-history", h.Patient.GetRehabHistory)

			// Rehab Credit — patients apply; admin reviews.
			patient.POST("/rehab-credit/apply", h.RehabCredit.Apply)
		}

		// ── Professional routes (any professional role) ────────────────────────
		professional := protected.Group("/professional")
		professional.Use(middleware.RequireAdminOrProfessional())
		{
			professional.GET("/profile", h.Professional.GetProfile)
			professional.PATCH("/profile", h.Professional.UpdateProfile)
			professional.POST("/generate-code", h.Professional.GeneratePersonalCode)
			professional.POST("/share-code", h.Professional.ShareCode)

			// Patients under this professional
			professional.GET("/patients", h.Professional.ListPatients)
			professional.GET("/patients/:patient_id", h.Professional.GetPatient)

			// Appointments
			professional.GET("/appointments", h.Professional.ListAppointments)
			professional.POST("/appointments", h.Professional.CreateAppointment)
			professional.PATCH("/appointments/:appointment_id", h.Professional.UpdateAppointment)
			professional.POST("/appointments/:appointment_id/cancel", h.Professional.CancelAppointment)

			// Sessions
			professional.GET("/sessions", h.Professional.ListSessions)
			professional.POST("/sessions", h.Professional.CreateSession)
			professional.GET("/sessions/:session_id", h.Professional.GetSession)
		}

		// ── EMR routes (professionals + admin) ────────────────────────────────
		emr := protected.Group("/emr")
		emr.Use(middleware.RequireAdminOrProfessional())
		{
			// Clinical Notes
			emr.POST("/notes", h.EMR.CreateNote)
			emr.GET("/notes", h.EMR.ListNotes)
			emr.GET("/notes/:note_id", h.EMR.GetNote)
			emr.PATCH("/notes/:note_id", h.EMR.UpdateNote)
			emr.DELETE("/notes/:note_id", h.EMR.DeleteNote)

			emr.POST("/patient-records", h.EMR.CreatePatientRecord)
			emr.GET("/patient-records", h.EMR.ListPatientRecords)
			emr.GET("/patient-records/:record_id", h.EMR.GetPatientRecord)
			emr.PATCH("/patient-records/:record_id", h.EMR.UpdatePatientRecord)

			emr.POST("/follow-ups", h.EMR.CreateFollowUp)
			emr.GET("/follow-ups", h.EMR.ListFollowUps)

			// Care Plans
			emr.POST("/care-plans", h.EMR.CreateCarePlan)
			emr.GET("/care-plans", h.EMR.ListCarePlans)
			emr.PATCH("/care-plans/:plan_id", h.EMR.UpdateCarePlan)

			// Prosthetic / Orthotic Devices (P&O only, but admin too)
			emr.POST("/devices", h.EMR.CreateDeviceMeasurement)
			emr.GET("/devices", h.EMR.ListDeviceMeasurements)
			emr.PATCH("/devices/:device_id/status", h.EMR.UpdateDeviceStatus)
			emr.POST("/devices/:device_id/share", h.EMR.CreateDeviceShare)
			emr.GET("/devices/:device_id/comments", h.EMR.ListDeviceComments)
			emr.POST("/devices/:device_id/comments", h.EMR.AddDeviceComment)
		}

		// ── TheraPay routes ───────────────────────────────────────────────────
		therapay := protected.Group("/therapay")
		{
			// Plans — professionals create, patients and professionals read
			therapay.POST("/plans", middleware.RequireRole(models.RolePhysiotherapist, models.RoleAdmin), h.TheraPay.CreatePlan)
			therapay.GET("/plans", h.TheraPay.ListPlans)
			therapay.GET("/plans/:plan_id", h.TheraPay.GetPlan)
			therapay.POST("/plans/:plan_id/payments", middleware.RequireRole(models.RolePhysiotherapist, models.RoleAdmin), h.TheraPay.RecordPayment)
			therapay.POST("/plans/:plan_id/cancel", middleware.RequireRole(models.RolePhysiotherapist, models.RoleAdmin), h.TheraPay.CancelPlan)

			// Balance — patients view own; professionals/admin view any
			therapay.GET("/balance/:patient_id", h.TheraPay.GetPatientBalance)

			// Applications — patients apply; admin/professional review
			therapay.POST("/apply", middleware.RequireRole(models.RolePatient), h.TheraPay.ApplyForTheraPay)
			therapay.GET("/applications", middleware.RequireAdminOrProfessional(), h.TheraPay.ListApplications)
			therapay.POST("/applications/:application_id/review", middleware.RequireAdminOrProfessional(), h.TheraPay.ReviewApplication)
		}

		// ── Admin routes (admin only) ─────────────────────────────────────────
		admin := protected.Group("/admin")
		admin.Use(middleware.RequireAdmin())
		{
			admin.GET("/stats", h.Admin.GetStats)
			admin.GET("/analytics", h.Admin.GetAnalytics)
			admin.POST("/announce", h.Admin.Announce)
			admin.GET("/audit-logs", h.Admin.GetAuditLogs)

			// Users
			admin.GET("/users", h.Admin.ListUsers)
			admin.POST("/users/:user_id/deactivate", h.Admin.DeactivateUser)
			admin.POST("/users/:user_id/reactivate", h.Admin.ReactivateUser)

			// Professionals
			admin.GET("/professionals", h.Admin.ListProfessionals)
			admin.POST("/professionals/:professional_id/approve", h.Admin.ApproveProfessional)

			// Patients
			admin.GET("/patients", h.Admin.ListPatients)

			// Assignment
			admin.POST("/assign", h.Admin.AssignProfessional)

			// Studio analytics — derive the GA4 pseudonym for one account so
			// staff can find that account in GA4 User Explorer. Pure
			// computation; touches no database and reveals no account data.
			admin.GET("/studio-analytics/user-id/:account_id", h.StudioUsage.AdminPseudonym)

			// Rehab Credit — every money-touching action is admin-mediated,
			// since Mediloan has no API and an admin transcribes its report.
			adminRehab := admin.Group("/rehab-credit")
			{
				adminRehab.POST("/plans/:plan_id/review", h.RehabCredit.ReviewPlan)
				adminRehab.POST("/sessions/:release_id/mark-paid", h.RehabCredit.MarkSessionPaid)
				adminRehab.GET("/payouts/pending", h.RehabCredit.ListPendingPayouts)
				adminRehab.POST("/repayment/:check_id/mark", h.RehabCredit.MarkRepaymentStatus)
			}
		}
	}

	// ── 404 handler ───────────────────────────────────────────────────────────
	r.NoRoute(func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{
			"success": false,
			"error": gin.H{
				"code":    "ROUTE_NOT_FOUND",
				"message": "The requested endpoint does not exist",
			},
		})
	})

	return r
}
