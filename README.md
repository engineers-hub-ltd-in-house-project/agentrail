# agentrail

AI Agent Observability & Guardrail System -- AI coding agent actions are traced, dangerous operations are blocked, and code quality is visualized on a dashboard.

Collects lifecycle events from Claude Code Hooks (and other agents), evaluates guardrail rules locally in <10ms, and records everything to Cloudflare D1 for real-time visualization.

## Architecture

```mermaid
graph LR
  subgraph Developer["Developer Machine"]
    Agent["AI Agent\n(Claude Code, etc.)"]
    CLI["agentrail CLI\n- Agent Adapter\n- Local Rule Engine\n- API Client"]
    Agent -->|"Hook Event\n(stdin JSON)"| CLI
  end

  subgraph CF["Cloudflare"]
    Workers["Workers API\n(Hono)"]
    D1[("D1\n(SQLite)")]
    Pages["Pages\n(Svelte 5 SPA)"]
    Workers --> D1
    Pages -->|"API calls"| Workers
  end

  CLI -->|"HTTPS POST"| Workers
  Browser["Browser"] --> Pages
```

### Event Flow

```mermaid
sequenceDiagram
  participant Agent as AI Agent
  participant CLI as agentrail CLI
  participant Rules as Local Rules
  participant API as Workers API
  participant DB as D1

  Agent->>CLI: stdin JSON (hook event)
  CLI->>Rules: Evaluate guardrails (<10ms)

  alt Rule matched
    Rules-->>CLI: Block
    CLI-->>Agent: JSON block response (exit 0)
  else No match
    Rules-->>CLI: Allow
  end

  CLI->>API: POST /api/events
  API->>DB: INSERT event
  Note over API,DB: Dashboard reads from D1
```

## Features

- **3-Layer Guardrail Defense** -- Quick Reject (<10us), Regex Engine (<1ms), Context Analysis (<5ms). All evaluated locally, zero network latency.
- **Code Quality Scoring** -- Security (40%), Complexity (30%), Type Safety (30%). Auto-injects improvement instructions to agents on low grades.
- **Agent-Agnostic Adapter** -- Pluggable adapter pattern supports Claude Code out of the box, extensible to other agents.
- **Cloudflare-Native** -- Workers + D1 + Pages. No Docker, no self-hosted infrastructure.
- **Session Timeline** -- Every tool call, block decision, and quality score visualized in chronological order.

## Quick Start

### Prerequisites

- [Bun](https://bun.sh/) v1.1+
- [Google Cloud Console](https://console.cloud.google.com/) project with OAuth 2.0 credentials
- [Cloudflare](https://dash.cloudflare.com/) account (for deployment)

### Setup

```bash
git clone https://github.com/engineers-hub-ltd-in-house-project/agentrail.git
cd agentrail

# Install dependencies (3 packages)
bun install
cd workers && bun install && cd ..
cd cli && bun install && cd ..

# Configure Google OAuth
cd workers && cp .dev.vars.example .dev.vars
# Edit .dev.vars with your Google OAuth credentials

# Initialize local D1 database
cd workers && bun run db:init && cd ..

# Start development servers
bun run dev          # Frontend on http://localhost:5173
bun run dev:api      # Workers API on http://localhost:8787
```

## Claude Code Hooks Integration

Add to `~/.claude/settings.json` or `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "npx agentrail hook --event pre-tool-use --agent claude-code",
            "timeout": 10
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "npx agentrail hook --event post-tool-use --agent claude-code",
            "timeout": 15
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "npx agentrail hook --event stop --agent claude-code",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

Set environment variables:

```bash
export AGENTRAIL_API_URL=https://your-agentrail-api.workers.dev
export AGENTRAIL_SESSION_ID=your-session-id  # From dashboard after login
```

## Directory Structure

```
agentrail/
├── src/                          # Frontend (Svelte 5 SPA)
│   ├── pages/                    # Login, Callback, Dashboard
│   └── lib/                      # API client, auth store, types
├── workers/                      # Backend (Hono on Cloudflare Workers)
│   ├── src/
│   │   ├── index.ts              # API endpoints
│   │   ├── auth.ts               # Lucia + Google OAuth
│   │   └── middleware.ts         # Auth middleware
│   └── wrangler.toml             # Cloudflare config
├── cli/                          # CLI (npm package)
│   └── src/
│       ├── index.ts              # Entry point
│       ├── hooks/adapters/       # Agent adapters (Claude Code, etc.)
│       └── client/               # Workers API HTTP client
├── db/
│   ├── schema.sql                # D1 schema
│   └── migrations/               # D1 migrations
└── docs/
    └── architecture.md           # Full architecture specification
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Svelte 5, svelte-spa-router, Tailwind CSS, Vite 7 |
| Backend | Hono 4.x, Cloudflare Workers, D1 (SQLite) |
| Auth | Lucia v3 + Arctic (Google OAuth) |
| CLI | TypeScript, Bun |
| Validation | Zod v4 |
| Code Quality | ESLint (flat config), Prettier, Lefthook |

## Roadmap

| Phase | Goal | Status |
|-------|------|--------|
| Phase 1 | Hook events recorded in D1, viewable on dashboard | Done |
| Phase 2 | Guardrail rules + analytics visualization | Planned |
| Phase 3 | Quality scoring + self-healing agent feedback | Planned |

See [docs/architecture.md](docs/architecture.md) for the full specification.

## License

MIT
