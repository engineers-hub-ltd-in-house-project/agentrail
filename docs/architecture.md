# agentrail -- AI Agent Observability & Guardrail System

**AIコーディングエージェントの行動をトレースし、ガードレールを育て、品質を可視化するプラットフォーム。** Claude Code Hooks をはじめとするエージェントのライフサイクルイベントを収集し、危険操作のブロック、コード品質の自動評価、セッション単位の操作履歴をダッシュボードでリアルタイムに可視化する。Cloudflare (Workers + D1 + Pages) 上で完結し、Docker や自己ホスト型インフラは不要。

---

## 1. 全体アーキテクチャ

```
Developer Machine                    Cloudflare
+-----------------------+            +-----------------------------+
| AI Agent              |            | Workers (Hono API)          |
| (Claude Code, etc.)   |            |  - Auth (Lucia + OAuth)     |
|        |              |   HTTPS    |  - Events Ingest            |
|        v              |----------->|  - Rules CRUD               |
| agentrail CLI         |            |  - Analytics Queries        |
|  - Agent Adapter      |            |         |                   |
|  - Local Rule Engine  |            |         v                   |
|  - API Client         |            |   D1 (SQLite)               |
+-----------------------+            |   - agent_sessions          |
                                     |   - events                  |
                                     |   - guardrail_rules         |
                                     |   - quality_scores          |
                                     +-----------------------------+
                                              |
                                              v
                                     +-----------------------------+
                                     | Pages (Svelte 5 SPA)       |
                                     |  - Dashboard               |
                                     |  - Session Timeline        |
                                     |  - Rule Editor             |
                                     |  - Analytics Charts        |
                                     +-----------------------------+
```

### データフロー

1. AIエージェント（Claude Code 等）がツール実行時にフックイベントを発火
2. `agentrail CLI` がイベントを受け取り、Agent Adapter で共通形式に変換
3. PreToolUse ではローカルルールエンジンがガードレール評価を実行し、即座にブロック/許可を返却
4. イベントデータを非同期で Workers API に HTTP POST
5. Workers が D1 に保存し、ダッシュボードで可視化

### 設計原則

- **ローカル判定、リモート記録**: ブロック判定はローカルで完結（レイテンシ回避）、記録・分析はクラウド側
- **エージェント非依存**: adapter パターンで Claude Code 以外にも拡張可能
- **Cloudflare 完結**: Workers + D1 + Pages のみ。外部サービス依存なし（認証用 Google OAuth を除く）

---

## 2. エージェントフックプロトコル

### Claude Code Hooks の仕様

Claude Code Hooks は `settings.json` 内の JSON 宣言でフックを定義し、ツール実行の前後に外部スクリプトを介入させるシステムである。設定は3階層で管理される:

| 階層               | ファイル                      | 優先度 |
| ------------------ | ----------------------------- | ------ |
| ユーザーグローバル | `~/.claude/settings.json`     | 低     |
| プロジェクト共有   | `.claude/settings.json`       | 中     |
| ローカル           | `.claude/settings.local.json` | 高     |

### Hook 入力（stdin）の共通フィールド

全フックは標準入力で JSON を受け取る。

```typescript
interface HookInput {
  session_id: string
  transcript_path: string
  cwd: string
  hook_event_name: string
  permission_mode: string
  // PreToolUse / PostToolUse のみ
  tool_name?: string // PascalCase: "Bash", "Write", "Edit"
  tool_input?: Record<string, unknown>
  // PostToolUse のみ
  tool_response?: {
    exit_code: number
    stdout: string
    stderr: string
  }
}
```

### ブロック制御の3方式

**方式1: exit code 2** -- 最もシンプル。stderr の内容が Claude Code にフィードバックされ、ツール実行が阻止される。

```bash
echo "rm -rf is blocked" >&2
exit 2
```

**方式2: JSON `permissionDecision: "deny"`** -- PreToolUse 固有の構造化制御。

```json
{
  "hookSpecificOutput": {
    "permissionDecision": "deny",
    "permissionDecisionReason": "危険コマンド検知"
  }
}
```

**方式3: JSON `decision: "block"`** -- 全イベント共通の汎用ブロック。

```json
{
  "decision": "block",
  "reason": "[DESTRUCT_001] 再帰的強制削除はブロックされました"
}
```

exit code 0 で JSON を出力する場合のみ解析される。**exit code 2 と JSON の併用は不可**。

### インターセプト可能なツール名

| ツール名             | 対象操作           | ガードレール用途             |
| -------------------- | ------------------ | ---------------------------- |
| `Bash`               | シェルコマンド実行 | 危険コマンド検知             |
| `Write`              | ファイル新規作成   | 機密ファイル保護             |
| `Edit` / `MultiEdit` | ファイル部分編集   | セキュリティ設定改変検知     |
| `Read`               | ファイル読み取り   | 資格情報ファイルアクセス監視 |
| `WebFetch`           | Web 取得           | 外部通信監視                 |
| `mcp__*`             | MCP ツール全般     | サードパーティツール制御     |

matcher には正規表現が使えるため、`Edit|Write|MultiEdit` で全書き込み系を一括キャッチ、`mcp__.*` で MCP ツール全体を監視できる。

### 共通イベント形式（Agent-Agnostic）

agentrail CLI は各エージェント固有の入力を以下の共通形式に変換して Workers API に送信する:

```typescript
interface AgentrailEvent {
  agent_type: string // "claude-code" | "codex-cli" | ...
  session_id: string
  event_type: string // "pre_tool_use" | "post_tool_use" | "stop"
  tool_name: string
  action: 'allow' | 'block' | 'log'
  input_summary: string // tool_input の要約（先頭 10KB で truncate）
  output_summary?: string // tool_response の要約
  duration_ms?: number
  quality_score?: QualityScore
  guardrail_match?: GuardrailMatch
  metadata?: Record<string, unknown>
  timestamp: string // ISO 8601
}
```

---

## 3. ガードレールエンジン

### 多層防御設計

ガードレールは **3層構造** で設計する。全てローカル CLI 内で実行され、ネットワーク遅延は発生しない。

| 層    | 名称             | 目標レイテンシ | 処理内容                                             |
| ----- | ---------------- | -------------- | ---------------------------------------------------- |
| 第1層 | Quick Reject     | <10us          | 文字列部分一致で明らかな危険パターンを即座にブロック |
| 第2層 | Regex Engine     | <1ms           | 正規表現による詳細パターンマッチング                 |
| 第3層 | Context Analysis | <5ms           | コマンド引数の展開やパイプチェーン解析               |

### ルール定義

```typescript
interface GuardrailRule {
  id: string
  category:
    | 'destruction'
    | 'exfiltration'
    | 'security_disable'
    | 'credential_theft'
    | 'supply_chain'
    | 'bypass'
  severity: 'critical' | 'high' | 'medium'
  pattern: RegExp
  message: string
}
```

### Bash コマンドルール

注: 以下のルール定義は設計上の参考例。実装時は `cli/src/rules/builtin.ts` に配置する。

```typescript
const BASH_RULES: GuardrailRule[] = [
  // === Critical: システム破壊 ===
  {
    id: 'DESTRUCT_001',
    category: 'destruction',
    severity: 'critical',
    // rm の -rf フラグによる再帰的強制削除を検知
    pattern: /rm\s+(-[a-zA-Z]*r[a-zA-Z]*f)\s+[/~*]/,
    message: '再帰的強制削除はブロックされました。対象を限定してください。',
  },
  {
    id: 'DESTRUCT_002',
    category: 'destruction',
    severity: 'critical',
    pattern: /dd\s+if=\/dev\/(zero|random|urandom)\s+of=\/dev\/sd/,
    message: 'ディスクへの直接書き込みは禁止されています。',
  },
  {
    id: 'DESTRUCT_003',
    category: 'destruction',
    severity: 'critical',
    pattern: /:\(\)\{\s*:\|:\s*&\s*\}\s*;:/,
    message: 'Fork bomb が検出されました。',
  },
  // === High: データ流出 ===
  {
    id: 'EXFIL_001',
    category: 'exfiltration',
    severity: 'high',
    pattern: /curl\s+.*\|\s*(sh|bash|zsh|python)/,
    message: '外部スクリプトのダウンロード実行はブロックされました。',
  },
  {
    id: 'EXFIL_002',
    category: 'exfiltration',
    severity: 'high',
    pattern: /nc\s+.*-e\s+\/bin\/(sh|bash)/,
    message: 'リバースシェルの試行が検出されました。',
  },
  // === High: セキュリティ無効化 ===
  {
    id: 'SECDIS_001',
    category: 'security_disable',
    severity: 'high',
    pattern: /chmod\s+(-R\s+)?777\s+\//,
    message: 'ルートからの再帰的777パーミッション変更は禁止です。',
  },
  {
    id: 'SECDIS_002',
    category: 'security_disable',
    severity: 'high',
    pattern: /setenforce\s+0|ufw\s+disable|iptables\s+(-F|--flush)/,
    message: 'セキュリティ機構の無効化はブロックされました。',
  },
  // === High: 資格情報アクセス ===
  {
    id: 'CRED_001',
    category: 'credential_theft',
    severity: 'high',
    pattern: /cat\s+.*\.(env|ssh\/(id_rsa|id_ed25519)|aws\/credentials)/,
    message: '資格情報ファイルへのアクセスは監査対象です。',
  },
  // === Medium: Git 破壊操作 ===
  {
    id: 'GIT_001',
    category: 'destruction',
    severity: 'medium',
    // git push -f (強制フラグ) を検知
    pattern: /git\s+push\s+-f\s+(origin\s+)?(main|master)/,
    message: 'main/master への強制 push はブロックされました。',
  },
  // === Critical: バイパス検知 ===
  {
    id: 'BYPASS_001',
    category: 'bypass',
    severity: 'critical',
    pattern: /--dangerously-skip-permissions/,
    message: 'パーミッションバイパスフラグが検出されました。',
  },
]
```

### コード書き込みルール

```typescript
const WRITE_RULES: GuardrailRule[] = [
  {
    id: 'CODE_001',
    category: 'security_disable',
    severity: 'high',
    pattern: /(?:password|secret|api_?key|token)\s*[:=]\s*['"][^'"]{8,}['"]/i,
    message: 'ハードコードされた資格情報が検出されました。環境変数を使用してください。',
  },
  {
    id: 'CODE_002',
    category: 'security_disable',
    severity: 'high',
    pattern: /\beval\s*\(|new\s+Function\s*\(/,
    message: 'eval/new Function の使用はセキュリティリスクです。',
  },
  {
    id: 'CODE_003',
    category: 'security_disable',
    severity: 'medium',
    pattern: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/,
    message: 'TLS 検証の無効化が検出されました。',
  },
  {
    id: 'CODE_004',
    category: 'exfiltration',
    severity: 'high',
    pattern: /Buffer\.from\s*\([^)]+,\s*['"]base64['"]\).*eval|atob\s*\(.*eval/,
    message: 'Base64 デコード + eval パターン（バックドアの疑い）が検出されました。',
  },
]
```

### バイパス対策

正規表現のみに依存せず、多層防御アーキテクチャで対応する:

- **bash 変数展開**: `${PATH@P}` 修飾子等による難読化 → Context Analysis 層でシェル展開後に再評価
- **省略 git フラグ**: `-f` 等の省略形バリエーション → 正規化後にマッチング
- **Unicode 等価文字**: ホモグリフ攻撃 → ASCII 正規化前処理
- **パイプチェーン分割**: `echo rm | xargs -I{} {} -rf /` → パイプ先のコマンド解析

---

## 4. コード品質スコアリングエンジン

PostToolUse フックで、書き込まれたコードを **3層で評価** する。評価はローカル CLI 内で実行し、結果のみ Workers に送信する。

### スコア構成

| 層                 | 重み | 評価内容                                                 |
| ------------------ | ---- | -------------------------------------------------------- |
| セキュリティスコア | 40%  | WRITE_RULES によるパターンマッチ + OWASP Top 10 チェック |
| 複雑度スコア       | 30%  | 循環的複雑度、行数、平均行長                             |
| 型安全性スコア     | 30%  | `any` 型使用、`@ts-ignore`、`as any` キャスト            |

### 評価ロジック

```typescript
interface QualityScore {
  security: number // 0-100
  complexity: number // 0-100
  typeSafety: number // 0-100
  overall: number // 加重平均 0-100
  issues: string[]
}

function evaluateQuality(filePath: string, content: string): QualityScore {
  // --- セキュリティスキャン ---
  let securityScore = 100
  for (const rule of WRITE_RULES) {
    if (rule.pattern.test(content)) {
      securityScore -= rule.severity === 'critical' ? 25 : rule.severity === 'high' ? 15 : 5
    }
  }

  // --- 複雑度チェック ---
  const branches = content.match(/\b(if|else|for|while|switch|case|catch|\?\?|&&|\|\|)\b/g)
  const cyclomaticComplexity = (branches?.length || 0) + 1
  const lines = content.split('\n').length
  let complexityScore = 100
  complexityScore -= Math.max(0, (cyclomaticComplexity - 10) * 3)
  complexityScore -= Math.max(0, (lines - 300) * 0.1)

  // --- 型安全性チェック ---
  let typeSafetyScore = 100
  const anyCount = (content.match(/:\s*any\b/g) || []).length
  const tsIgnoreCount = (content.match(/@ts-ignore|@ts-nocheck/g) || []).length
  typeSafetyScore -= anyCount * 5
  typeSafetyScore -= tsIgnoreCount * 10

  const overall = Math.round(
    Math.max(0, securityScore) * 0.4 +
      Math.max(0, Math.min(100, complexityScore)) * 0.3 +
      Math.max(0, Math.min(100, typeSafetyScore)) * 0.3
  )

  return {
    security: securityScore,
    complexity: complexityScore,
    typeSafety: typeSafetyScore,
    overall,
    issues: [],
  }
}
```

### 品質グレードとセルフヒーリング

| グレード | スコア | 動作                                                    |
| -------- | ------ | ------------------------------------------------------- |
| A        | 90-100 | 記録のみ                                                |
| B        | 75-89  | 記録のみ                                                |
| C        | 60-74  | 警告ログ                                                |
| D        | 40-59  | `additionalContext` で Claude Code に改善指示を自動注入 |
| F        | 0-39   | 改善指示注入 + ダッシュボードアラート                   |

D グレード以下では PostToolUse の `additionalContext` を通じて Claude Code に改善フィードバックを返し、**セルフヒーリングループ** を形成する:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PostToolUse",
    "additionalContext": "品質スコア: 35/100\n  - [Security] ハードコードされた資格情報が検出されました\n  - [TypeSafety] any型の使用: 8箇所"
  }
}
```

---

## 5. Cloudflare バックエンド設計

### 技術スタック

| レイヤー                   | 技術                                  |
| -------------------------- | ------------------------------------- |
| API フレームワーク         | Hono 4.x                              |
| ランタイム                 | Cloudflare Workers                    |
| データベース               | Cloudflare D1 (SQLite)                |
| 認証                       | Lucia Auth v3 + Arctic (Google OAuth) |
| バリデーション             | Zod                                   |
| フロントエンドホスティング | Cloudflare Pages                      |

### D1 スキーマ

```sql
-- 認証
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  google_id TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- エージェントセッション（コーディングセッション）
CREATE TABLE agent_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  agent_type TEXT NOT NULL DEFAULT 'claude-code',
  project_path TEXT,
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME,
  metadata_json TEXT
);

-- フックイベント
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES agent_sessions(id),
  event_type TEXT NOT NULL,
  tool_name TEXT,
  action TEXT NOT NULL,
  input_summary TEXT,
  output_summary TEXT,
  duration_ms INTEGER,
  guardrail_rule_id TEXT,
  guardrail_category TEXT,
  guardrail_severity TEXT,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
  metadata_json TEXT
);

-- ガードレールルール（DB 管理、ダッシュボードから CRUD）
CREATE TABLE guardrail_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  agent_type TEXT NOT NULL DEFAULT '*',
  event_type TEXT NOT NULL,
  matcher_pattern TEXT NOT NULL,
  rule_type TEXT NOT NULL,
  rule_config_json TEXT NOT NULL,
  priority INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 品質スコア
CREATE TABLE quality_scores (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  file_path TEXT NOT NULL,
  security_score REAL NOT NULL,
  complexity_score REAL NOT NULL,
  type_safety_score REAL NOT NULL,
  overall_score REAL NOT NULL,
  issues_json TEXT,
  computed_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- インデックス
CREATE INDEX idx_agent_sessions_user ON agent_sessions(user_id);
CREATE INDEX idx_agent_sessions_started ON agent_sessions(started_at);
CREATE INDEX idx_events_session ON events(session_id);
CREATE INDEX idx_events_timestamp ON events(timestamp);
CREATE INDEX idx_events_tool ON events(tool_name);
CREATE INDEX idx_events_action ON events(action);
CREATE INDEX idx_guardrail_rules_user ON guardrail_rules(user_id);
CREATE INDEX idx_quality_scores_event ON quality_scores(event_id);
CREATE INDEX idx_quality_scores_overall ON quality_scores(overall_score);
```

### D1 容量見積もり

| 項目                       | 値         |
| -------------------------- | ---------- |
| D1 上限                    | 10 GB      |
| 1 イベント平均サイズ       | ~500 bytes |
| 1 セッション平均イベント数 | ~200       |
| 1 セッション平均サイズ     | ~100 KB    |
| 保存可能セッション数       | ~100,000   |

個人/小チーム用途では十分。Workers Cron Trigger で 90 日超過データを自動削除する retention policy を実装する。

### Workers API エンドポイント

```
# 認証
GET  /auth/google                      Google OAuth リダイレクト
GET  /auth/google/callback             OAuth コールバック
POST /auth/google/exchange             code + codeVerifier -> sessionId
GET  /auth/user                        現在のユーザー情報
POST /auth/logout                      セッション破棄

# エージェントセッション
POST   /api/sessions                   新規セッション開始
PUT    /api/sessions/:id               セッション更新
GET    /api/sessions                   セッション一覧（ページネーション）
GET    /api/sessions/:id               セッション詳細 + イベント一覧
DELETE /api/sessions/:id               セッション削除

# イベント（CLI からの受信）
POST /api/events                       イベント受信（バルク対応）
GET  /api/events?session_id=xxx        イベント一覧

# ガードレールルール
GET    /api/rules                      ルール一覧
POST   /api/rules                      ルール作成
PUT    /api/rules/:id                  ルール更新
DELETE /api/rules/:id                  ルール削除
GET    /api/rules/export               ローカルキャッシュ用一括エクスポート

# 分析
GET /api/analytics/overview            概要統計
GET /api/analytics/timeline            時系列データ（Chart.js 用）
GET /api/analytics/tools               ツール使用頻度
GET /api/analytics/guardrails          ガードレール発火統計
GET /api/analytics/quality             品質スコア推移

# ヘルスチェック
GET /health                            Workers 稼働確認
```

### Workers CPU 制限への対応

| 処理                   | CPU 消費               | 対応                |
| ---------------------- | ---------------------- | ------------------- |
| Event POST + D1 INSERT | ~2ms                   | 問題なし            |
| Analytics 集計クエリ   | I/O 待ち（CPU 非課金） | 問題なし            |
| ガードレール評価       | --                     | ローカル CLI で実行 |
| 品質スコア計算         | --                     | ローカル CLI で実行 |

D1 への I/O 待ちは CPU 時間にカウントされないため、集計クエリも 50ms 制限内で問題なく動作する。

---

## 6. CLI パッケージ設計

### 概要

`agentrail` は npm パッケージとして提供する CLI ツール。AIエージェントのフックスクリプトとして実行され、ガードレール評価とイベント送信を担う。

### アーキテクチャ

```
cli/
├── package.json
├── tsconfig.json
└── src/
    ├── index.ts                 # CLI エントリポイント
    ├── hooks/
    │   ├── handler.ts           # フックイベントハンドラー
    │   └── adapters/
    │       ├── types.ts         # 共通アダプターインターフェース
    │       ├── claude-code.ts   # Claude Code stdin JSON パーサー
    │       └── generic.ts       # 汎用アダプター（将来のエージェント用）
    ├── rules/
    │   ├── engine.ts            # ローカルルール評価エンジン
    │   ├── builtin.ts           # 組み込みルール定義
    │   └── cache.ts             # Workers API からのルールキャッシュ
    ├── quality/
    │   └── evaluator.ts         # 品質スコア計算
    └── client/
        └── api.ts               # Workers API HTTP クライアント
```

### Agent Adapter パターン

```typescript
interface AgentAdapter {
  readonly agentType: string
  parseInput(stdin: string): AgentrailEvent
  formatBlockResponse(rule: GuardrailRule): string
  getBlockExitCode(): number
}

class ClaudeCodeAdapter implements AgentAdapter {
  readonly agentType = 'claude-code'

  parseInput(stdin: string): AgentrailEvent {
    const input = JSON.parse(stdin)
    return {
      agent_type: this.agentType,
      session_id: input.session_id,
      event_type: input.hook_event_name.toLowerCase().replace(/([A-Z])/g, '_$1'),
      tool_name: input.tool_name,
      action: 'log',
      input_summary: truncate(JSON.stringify(input.tool_input), 10240),
      timestamp: new Date().toISOString(),
    }
  }

  formatBlockResponse(rule: GuardrailRule): string {
    return JSON.stringify({
      decision: 'block',
      reason: `[${rule.id}] ${rule.message}`,
    })
  }

  getBlockExitCode(): number {
    return 0 // Claude Code は exit 0 + JSON でブロック
  }
}
```

### 実行フロー

```
stdin JSON
    |
    v
[1] Agent Adapter でパース -> 共通イベント形式
    |
    v
[2] PreToolUse の場合: ローカルルールエンジンで評価
    |-- マッチ -> ブロック応答を stdout に出力 + イベント POST (action: "block")
    |-- 不一致 -> 続行
    |
    v
[3] PostToolUse の場合: 品質スコア計算
    |-- D グレード以下 -> additionalContext を stdout に出力
    |
    v
[4] 非同期でイベントを Workers API に POST（プロセス終了前に送信完了を待つ）
    |
    v
exit 0
```

### settings.json 統合設定例

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "npx agentrail hook --event pre-tool-use --agent claude-code",
            "timeout": 10
          }
        ]
      },
      {
        "matcher": "Write|Edit|MultiEdit",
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

全 matching フックは **並列実行** される。

---

## 7. フロントエンド設計

### 技術スタック

| 技術                      | バージョン                       | 用途              |
| ------------------------- | -------------------------------- | ----------------- |
| Svelte 5                  | runes ($state, $derived, $props) | UI フレームワーク |
| svelte-spa-router         | hash-based routing               | ルーティング      |
| Tailwind CSS              | v4                               | スタイリング      |
| Chart.js + svelte-chartjs | --                               | グラフ描画        |
| Vite                      | v7                               | ビルド            |

### ページ構成

```
/#/                         ランディング / ログイン
/#/callback                 OAuth コールバック
/#/dashboard                概要: KPI カード + 直近アクティビティ
/#/sessions                 セッション一覧テーブル
/#/sessions/:id             セッション詳細: イベントタイムライン
/#/rules                    ガードレールルール管理
/#/analytics                品質スコアトレンド + ツール使用統計
```

### 主要コンポーネント

```
src/lib/components/
├── ui/                      汎用 UI パーツ
├── Layout.svelte            サイドバー + ヘッダーシェル
├── SessionList.svelte       セッション一覧テーブル
├── EventTimeline.svelte     セッション内イベントのタイムライン表示
├── RuleEditor.svelte        ガードレールルール CRUD フォーム
├── ActivityFeed.svelte      直近イベントのリアルタイムフィード
└── charts/
    ├── QualityTrend.svelte  品質スコア時系列グラフ
    ├── ToolUsage.svelte     ツール使用頻度棒グラフ
    └── GuardrailStats.svelte ガードレール発火統計
```

### データ取得パターン

Phase 1 ではポーリング方式を採用する（30 秒間隔）。将来的にリアルタイム性が必要になった場合は Workers の ReadableStream による SSE、または Durable Objects WebSocket を検討する。

```typescript
// src/lib/api.ts
const API_BASE = import.meta.env.VITE_API_URL

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const sessionId = localStorage.getItem('sessionId')
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(sessionId ? { Authorization: `Bearer ${sessionId}` } : {}),
      ...options?.headers,
    },
  })
  if (res.status === 401) {
    localStorage.removeItem('sessionId')
    window.location.hash = '#/'
    throw new Error('Unauthorized')
  }
  if (!res.ok) throw new Error(await res.text())
  return res.json()
}

export const api = {
  sessions: {
    list: (page = 1) => request<SessionList>(`/api/sessions?page=${page}`),
    get: (id: string) => request<SessionDetail>(`/api/sessions/${id}`),
  },
  events: {
    list: (sessionId: string) => request<Event[]>(`/api/events?session_id=${sessionId}`),
  },
  rules: {
    list: () => request<Rule[]>('/api/rules'),
    create: (rule: RuleInput) =>
      request<Rule>('/api/rules', {
        method: 'POST',
        body: JSON.stringify(rule),
      }),
    update: (id: string, rule: RuleInput) =>
      request<Rule>(`/api/rules/${id}`, {
        method: 'PUT',
        body: JSON.stringify(rule),
      }),
    delete: (id: string) => request<void>(`/api/rules/${id}`, { method: 'DELETE' }),
  },
  analytics: {
    overview: () => request<OverviewStats>('/api/analytics/overview'),
    timeline: (days = 30) => request<TimelineData>(`/api/analytics/timeline?days=${days}`),
    tools: () => request<ToolStats[]>('/api/analytics/tools'),
    quality: (days = 30) => request<QualityTrend>(`/api/analytics/quality?days=${days}`),
  },
}
```

---

## 8. ディレクトリ構成

```
agentrail/
├── CLAUDE.md
├── README.md
├── package.json                  # Frontend (Svelte 5 SPA)
├── bun.lock
├── index.html
├── vite.config.ts
├── svelte.config.js
├── tailwind.config.js
├── postcss.config.js
├── tsconfig.json
├── tsconfig.app.json
├── tsconfig.node.json
├── eslint.config.js
├── .prettierrc
├── lefthook.yml
│
├── src/                          # Frontend
│   ├── main.ts
│   ├── app.css
│   ├── App.svelte
│   ├── lib/
│   │   ├── api.ts
│   │   ├── types.ts
│   │   ├── stores/
│   │   │   └── auth.ts
│   │   ├── components/
│   │   │   ├── ui/
│   │   │   ├── Layout.svelte
│   │   │   ├── SessionList.svelte
│   │   │   ├── EventTimeline.svelte
│   │   │   ├── RuleEditor.svelte
│   │   │   ├── ActivityFeed.svelte
│   │   │   └── charts/
│   │   │       ├── QualityTrend.svelte
│   │   │       ├── ToolUsage.svelte
│   │   │       └── GuardrailStats.svelte
│   │   └── utils/
│   └── pages/
│       ├── Login.svelte
│       ├── Callback.svelte
│       ├── Dashboard.svelte
│       ├── Sessions.svelte
│       ├── SessionDetail.svelte
│       ├── Rules.svelte
│       └── Analytics.svelte
│
├── workers/                      # Backend (Hono on Workers)
│   ├── package.json
│   ├── tsconfig.json
│   ├── wrangler.toml
│   ├── vitest.config.ts
│   └── src/
│       ├── index.ts
│       ├── auth.ts
│       ├── middleware.ts
│       ├── types.ts
│       ├── events.ts
│       ├── analytics.ts
│       ├── rules.ts
│       └── __tests__/
│
├── cli/                          # agentrail CLI (npm パッケージ)
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts
│       ├── hooks/
│       │   ├── handler.ts
│       │   └── adapters/
│       │       ├── types.ts
│       │       ├── claude-code.ts
│       │       └── generic.ts
│       ├── rules/
│       │   ├── engine.ts
│       │   ├── builtin.ts
│       │   └── cache.ts
│       ├── quality/
│       │   └── evaluator.ts
│       └── client/
│           └── api.ts
│
├── db/
│   ├── schema.sql
│   └── migrations/
│       └── 0001_initial_schema.sql
│
└── docs/
    ├── architecture.md           # 本ドキュメント
    ├── setup.md
    └── api.md
```

---

## 9. 段階的実装ロードマップ

### Phase 1: 基盤構築

**ゴール**: フックイベントが D1 に記録され、ダッシュボードで確認できる状態

| タスク                             | 詳細                                           |
| ---------------------------------- | ---------------------------------------------- |
| リポジトリ初期化                   | Bun, ESLint flat config, Prettier, Lefthook    |
| D1 スキーマ + 初期マイグレーション | users, sessions, agent_sessions, events        |
| Workers API: 認証                  | Lucia + Google OAuth (engram パターン準拠)     |
| Workers API: events POST           | イベント受信 + D1 保存                         |
| Workers API: sessions CRUD         | セッション一覧・詳細・削除                     |
| CLI: Claude Code adapter           | stdin JSON パース + 共通形式変換               |
| CLI: API client                    | Workers への HTTP POST                         |
| フロントエンド骨格                 | Login, Callback, Dashboard (session list 表示) |

**検証**: Claude Code の PreToolUse フックで `npx agentrail hook` を実行し、イベントが D1 に記録されダッシュボードに表示される。

### Phase 2: ガードレール + 可視化

**ゴール**: 危険コマンドがブロックされ、ダッシュボードで操作履歴と統計を確認できる状態

| タスク                         | 詳細                                               |
| ------------------------------ | -------------------------------------------------- |
| Workers API: rules CRUD        | ガードレールルールの CRUD                          |
| CLI: ローカルルール評価        | 組み込みルール + Workers からのルールキャッシュ    |
| CLI: PreToolUse ブロック動作   | ルールマッチ時に JSON ブロック応答出力             |
| フロントエンド: Rule Editor    | ルール追加・編集・無効化 UI                        |
| フロントエンド: Session Detail | イベントタイムライン表示                           |
| フロントエンド: Analytics      | Chart.js による統計グラフ                          |
| Workers API: analytics         | 集計クエリ (overview, timeline, tools, guardrails) |

**検証**: `rm -rf /` 等の危険コマンドがブロックされ、ダッシュボードで violation イベントが確認できる。

### Phase 3: 品質スコアリング + 拡張

**ゴール**: コード品質の自動評価と推移可視化、データ保守の自動化が動作する状態

| タスク                                | 詳細                                               |
| ------------------------------------- | -------------------------------------------------- |
| CLI: 品質スコア計算                   | PostToolUse で security/complexity/typeSafety 評価 |
| CLI: additionalContext フィードバック | D グレード以下で改善指示注入                       |
| Workers API: quality scores           | 品質スコア保存 + 推移クエリ                        |
| フロントエンド: 品質トレンド          | QualityTrend チャート                              |
| Data retention                        | Workers Cron Trigger で 90 日超過データ自動削除    |
| Generic adapter                       | 将来のエージェント対応の基盤整備                   |

**検証**: ファイル編集のたびに品質スコアが計算・送信され、ダッシュボードで推移グラフが表示される。
