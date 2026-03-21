// Event shapes matching the Memoria backend contract (backend-contract.md).

export interface InstancePayload {
  instance_id: string;
  name: string;
  host: string;
  port: number;
  environment: "development" | "production" | "staging";
  os?: string | null;
  arch?: string | null;
  zeroclaw_version?: string | null;
  model_default?: string | null;
  tags?: string[];
  is_pinned?: boolean;
}

export interface SessionStartPayload {
  session_id: string;
  instance_id: string;
  trigger: "cli" | "api" | "scheduled" | "webhook";
  working_dir?: string | null;
  git_repo?: string | null;
  git_branch?: string | null;
  git_commit?: string | null;
  model_override?: string | null;
  started_at?: string | null;
  notes?: string | null;
}

export interface SessionEndPayload {
  status: "running" | "completed" | "failed" | "killed";
  ended_at?: string;
  duration_ms?: number;
  total_tokens?: number;
  total_cost_usd?: number;
  task_count?: number;
  action_count?: number;
  exit_code?: number;
  notes?: string;
}

export interface TaskStartPayload {
  task_id: string;
  session_id: string;
  instance_id: string;
  title: string;
  description?: string | null;
  type: "code" | "research" | "file_ops" | "shell" | "browser" | "data";
  technologies?: string[];
  status: "in_progress" | "completed" | "failed";
  priority?: "low" | "medium" | "high";
  started_at?: string | null;
  tags?: string[];
}

export interface TaskEndPayload {
  status: "in_progress" | "completed" | "failed";
  completed_at?: string | null;
  duration_ms?: number | null;
  total_tokens?: number;
  thinking_tokens?: number;
  output_tokens?: number;
  total_cost_usd?: number;
  action_count?: number;
  is_bookmarked?: boolean;
  rating?: number;
  error?: string | null;
}

export interface ActionPayload {
  action_id: string;
  task_id: string;
  instance_id: string;
  type: "file_read" | "file_write" | "shell" | "llm_call" | "http" | "tool_use";
  tool_name: string;
  command?: string | null;
  file_path?: string | null;
  file_size_bytes?: number | null;
  stdout?: string | null;
  stderr?: string | null;
  exit_code?: number | null;
  permission_level: "read" | "write" | "admin" | "dangerous";
  status: "success" | "failed" | "skipped";
  started_at: string;
  ended_at: string;
  duration_ms: number;
  // PERFORMED edge fields (execution context)
  sequence: number;
  step_name: string;
  reasoning?: string | null;
  thinking_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  model_used?: string | null;
  latency_ms?: number | null;
  cost_usd?: number;
  retry_count?: number;
  is_recovery?: boolean;
}
