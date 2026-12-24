import { api, apiFetch, authFetch, resolveApiAssetUrl } from "@/lib/api";

export type ApiGoal = {
  id: string;
  type: "work" | "exam" | "certification" | "skill" | "reading" | "language" | "habit";
  title: string;
  deadline: string;
  daily_hours: number;
  current_level: string;
  status: "active" | "completed" | "paused" | "abandoned";
  meta?: Record<string, unknown>;
  created_at: string;
  work_schedule?: "weekday" | "weekend" | "all";
  kb_id?: string | null;
  version?: number;
  description?: string | null;
  contract?: {
    baseline?: string | null;
    success_criteria?: string[];
    must_cover?: string[];
    may_skip?: string[];
    constraints?: Record<string, unknown>;
  };
  intent_version?: number;
};

export type GoalProgress = {
  goal_id: string;
  total_tasks: number;
  completed_tasks: number;
  avg_completion_rate: number;
  streak_days: number;
  debt_count: number;
  days_ahead_or_behind: number | null;
};

type TaskScheduleInput = {
  title: string;
  description?: string;
  goalId: string;
  estimatedMinutes: number;
  date: string;
  priority: ApiTask["priority"];
  inboxTaskId?: string;
  blocks: Array<{
    id: string;
    label: string;
    taskId?: string | null;
    goalTitle?: string | null;
    startHour: number;
    durationMinutes: number;
    color: string;
    progress?: number;
  }>;
};

export type ApiTask = {
  id: string;
  title: string;
  description?: string | null;
  goalId: string;
  goalTitle: string;
  done: boolean;
  inbox?: boolean;
  unlinked?: boolean;
  status: "pending" | "in_progress" | "completed" | "skipped" | "abandoned";
  estimatedMinutes: number;
  actualMinutes: number | null;
  date: string;
  priority: "high" | "medium" | "low";
  masteryLevel: string;
  executionGuide: {
    why_now?: string;
    steps?: string[];
    deliverable?: string;
    done_criteria?: string[];
    prerequisites?: string[];
    source_refs?: Array<{ item_id: string; item_title: string; locator: string; snippet?: string }>;
  };
};

export type MeetingAction = { title: string; date: string | null; quote: string };
export type PdfCoverage = { totalPages: number; textPages: number[] };
export type PdfAnswer = PdfCoverage & { answer: string; citations: { page: number; quote: string }[] };

export type ApiNote = {
  id: string;
  goalId: string;
  goalTitle: string;
  taskId: string | null;
  title: string;
  content: string;
  noteType: string;
  date: string;
  savedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ApiKnowledgeBase = {
  id: string;
  name: string;
  description: string;
  goal_id: string | null;
  item_count: number;
  created_at: string;
};

export type ApiSourceMetadata = {
  document_type: "syllabus" | "textbook" | "past_exam" | "course_material" | "reference" | "study_note" | "learning_evidence" | "other";
  authority: "official" | "publisher" | "institution" | "teacher" | "community" | "personal" | "unknown";
  difficulty: "introductory" | "intermediate" | "advanced" | "mixed" | "unknown";
  language: string;
  edition: string;
  published_year?: number;
  scope_topics: string[];
  covered_chapters: string[];
  learning_use: Array<"define_scope" | "plan_sequence" | "execute_task" | "answer_question" | "verify_mastery">;
  exclusions: string[];
  review_status: "confirmed";
  provenance: "user" | "ai_reviewed" | "imported";
  processing_policy: "local_only" | "cloud_allowed";
  rationale: string;
};

export type ApiSourceMetadataProposal = {
  id: string;
  item_id: string;
  proposed_role: ApiKnowledgeFile["sourceRole"];
  proposed_metadata: ApiSourceMetadata;
  confidence: number;
  rationale: string;
  status: "draft" | "accepted" | "rejected" | "superseded";
  reviewed_at: string;
  created_at: string;
};

export type ApiKnowledgeMapVersion = {
  id: string;
  goal_id: string;
  version: number;
  status: "draft" | "active" | "superseded";
  change_summary: Record<string, { added: unknown[]; removed: unknown[]; changed: unknown[] }>;
  reason: string;
  generated_by: string;
  parent_version_id: string | null;
  activated_at: string | null;
  created_at: string | null;
};

export type ApiKnowledgeFile = {
  id: string;
  name: string;
  size: string;
  uploadDate: string;
  type: string;
  goalIds: string[];
  kbId: string;
  kbIds: string[];
  taskId: string;
  status: string;
  error: string | null;
  retryCount: number;
  contentLength: number;
  summary: string;
  sourceUrl: string | null;
  sourceRole: "scope" | "reference" | "note" | "evidence";
  sourceMetadata: Partial<ApiSourceMetadata>;
  content: string;
  contentFormat: "plain" | "markdown" | "html";
  mediaPreviewStatus: "none" | "queued" | "processing" | "ready" | "failed";
  mediaPreviewError: string | null;
  mediaMetadata: ApiMediaMetadata;
  mediaHasPlayback: boolean;
  mediaHasPoster: boolean;
  mediaHasWaveform: boolean;
};

export type ApiKnowledgeMap = {
  goal_id: string;
  status: "draft" | "confirmed";
  generated_by: string;
  map_version?: ApiKnowledgeMapVersion;
  created_concepts: number;
  created_edges: number;
  sources: Array<{
    item_id: string;
    title: string;
    source_role: string;
    content_version: number;
    concept_count: number;
    extraction_method?: string;
    degradation_reason?: string | null;
  }>;
  graph: {
    concepts: Array<{
      id: string;
      name: string;
      description: string;
      mastery_score: number;
      retention: number;
      status: string;
      provenance_type: string;
      review_status: "draft" | "confirmed" | "rejected";
      source_refs: Array<{ item_id: string; item_title: string; content_version: number; start_char: number; end_char: number; snippet: string }>;
      aliases: string[];
      merged_into_id: string | null;
      lifecycle_status: string;
    }>;
    resources: Array<{ id: string; title: string; source_type: string; source_role: string; source_metadata: Partial<ApiSourceMetadata>; content_version: number }>;
    edges: Array<{
      id: string;
      source_concept_id: string;
      target_concept_id: string | null;
      resource_item_id: string | null;
      relation_type: string;
      confidence: number;
      evidence_count: number;
      basis: string;
      review_status: "draft" | "confirmed" | "rejected";
    }>;
  };
};

export type ApiMediaMetadata = {
  kind?: "audio" | "video";
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  bitRate?: number | null;
  sourceFormat?: string;
  sourceSize?: number;
  previewFormat?: string;
};

export type ApiMediaPreview = {
  status: ApiKnowledgeFile["mediaPreviewStatus"];
  error: string | null;
  metadata: ApiMediaMetadata;
  hasPlayback: boolean;
  hasPoster: boolean;
  hasWaveform: boolean;
};

export type ApiKnowledgeFileVersion = {
  id: string;
  filename: string;
  size: string;
  createdAt: string;
};

export type LearnerProfile = {
  consistency_score: number | null;
  weekly_active_days: number | null;
  avg_session_duration_mins: number | null;
  avg_daily_investment_mins: number | null;
  completion_rate_30d: number | null;
  mastery_rate_30d: number | null;
  preferred_hour_start: number | null;
  preferred_hour_end: number | null;
  event_count: number;
};

export type LearnerMemories = {
  short_term: Array<{ id: string; summary: string; kind: string }>;
  episodic: Array<{ id: string; summary: string; memory_type: string; relevance: number }>;
  semantic: Array<{ id: string; summary: string; value?: Record<string, unknown>; confidence?: number }>;
};

export type AgentStreamEvent = {
  event: string;
  data: Record<string, unknown>;
};

export type AgentActionOperation = {
  operation_id: string;
  entity: string;
  entity_id: string;
  field: string;
  before: unknown;
  after: unknown;
  label: string;
  reason: string;
};

export type AgentActionApproval = {
  id: string;
  status: string;
  change_hash: string;
  change_set_version: number;
  run_state_version: number;
  policy_decision: { risk?: "low" | "medium" | "high"; reasons?: string[] };
  change_set: {
    summary?: string;
    warnings?: string[];
    operations?: AgentActionOperation[];
  };
};

export type AgentActionAlternative = {
  id: "preview_goal_deadline_extension" | "analyze_deadline_risk_only" | "rebuild_within_deadline" | string;
  label: string;
  description: string;
};

export type AgentActionResult = {
  last_output?: { verification?: { verified?: boolean } };
  summary?: string;
  undo_available?: boolean;
  outcome?: "safe_policy_rejection" | string;
  action_fulfilled?: boolean;
  reason_code?: "deadline_conflict" | string;
  alternatives?: AgentActionAlternative[];
};

export type AgentActionRun = {
  trace?: { review_steps?: string[]; session_id?: string };
  id: string;
  goal_id: string | null;
  request: string;
  status: "queued" | "executing" | "waiting_approval" | "waiting_input" | "retrying" | "replanning" | "paused" | "completed" | "failed" | "rejected" | "cancelled" | "compensating" | "rolled_back";
  current_step: number;
  error: string | null;
  result: AgentActionResult | null;
  created_at?: string | null;
  updated_at?: string | null;
  plan: Array<{ index?: number; title?: string; tool_name?: string }>;
  steps: Array<{ id: string; index: number; tool_name: string; status: string; risk: string; error?: string | null }>;
  approvals: AgentActionApproval[];
  events: Array<{ id: string; sequence: number; type: string; summary: string }>;
  budgets: {
    steps: { used: number; limit: number };
    tokens: { used: number; limit: number };
  };
  run_kind?: "user" | "suggestion" | "investigation" | string;
  investigation?: {
    draft?: { title: string; body: string; format: string };
    drafts?: Array<{ id: string; title: string; body: string; format: string }>;
    findings?: string[];
    phase: "investigating" | "waiting_input" | "proposal" | "completed";
    objective: string;
    hypotheses: Array<{ id: string; statement: string; confidence: number; status: "open" | "supported" | "rejected" }>;
    evidence: Array<{ id: string; label: string; summary: string; tool_name: string }>;
    attempted_tools: string[];
    candidate_interventions: Array<{ id?: string; label?: string; risk?: string; projected_minutes?: number }>;
    pending_question?: string | null;
    next_action?: { rationale?: string; tool_name?: string | null; expected_information_gain?: number } | null;
    confidence: number;
    iteration: number;
    stop_reason?: string | null;
  } | null;
};

export type CoachArchiveMessage = { id: string; role: "user" | "assistant"; content: string; created_at?: string };
export type CoachArchiveConversation = {
  id: string;
  session_id: string;
  goal_id: string | null;
  goal_title: string;
  title: string;
  summary: string;
  pilo_feedback: string;
  messages: CoachArchiveMessage[];
  association: string;
  is_favorite: boolean;
  created_at: string;
  updated_at: string;
};
export type InsightSettings = {
  delivery:boolean; load:boolean; missing:boolean; reply:boolean; delay:boolean; priority:boolean;
  frequency:"critical" | "balanced" | "active"; quiet:boolean; start:string; end:string;
};
export type WorkInsight = {
  goal_id:string; title:string; summary:string; kind:string; day:string; key:string;
  label:string; evidence:string; urgent:boolean;
};
export type CoachPreferencesPayload = {
  learning: "off" | "confirm" | "auto";
  hiddenPatterns: ("time" | "duration" | "feedback")[];
  insights: InsightSettings;
  expandSteps: boolean;
  scheduleLimit: 1 | 3 | 5 | 10 | 0;
  autonomy: "answer" | "suggest" | "assist";
  reasoning: "fast" | "auto" | "deep";
  memory: "session" | "project" | "personal";
  model: "auto" | "local" | "cloud";
  followContext: boolean;
  tone: "natural" | "warm" | "direct" | "socratic";
  initiative: "quiet" | "balanced" | "proactive";
  detail: "brief" | "balanced" | "deep";
  celebrateProgress: boolean;
  motion: "calm" | "lively";
};
export type CoachArchive = {
  version: number;
  conversations: CoachArchiveConversation[];
  preferences: CoachPreferencesPayload | null;
};

export async function streamAgentMessage(
  body: {
    message: string;
    goal_id?: string;
    session_id: string;
    report_kind?: "weekly_work";
    preview_run_id?: string;
    preview_hash?: string;
    review_turn?: string;
    pilo_preferences?: CoachPreferencesPayload;
  },
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
) {
  const response = await authFetch("/api/v1/agent/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`AI 助手连接失败 (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const event = block.split("\n").find((line) => line.startsWith("event:"))?.slice(6).trim() ?? "message";
      const raw = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
      if (!raw) continue;
      let data: Record<string, unknown> = {};
      try { data = JSON.parse(raw) as Record<string, unknown>; }
      catch { data = { text: raw }; }
      onEvent({ event, data });
    }
  }
}

export const productApi = {
  pdfCoverage: (id: string) => api.get<PdfCoverage>(`/api/v1/knowledge/files/${encodeURIComponent(id)}/pdf-coverage`),
  askPdf: (id: string, question: string) => api.post<PdfAnswer>(`/api/v1/knowledge/files/${encodeURIComponent(id)}/pdf-question`, { question }),
  previewMeetingActions: (noteId: string) => api.post<{ version: number; actions: MeetingAction[] }>(`/api/v1/agent/meeting-actions/${encodeURIComponent(noteId)}/preview`, {}),
  confirmMeetingActions: (noteId: string, version: number, actions: MeetingAction[]) => api.post<ApiTask[]>(`/api/v1/agent/meeting-actions/${encodeURIComponent(noteId)}/confirm`, { version, actions }),
  listActionRuns: (limit = 20) => api.get<AgentActionRun[]>(`/api/v2/agent/runs?limit=${limit}`),
  getActionRun: (runId: string) => api.get<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}`),
  approveActionRun: (runId: string, approval: AgentActionApproval, highRiskConfirmed: boolean) => api.post<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}/approve`, {
    approval_id: approval.id,
    change_hash: approval.change_hash,
    change_set_version: approval.change_set_version,
    run_state_version: approval.run_state_version,
    high_risk_confirmed: highRiskConfirmed,
  }),
  rejectActionRun: (runId: string, approvalId: string) => api.post<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}/reject`, {
    approval_id: approvalId,
    reason: "用户在 AI 助手中选择保留原计划",
  }),
  cancelActionRun: (runId: string) => api.post<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}/cancel`, {}),
  retryActionRun: (runId: string) => api.post<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}/retry`, {}),
  submitActionRunInput: (runId: string, answer: string) => api.post<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}/input`, { answer }),
  undoActionRun: (runId: string) => api.post<AgentActionRun>(`/api/v2/agent/runs/${encodeURIComponent(runId)}/undo`, {}),
  listGoals: () => api.get<ApiGoal[]>("/api/v1/goals"),
  getGoal: (id: string) => api.get<ApiGoal>(`/api/v1/goals/${id}`),
  getGoalsProgress: () => api.get<GoalProgress[]>("/api/v1/goals/progress"),
  getGoalProgress: (id: string) => api.get<GoalProgress>(`/api/v1/goals/${id}/progress`),
  createGoal: (body: {
    type: ApiGoal["type"];
    title: string;
    deadline: string;
    daily_hours: number;
    current_level: string;
    work_schedule: string;
  }) => api.post<ApiGoal>("/api/v1/goals", body),
  updateGoal: (id: string, body: Partial<Pick<ApiGoal, "type" | "title" | "deadline" | "daily_hours" | "current_level" | "work_schedule" | "status">>) => api.patch<ApiGoal>(`/api/v1/goals/${id}`, body),
  getGoalPlan: (id: string) => api.get<{ plan: unknown | null }>(`/api/v1/goals/${id}/plan`),
  deleteGoal: (id: string) => api.del(`/api/v1/goals/${id}`),
  listTasks: (date?: string, range?: { dateFrom?: string; dateTo?: string }) => {
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (range?.dateFrom) params.set("date_from", range.dateFrom);
    if (range?.dateTo) params.set("date_to", range.dateTo);
    const query = params.toString();
    return api.get<ApiTask[]>(`/api/v1/tasks${query ? `?${query}` : ""}`);
  },
  createTask: (body: {
    title: string;
    description?: string;
    goalId: string;
    estimatedMinutes: number;
    date: string;
    priority: ApiTask["priority"];
  }) => api.post<ApiTask>("/api/v1/tasks", body),
  captureTask: (body: { title: string; date?: string; goalId?: string; description?: string; priority?: ApiTask["priority"] }) =>
    api.post<ApiTask>("/api/v1/tasks/inbox", body),
  editTaskWithSchedule: (id: string, body: TaskScheduleInput) =>
    api.put<ApiTask>(`/api/v1/tasks/${encodeURIComponent(id)}/with-schedule`, body),
  createTaskWithSchedule: (body: TaskScheduleInput) => api.post<ApiTask>("/api/v1/tasks/with-schedule", body),
  updateTask: (id: string, body: Partial<Pick<ApiTask, "title" | "description" | "done" | "estimatedMinutes" | "date" | "priority">> & {
    expectedVersion?: number;
    rescheduleTrigger?: "user_manual" | "overload_recovery" | "deviation_recovery";
    recoveryStrategy?: "minimum" | "standard" | "sprint";
  }) => api.patch<ApiTask>(`/api/v1/tasks/${id}`, body),
  observeTaskStart: (id: string) => api.post<ApiTask>(`/api/v1/tasks/${id}/observe-start`, {}),
  deleteTask: (id: string) => api.del(`/api/v1/tasks/${id}`),
  recordActualMinutes: (id: string, actualMinutes: number) => api.patch<ApiTask>(`/api/v1/tasks/${id}`, { actual_mins: actualMinutes }),
  listNotes: (goalId?: string) => api.get<ApiNote[]>(`/api/v1/knowledge/notes${goalId ? `?goal_id=${encodeURIComponent(goalId)}` : ""}`),
  createNote: (body: { goalId: string | null; title: string; content: string; noteType: string }) => api.post<ApiNote>("/api/v1/knowledge/notes", body),
  updateNote: (id: string, body: { goalId?: string | null; title?: string; content?: string }) => api.patch<ApiNote>(`/api/v1/knowledge/notes/${id}`, body),
  deleteNote: (id: string) => api.del(`/api/v1/knowledge/${id}`),
  listKnowledgeBases: async () => (await api.get<{ items: ApiKnowledgeBase[] }>("/api/v1/knowledge/kbs")).items,
  createKnowledgeBase: (body: { name: string; description?: string; goal_id?: string | null }) => api.post<ApiKnowledgeBase>("/api/v1/knowledge/kbs", body),
  updateKnowledgeBase: (id: string, body: { name?: string; description?: string; goal_id?: string | null }) => api.patch<ApiKnowledgeBase>(`/api/v1/knowledge/kbs/${id}`, body),
  deleteKnowledgeBase: (id: string) => api.del(`/api/v1/knowledge/kbs/${id}`),
  listKnowledgeFiles: async (scope?: { goalId: string; limit: number }) => {
    const query = scope ? `?goal_id=${encodeURIComponent(scope.goalId)}&limit=${scope.limit}` : "";
    return (await api.get<{ items: ApiKnowledgeFile[] }>(`/api/v1/knowledge/files${query}`)).items;
  },
  uploadKnowledgeFile: (file: File, body: { kbIds?: string[]; goalIds?: string[]; sourceRole?: ApiKnowledgeFile["sourceRole"] }) => {
    const form = new FormData();
    form.append("file", file);
    body.kbIds?.forEach((kbId) => {
      if (kbId) form.append("kb_ids", kbId);
    });
    body.goalIds?.forEach((goalId) => {
      if (goalId) form.append("goal_ids", goalId);
    });
    if (body.sourceRole) form.append("source_role", body.sourceRole);
    return apiFetch<ApiKnowledgeFile>("/api/v1/knowledge/upload", { method: "POST", body: form });
  },
  importKnowledgeUrl: (body: { url: string; title?: string; kb_ids?: string[]; goal_ids?: string[]; source_role?: ApiKnowledgeFile["sourceRole"] }) => api.post<ApiKnowledgeFile>("/api/v1/knowledge/url", body),
  updateKnowledgeFile: (id: string, body: { title?: string; summary?: string; kb_ids?: string[]; goal_ids?: string[]; content?: string; content_format?: "plain" | "markdown" | "html"; source_role?: ApiKnowledgeFile["sourceRole"]; source_metadata?: Partial<ApiSourceMetadata> }) => api.patch<ApiKnowledgeFile>(`/api/v1/knowledge/files/${id}`, body),
  proposeSourceMetadata: (id: string) => api.post<ApiSourceMetadataProposal>(`/api/v1/knowledge/files/${id}/metadata-proposals`, {}),
  listSourceMetadataProposals: async (id: string) => (await api.get<{ items: ApiSourceMetadataProposal[] }>(`/api/v1/knowledge/files/${id}/metadata-proposals`)).items,
  reviewSourceMetadataProposal: (id: string, proposalId: string, body: { action: "accepted" | "rejected"; source_role?: ApiKnowledgeFile["sourceRole"]; source_metadata?: Partial<ApiSourceMetadata> }) => api.post<{ proposal: ApiSourceMetadataProposal; file: ApiKnowledgeFile }>(`/api/v1/knowledge/files/${id}/metadata-proposals/${proposalId}/review`, body),
  buildKnowledgeMap: (goalId: string) => api.post<ApiKnowledgeMap>("/api/v1/intelligence/knowledge-map/build", { goal_id: goalId }),
  reviewKnowledgeMap: (body: { goal_id: string; concept_ids?: string[]; edge_ids?: string[]; action: "confirmed" | "rejected" }) => api.post<ApiKnowledgeMap>("/api/v1/intelligence/knowledge-map/review", body),
  updateKnowledgeConcept: (id: string, body: { name?: string; description?: string; review_status?: "draft" | "confirmed" | "rejected" }) => api.patch<ApiKnowledgeMap["graph"]["concepts"][number]>(`/api/v1/intelligence/concepts/${id}`, body),
  listKnowledgeMapVersions: async (goalId: string) => (await api.get<{ items: ApiKnowledgeMapVersion[] }>(`/api/v1/intelligence/knowledge-map/${goalId}/versions`)).items,
  activateKnowledgeMapVersion: (goalId: string, version: number) => api.post<{ restored_from: number; map_version: ApiKnowledgeMapVersion; graph: ApiKnowledgeMap["graph"] }>(`/api/v1/intelligence/knowledge-map/${goalId}/versions/${version}/activate`, { reason: "用户从资料空间恢复历史版本" }),
  mergeKnowledgeConcepts: (body: { goal_id: string; source_concept_ids: string[]; target_concept_id: string; reason?: string }) => api.post<{ target: ApiKnowledgeMap["graph"]["concepts"][number]; merged_ids: string[]; map_version: ApiKnowledgeMapVersion; graph: ApiKnowledgeMap["graph"] }>("/api/v1/intelligence/concepts/merge", body),
  splitKnowledgeConcept: (id: string, body: { goal_id: string; parts: Array<{ name: string; description?: string }>; reason?: string }) => api.post<{ source_id: string; parts: ApiKnowledgeMap["graph"]["concepts"]; map_version: ApiKnowledgeMapVersion; graph: ApiKnowledgeMap["graph"] }>(`/api/v1/intelligence/concepts/${id}/split`, body),
  previewKnowledgeImpact: (body: { goal_id: string; source_item_id?: string; proposed_source_role?: ApiKnowledgeFile["sourceRole"]; proposed_source_metadata?: Partial<ApiSourceMetadata>; proposed_goal_contract?: Record<string, unknown> }) => api.post<{ affected_concepts: ApiKnowledgeMap["graph"]["concepts"]; affected_tasks: Array<{ id: string; title: string; scheduled_date: string }>; plan_requires_review: boolean; map_requires_review: boolean; reasons: string[]; safe_default: string }>("/api/v1/intelligence/knowledge-map/impact-preview", body),
  fetchKnowledgeFile: async (id: string) => {
    const response = await authFetch(`/api/v1/knowledge/files/${id}/serve`);
    if (!response.ok) throw new Error(`文件预览加载失败 (${response.status})`);
    return response.blob();
  },
  getMediaPreview: (id: string) => api.get<ApiMediaPreview>(`/api/v1/knowledge/files/${id}/media-preview`),
  retryMediaPreview: (id: string) => api.post<ApiMediaPreview>(`/api/v1/knowledge/files/${id}/media-preview/retry`, {}),
  mediaAssetUrl: (id: string, asset: "source" | "playback" | "poster" | "waveform") => resolveApiAssetUrl(
    asset === "source"
      ? `/api/v1/knowledge/files/${id}/serve`
      : `/api/v1/knowledge/files/${id}/media/${asset}`,
  ) ?? "",
  listKnowledgeFileVersions: (id: string) => api.get<ApiKnowledgeFileVersion[]>(`/api/v1/knowledge/files/${id}/versions`),
  replaceKnowledgeFile: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return apiFetch<ApiKnowledgeFile>(`/api/v1/knowledge/files/${id}/replace`, { method: "POST", body: form });
  },
  restoreKnowledgeFileVersion: (id: string, versionId: string) => api.post<ApiKnowledgeFile>(`/api/v1/knowledge/files/${id}/versions/${versionId}/restore`, {}),
  retryKnowledgeFile: (id: string) => api.post<ApiKnowledgeFile>(`/api/v1/knowledge/${id}/retry`, {}),
  deleteKnowledgeFile: (id: string) => api.del(`/api/v1/knowledge/${id}`),
  getLearnerProfile: async (goalId?: string) => (await api.get<{ profile: LearnerProfile | null }>(`/api/v1/learner/profile${goalId ? `?goal_id=${encodeURIComponent(goalId)}` : ""}`)).profile,
  getLearnerMemories: (goalId?: string) => api.get<LearnerMemories>(`/api/v1/learner/memories${goalId ? `?goal_id=${encodeURIComponent(goalId)}` : ""}`),
  getCoachModels: () => api.get<{local: boolean; cloud: boolean}>("/api/v1/coach/models"),
  getCoachArchive: () => api.get<CoachArchive>("/api/v1/coach/archive"),
  saveCoachConversation: (conversation: CoachArchiveConversation) => api.put<CoachArchiveConversation>(`/api/v1/coach/conversations/${encodeURIComponent(conversation.id)}`, conversation),
  deleteCoachConversation: (conversationId: string) => api.del(`/api/v1/coach/conversations/${encodeURIComponent(conversationId)}`),
  saveCoachPreferences: (preferences: CoachPreferencesPayload) => api.put<CoachPreferencesPayload>("/api/v1/coach/preferences", preferences),
  importCoachArchive: (conversations: CoachArchiveConversation[]) => api.put<{ imported: number }>("/api/v1/coach/archive", conversations),
};
