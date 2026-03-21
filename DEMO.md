# Memoria Observer Demo

Run OpenClaw agents and trace every tool call — sessions, tasks, and actions are recorded in real time to a Neo4j graph via the Memoria backend.

## Prerequisites

- Node 22+
- An Anthropic API key
- [Memoria backend](https://github.com/openclaw/memoria) running locally (FastAPI + Neo4j)

## 1. Set up the Memoria backend

Follow the Memoria repo's setup to get Neo4j and the FastAPI API running on `http://localhost:8000`.

Then create your User node in Neo4j Browser (`http://localhost:7474`):

```cypher
MERGE (u:User {user_id: "your-id"})
ON CREATE SET u.name = "Your Name", u.created_at = datetime()
RETURN u
```

## 2. Configure OpenClaw

In your `.env` (at the root of this repo), add:

```env
OBSERVE_GRAPH_URL=http://localhost:8000
OBSERVE_INSTANCE_ID=inst_your_name
ANTHROPIC_API_KEY=sk-ant-...
```

> No trailing whitespace after values — it will silently break the connection.

## 3. Run a task

```bash
pnpm openclaw agent --local \
  --message "find out what node version is running and how much free disk space there is" \
  --agent main
```

## 4. Run it 3 times to build a DAG

```bash
for i in 1 2 3; do
  pnpm openclaw agent --local \
    --message "find out what node version is running and how much free disk space there is" \
    --agent main
done
```

Each run is grouped under the same `TaskTemplate` (matched by a slug of the prompt). After 3 runs you can inspect which tool steps the agent consistently takes and in what order.

## 5. Check what was recorded

```bash
# List templates (one per unique prompt)
curl http://localhost:8000/templates

# DAG for a template — nodes are tool steps, edges are sequences
curl http://localhost:8000/templates/<template-id>/dag | python3 -m json.tool

# All instances (one per machine)
curl http://localhost:8000/instances
```

Or query Neo4j directly:

```cypher
// All tasks and their actions
MATCH (t:Task)-[r:PERFORMED]->(a:Action)
RETURN t.title, r.sequence, a.tool_name, r.step_name
ORDER BY t.started_at DESC, r.sequence

// Step sequences in the DAG
MATCH (s1:StepNode)-[:NEXT]->(s2:StepNode)
RETURN s1.name, s2.name
```

## How it works

| What fires        | What gets recorded                                              |
| ----------------- | --------------------------------------------------------------- |
| Agent starts      | `POST /instances` — registers this machine                      |
| First tool call   | `POST /sessions` + `POST /tasks`                                |
| Every tool call   | `POST /actions`                                                 |
| Same prompt again | Run is linked to the existing `TaskTemplate` and DAG is updated |
