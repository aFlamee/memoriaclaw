# Memoria API — Frontend Contract

**Base URL:** `http://localhost:8000`
**Interactive docs (Swagger):** `http://localhost:8000/docs`
**OpenAPI JSON:** `http://localhost:8000/openapi.json`

All request bodies are JSON. All responses are JSON. No authentication required for MVP.

---

## Table of Contents

1. [System](#1-system)
2. [Instances](#2-instances)
3. [Sessions](#3-sessions)
4. [Tasks](#4-tasks)
5. [Actions](#5-actions)
6. [Templates & DAG](#6-templates--dag)
7. [Analytics](#7-analytics)
8. [Shared Types](#8-shared-types)
9. [Error Format](#9-error-format)
10. [Data Flow Overview](#10-data-flow-overview)

---

## 1. System

### `GET /health`

Health check.

**Response `200`**

```json
{ "status": "ok", "service": "memoria-api" }
```

---

## 2. Instances

Instances are individual zeroclaw agent servers (dev machine, VPS, etc.).

### `POST /instances`

Register or update a zeroclaw instance. Called on agent boot. Idempotent.

**Request body**

```json
{
  "instance_id": "inst_heilbronn_dev", // string, required — unique stable ID
  "name": "heilbronn-dev", // string, required
  "host": "192.168.1.10", // string, required
  "port": 3000, // int, required
  "environment": "development", // "development" | "production" | "staging"
  "os": "ubuntu-24.04", // string | null
  "arch": "x86_64", // string | null
  "zeroclaw_version": "0.4.2", // string | null
  "model_default": "claude-3-7-sonnet", // string | null
  "tags": ["main", "rust"], // string[]
  "is_pinned": true // bool (pin to top of list)
}
```

**Response `201`**

```json
{ "instance_id": "inst_heilbronn_dev", "status": "registered" }
```

---

### `PATCH /instances/{instance_id}/heartbeat`

Keep-alive ping. Updates `last_seen_at` and sets status to `"online"`.

**Response `200`**

```json
{ "status": "ok", "last_seen_at": "2026-03-21T14:32:00Z" }
```

---

### `GET /instances`

List all registered instances ordered by pinned status then last activity.

**Response `200`** — array of `InstanceOut`

```json
[
  {
    "instance_id": "inst_heilbronn_dev",
    "name": "heilbronn-dev",
    "host": "192.168.1.10",
    "port": 3000,
    "environment": "development",
    "os": "ubuntu-24.04",
    "arch": "x86_64",
    "zeroclaw_version": "0.4.2",
    "model_default": "claude-3-7-sonnet",
    "registered_at": "2026-03-21T08:00:00Z",
    "last_seen_at": "2026-03-21T14:32:00Z",
    "status": "online", // "online" | "offline" | "idle"
    "is_pinned": true,
    "tags": ["main", "rust"],
    "session_count": 42
  }
]
```

> **Dashboard logic:** Mark an instance as visually offline when
> `now - last_seen_at > 90 seconds`. The backend does not auto-update
> this field — your frontend should compute it.

---

### `GET /instances/{instance_id}`

Get a single instance by ID.

**Response `200`** — `InstanceOut` (same shape as list item above)
**Response `404`** — instance not found

---

### `GET /instances/{instance_id}/usage/weekly`

Token and cost aggregates for the last 7 days.

**Response `200`**

```json
{
  "instance_id": "inst_heilbronn_dev",
  "instance_name": "heilbronn-dev",
  "sessions": 42,
  "tasks": 156,
  "actions": 3421,
  "total_tokens": 1234567,
  "total_cost_usd": 25.84
}
```

---

## 3. Sessions

A session is one invocation of zeroclaw from start to finish.

### `POST /sessions`

Record the start of a new session.

**Request body**

```json
{
  "session_id": "sess_20260321_001", // string, required
  "instance_id": "inst_heilbronn_dev", // string, required
  "trigger": "cli", // "cli" | "api" | "scheduled" | "webhook"
  "working_dir": "/home/meet/projects", // string | null
  "git_repo": "github.com/meet/x", // string | null
  "git_branch": "main", // string | null
  "git_commit": "a3f9c12", // string | null
  "model_override": null, // string | null  (null = use instance default)
  "started_at": "2026-03-21T13:00:00Z", // datetime | null (defaults to now)
  "notes": "Building Neo4j layer" // string | null
}
```

**Response `201`**

```json
{ "session_id": "sess_20260321_001", "status": "recorded" }
```

---

### `PATCH /sessions/{session_id}`

Update a session — typically called when it ends.

**Request body** (all fields optional, send only what changed)

```json
{
  "status": "completed", // "running" | "completed" | "failed" | "killed"
  "ended_at": "2026-03-21T13:47:22Z",
  "duration_ms": 2842000,
  "total_tokens": 18420,
  "total_cost_usd": 0.3847,
  "task_count": 3,
  "action_count": 41,
  "exit_code": 0,
  "notes": "Updated note"
}
```

**Response `200`**

```json
{ "session_id": "sess_20260321_001", "status": "recorded" }
```

---

### `GET /sessions/{session_id}`

Get a session by ID.

**Response `200`**

```json
{
  "session_id": "sess_20260321_001",
  "instance_id": "inst_heilbronn_dev",
  "trigger": "cli",
  "working_dir": "/home/meet/projects",
  "git_repo": "github.com/meet/x",
  "git_branch": "main",
  "git_commit": "a3f9c12",
  "model_override": null,
  "started_at": "2026-03-21T13:00:00Z",
  "ended_at": "2026-03-21T13:47:22Z",
  "duration_ms": 2842000,
  "status": "completed",
  "total_tokens": 18420,
  "total_cost_usd": 0.3847,
  "task_count": 3,
  "action_count": 41,
  "exit_code": 0,
  "notes": "Building Neo4j layer"
}
```

---

### `GET /sessions/{session_id}/cost-breakdown`

Cost breakdown for a session, grouped by task and by tool.

**Response `200`**

```json
{
  "session_id": "sess_20260321_001",
  "total_cost_usd": 0.3847,
  "by_task": [
    {
      "task_id": "task_obs_001",
      "title": "Create observer crate",
      "cost_usd": 0.1643,
      "tokens": 7840
    }
  ],
  "by_tool": [
    { "tool_name": "bash", "action_count": 12, "cost_usd": 0.15 },
    { "tool_name": "read_file", "action_count": 8, "cost_usd": 0.04 }
  ]
}
```

---

## 4. Tasks

A task is one goal an agent pursues within a session. The same task title run multiple times creates a TaskTemplate automatically.

### `POST /tasks`

Record a new task. Auto-creates/increments the matching `TaskTemplate`.

**Request body**

```json
{
  "task_id": "task_obs_001", // string, required
  "session_id": "sess_20260321_001", // string, required
  "instance_id": "inst_heilbronn_dev", // string, required
  "title": "Create observer crate", // string, required — used to match template
  "description": "Add fire-and-forget emitter", // string | null
  "type": "code", // "code"|"research"|"file_ops"|"shell"|"browser"|"data"
  "technologies": ["rust", "tokio"], // string[]
  "status": "in_progress", // "in_progress" | "completed" | "failed"
  "priority": "high", // "low" | "medium" | "high"
  "started_at": "2026-03-21T13:00:00Z", // datetime | null
  "completed_at": null, // datetime | null
  "duration_ms": null, // int | null
  "total_tokens": 0, // int
  "thinking_tokens": 0, // int
  "output_tokens": 0, // int
  "total_cost_usd": 0.0, // float
  "action_count": 0, // int
  "tags": ["observer"], // string[]
  "error": null // string | null
}
```

**Response `201`**

```json
{
  "task_id": "task_obs_001",
  "template_id": "create-observer-crate", // slugified title — use this for DAG queries
  "status": "recorded"
}
```

---

### `PATCH /tasks/{task_id}`

Update a task — mark completion, add bookmark or rating.

**Request body** (all fields optional)

```json
{
  "status": "completed",
  "completed_at": "2026-03-21T13:28:10Z",
  "duration_ms": 1690000,
  "total_tokens": 7840,
  "thinking_tokens": 1420,
  "output_tokens": 6420,
  "total_cost_usd": 0.1643,
  "action_count": 18,
  "is_bookmarked": true,
  "rating": 5, // 1–5, set by user post-run
  "error": null
}
```

**Response `200`**

```json
{ "task_id": "task_obs_001", "template_id": "create-observer-crate", "status": "recorded" }
```

---

### `GET /tasks/{task_id}`

Get a task by ID.

**Response `200`** — full `TaskOut` object (same fields as request + `is_bookmarked`, `rating`)

---

### `GET /tasks/{task_id}/actions`

Get all actions for a task, ordered by execution sequence.

**Response `200`** — array of `ActionOut` (see §5)

---

## 5. Actions

Actions are the atomic steps an agent takes. Each action is linked to a task and automatically contributes to the DAG.

### `POST /actions`

Record a single agent action.

**Side effects (server-side, automatic):**

- Risk score computed and auto-flagged if `>= 0.7`
- `NEXT` edge created from previous action (same task, sequence - 1)
- `StepNode` upserted in the DAG
- `STEP_SEQUENCE` edge upserted between previous and current step
- Action linked to its `StepNode` via `INSTANCE_OF`

**Request body**

```json
{
  "action_id": "act_001", // string, required — must be globally unique
  "task_id": "task_obs_001", // string, required
  "instance_id": "inst_heilbronn_dev", // string, required
  "type": "file_read", // "file_read"|"file_write"|"shell"|"llm_call"|"http"|"tool_use"
  "tool_name": "read_file", // string, required
  "command": null, // string | null — for shell actions
  "file_path": "/project/Cargo.toml", // string | null — for file actions
  "file_size_bytes": 4821, // int | null
  "stdout": "...", // string | null — truncate large outputs client-side
  "stderr": null, // string | null
  "exit_code": 0, // int | null
  "permission_level": "read", // "read" | "write" | "admin" | "dangerous"
  "status": "success", // "success" | "failed" | "skipped"
  "started_at": "2026-03-21T13:00:05Z",
  "ended_at": "2026-03-21T13:00:05Z",
  "duration_ms": 12,
  // --- PERFORMED edge fields (execution context) ---
  "sequence": 1, // int, required — step order within task (1-based)
  "step_name": "read project manifest", // string, required — human-readable step label
  "reasoning": "Need to understand crate structure", // string | null — AI's reasoning
  "thinking_tokens": 0, // int
  "output_tokens": 225, // int
  "total_tokens": 225, // int
  "model_used": "claude-3-7-sonnet", // string | null
  "latency_ms": 12, // int | null
  "cost_usd": 0.0047, // float
  "retry_count": 0, // int
  "is_recovery": false // bool — was this a recovery/retry step?
}
```

**Response `201`**

```json
{
  "action_id": "act_001",
  "risk_score": 0.05, // 0.0–1.0, server-computed
  "risk_flagged": false // true when risk_score >= 0.7
}
```

**Risk score logic (server-side):**
| Condition | Score added |
|------------------------------------|-------------|
| `permission_level == "dangerous"` | +0.7 |
| `permission_level == "admin"` | +0.4 |
| `permission_level == "write"` | +0.2 |
| `tool_name` in `{rm,sudo,dd,mkfs}` | +0.2 |
| `exit_code != 0` | +0.1 |
| _(capped at 1.0)_ | |

---

### `PATCH /actions/{action_id}/mark`

Manually flag or unflag an action for review.

**Request body**

```json
{
  "is_flagged": true,
  "reason": "Unexpected write to system config" // string | null
}
```

**Response `200`**

```json
{
  "action_id": "act_001",
  "is_flagged": true,
  "flagged_at": "2026-03-21T14:00:00Z"
}
```

---

### `ActionOut` shape (returned by `GET /tasks/{id}/actions`)

```json
{
  "action_id": "act_001",
  "task_id": "task_obs_001",
  "instance_id": "inst_heilbronn_dev",
  "type": "file_read",
  "tool_name": "read_file",
  "command": null,
  "file_path": "/project/Cargo.toml",
  "file_size_bytes": 4821,
  "stdout": "...",
  "stderr": null,
  "exit_code": 0,
  "permission_level": "read",
  "risk_score": 0.05,
  "is_flagged": false,
  "flag_reason": null,
  "status": "success",
  "started_at": "2026-03-21T13:00:05Z",
  "ended_at": "2026-03-21T13:00:05Z",
  "duration_ms": 12,
  // From PERFORMED edge:
  "sequence": 1,
  "step_name": "read project manifest",
  "reasoning": "Need to understand crate structure",
  "thinking_tokens": 0,
  "output_tokens": 225,
  "total_tokens": 225,
  "model_used": "claude-3-7-sonnet",
  "cost_usd": 0.0047,
  "retry_count": 0,
  "is_recovery": false
}
```

---

## 6. Templates & DAG

TaskTemplates are auto-created when tasks are first recorded. They aggregate all runs of the same task into a DAG.

### `GET /templates`

List all task templates ordered by run count (most repeated first).

**Response `200`** — array of `TaskTemplateOut`

```json
[
  {
    "template_id": "create-observer-crate",
    "title": "Create observer crate in zeroclaw",
    "fingerprint": "create-observer-crate",
    "type": "code",
    "technologies": ["rust", "tokio"],
    "created_at": "2026-03-21T13:00:00Z",
    "run_count": 4,
    "success_rate": 0.75,
    "avg_tokens": 7420.0,
    "avg_duration_ms": 1690000.0,
    "best_run_id": null,
    "tags": ["observer"]
  }
]
```

---

### `GET /templates/{template_id}`

Get a single template.

**Response `200`** — `TaskTemplateOut` (same shape as list item above)
**Response `404`** — template not found

---

### `GET /templates/{template_id}/dag`

Get the full merged DAG for a template. Use this to render the Cytoscape.js visualization.

**Response `200`**

```json
{
  "template": {
    /* TaskTemplateOut */
  },
  "nodes": [
    {
      "step_id": "create-observer-crate:read-file:read-project-manifest",
      "fingerprint": "read-file:read-project-manifest",
      "tool_name": "read_file",
      "step_name": "read project manifest",
      "type": "file_read",
      "run_count": 4,
      "success_rate": 1.0,
      "avg_tokens": 225.0,
      "avg_latency_ms": 12.0,
      "avg_cost_usd": 0.0047,
      "is_entry": true,
      "is_exit": false
    }
  ],
  "edges": [
    {
      "from_step_id": "create-observer-crate:read-file:read-project-manifest",
      "to_step_id": "create-observer-crate:bash:compile",
      "run_count": 4,
      "avg_tokens": 225.0,
      "avg_latency_ms": 12.0,
      "success_rate": 1.0,
      "run_ids": ["task_obs_001", "task_obs_002"]
    }
  ]
}
```

**Visualization hints:**

- Node size → `avg_tokens` (larger = more expensive)
- Node color → `success_rate` (green = 1.0, red = 0.0)
- Edge thickness → `run_count` (thicker = more common path)
- Entry nodes → `is_entry: true` (no incoming edges)
- Exit nodes → `is_exit: true` (no outgoing edges)

---

## 7. Analytics

### `GET /analytics/costs?days=7`

Cost breakdown across all instances for the last N days.

**Query params**
| Param | Type | Default | Range | Description |
|-------|------|---------|-------|-----------------------|
| days | int | 7 | 1–90 | Look-back window |

**Response `200`**

```json
{
  "period_days": 7,
  "total_cost_usd": 25.84,
  "total_tokens": 1234567,
  "total_tasks": 156,
  "by_instance": [
    {
      "instance_id": "inst_heilbronn_dev",
      "instance_name": "heilbronn-dev",
      "cost_usd": 18.42,
      "percentage": 71.3
    }
  ],
  "by_task_type": [
    { "type": "code", "cost_usd": 14.3, "percentage": 55.3 },
    { "type": "shell", "cost_usd": 8.2, "percentage": 31.7 },
    { "type": "research", "cost_usd": 2.84, "percentage": 11.0 }
  ],
  "by_tool": [
    { "tool_name": "bash", "action_count": 821, "cost_usd": 19.42, "percentage": 75.1 },
    { "tool_name": "read_file", "action_count": 413, "cost_usd": 4.12, "percentage": 15.9 }
  ],
  "hourly_trend": [{ "hour": "2026-03-21T14:00:00", "cost_usd": 3.2, "action_count": 124 }]
}
```

---

## 8. Shared Types

### Enums

```
InstanceStatus:    "online" | "offline" | "idle"
Environment:       "development" | "production" | "staging"
SessionStatus:     "running" | "completed" | "failed" | "killed"
SessionTrigger:    "cli" | "api" | "scheduled" | "webhook"
TaskStatus:        "in_progress" | "completed" | "failed"
TaskType:          "code" | "research" | "file_ops" | "shell" | "browser" | "data"
TaskPriority:      "low" | "medium" | "high"
ActionType:        "file_read" | "file_write" | "shell" | "llm_call" | "http" | "tool_use"
PermissionLevel:   "read" | "write" | "admin" | "dangerous"
ActionStatus:      "success" | "failed" | "skipped"
```

### Datetime format

All datetimes are ISO 8601 UTC strings: `"2026-03-21T13:00:00Z"`

---

## 9. Error Format

All errors follow FastAPI's standard format:

```json
{
  "detail": "Instance not found"
}
```

| Status | Meaning                                        |
| ------ | ---------------------------------------------- |
| 400    | Bad request / validation error                 |
| 404    | Resource not found                             |
| 422    | Unprocessable entity (missing required fields) |
| 500    | Internal server error                          |

---

## 10. Data Flow Overview

```
1. Agent boots
   POST /instances  →  register instance, get instance_id back

2. Agent starts a new run
   POST /sessions   →  create session linked to instance

3. Agent begins a task
   POST /tasks      →  create task linked to session
                       returns template_id (use for DAG later)

4. Agent takes each step  (repeat for every action)
   POST /actions    →  record action, returns risk_score + auto-flag

5. Agent finishes task
   PATCH /tasks/{id}  →  update status, tokens, cost, duration

6. Agent session ends
   PATCH /sessions/{id}  →  update status, totals, exit_code

7. Dashboard queries (frontend reads)
   GET /instances                          →  status board
   GET /instances/{id}/usage/weekly        →  per-instance metrics
   GET /tasks/{id}/actions                 →  audit trail
   GET /templates/{id}/dag                 →  DAG visualization
   GET /sessions/{id}/cost-breakdown       →  session cost drill-down
   GET /analytics/costs?days=7             →  global cost analytics

8. User reviews flagged actions
   PATCH /actions/{id}/mark               →  flag / unflag
   PATCH /tasks/{id}  { rating, is_bookmarked }  →  annotate task
```
