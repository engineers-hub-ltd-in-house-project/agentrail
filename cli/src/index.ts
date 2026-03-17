#!/usr/bin/env node

import { handleHookEvent } from './hooks/handler'

function parseArgs(args: string[]): { event?: string; agent?: string } {
  const result: { event?: string; agent?: string } = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--event' && i + 1 < args.length) {
      result.event = args[++i]
    } else if (args[i] === '--agent' && i + 1 < args.length) {
      result.agent = args[++i]
    }
  }
  return result
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf-8')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)

  // Subcommand check
  if (args[0] !== 'hook') {
    process.stderr.write('Usage: agentrail hook --event <event-type> --agent <agent-type>\n')
    process.exit(0)
    return
  }

  const { event, agent } = parseArgs(args.slice(1))
  if (!event || !agent) {
    process.stderr.write('Usage: agentrail hook --event <event-type> --agent <agent-type>\n')
    process.exit(0)
    return
  }

  const stdin = await readStdin()
  if (!stdin.trim()) {
    process.stderr.write('agentrail: no stdin input received\n')
    process.exit(0)
    return
  }

  await handleHookEvent(event, agent, stdin)
}

main().catch((err) => {
  // Always exit 0 to not block the agent
  process.stderr.write(`agentrail error: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(0)
})
