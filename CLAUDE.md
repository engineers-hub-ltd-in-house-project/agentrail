# agentrail

AI Agent Observability & Guardrail System. Claude Code Hooks 等のエージェントフックイベントを収集し、危険操作のブロック、セッション単位の操作履歴をダッシュボードで可視化する。

## Architecture

3パッケージ構成:

- `src/` -- Frontend (Svelte 5 SPA, svelte-spa-router, Tailwind CSS)
- `workers/` -- Backend API (Hono on Cloudflare Workers, D1 SQLite, Lucia Auth)
- `cli/` -- CLI npm package (Claude Code adapter, API client)

## Development

```bash
# Setup
bun install
cd workers && bun install && cp .dev.vars.example .dev.vars  # Edit with OAuth credentials
cd ../cli && bun install

# D1 local database
cd workers && bun run db:init

# Development servers
bun run dev          # Frontend (port 5173)
bun run dev:api      # Workers API (port 8787)

# CLI build
cd cli && bun run build

# Quality checks
bun run check        # Svelte + TypeScript type check
bun run lint         # ESLint
bun run format       # Prettier
cd workers && bunx tsc --noEmit  # Workers type check
```

## Code Style

- engram project patterns に準拠
- Semi: false, SingleQuote: true, PrintWidth: 100
- Conventional Commits: `type(scope): subject`
- Zod v4 の `z.record` は2引数必要: `z.record(z.string(), z.unknown())`
- Frontend auth store は Svelte store (writable) を使用
- Workers auth は Lucia v3 + Arctic (Google OAuth)
- CLI はエラー時も exit 0 (エージェントの動作を阻害しない)

## Key Files

- `docs/architecture.md` -- 全体設計仕様
- `db/schema.sql` -- D1 スキーマ定義
- `workers/src/index.ts` -- API エンドポイント全体
- `workers/src/auth.ts` -- Lucia Auth 初期化
- `cli/src/hooks/adapters/claude-code.ts` -- Claude Code stdin パーサー
- `src/App.svelte` -- SPA ルーティング
