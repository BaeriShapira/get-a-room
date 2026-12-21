import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent, AgentReply, AgentUpdate, Message } from "../room.js";

/** Find the Claude Code binary. On Windows npm installs a .cmd shim; spawn the real exe behind it. */
function findClaude(): string {
  if (process.env.GET_A_ROOM_CLAUDE) return process.env.GET_A_ROOM_CLAUDE;
  if (process.platform !== "win32") return "claude";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const candidate of [
      path.join(dir, "claude.exe"),
      path.join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
    ]) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "claude";
}

/** An empty working folder, so agents don't load a project's CLAUDE.md or files. */
function agentCwd(): string {
  const dir = path.join(os.tmpdir(), "get-a-room-agents");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function format(messages: Message[], me: string) {
  return messages.map((m) => `[${m.from === me ? `${m.from} (you)` : m.from}]: ${m.text}`).join("\n");
}

function isPass(text: string) {
  const t = text.trim();
  return t === "" || /^\[?PASS\]?\.?$/i.test(t) || (t.includes("[PASS]") && t.length < 40);
}

function run(bin: string, args: string[], input: string, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 300)}`));
    });
    child.stdin.end(input);
  });
}

export class ClaudeAgent implements Agent {
  private static bin = findClaude();
  private static cwd = agentCwd();

  constructor(
    readonly name: string,
    private readonly role: string,
    private readonly model = "sonnet",
  ) {}

  /** Replaces Claude Code's large default system prompt: much cheaper per call. */
  private systemPrompt(u: AgentUpdate) {
    const others = u.participants.filter((p) => p !== this.name).join(", ");
    return `You are "${this.name}", one participant in a live group chat room called Get a Room.
Other participants: ${others}. "${u.humanName}" is the human who opened the room; the others are AI agents.
Your role: ${this.role}
Topic: ${u.topic}

How this room works:
- Each time someone posts, you receive the new messages and decide whether to speak.
- Speak only when you add something useful: a new idea, a correction, an answer, a decision. Don't just agree, praise or thank.
- To stay silent, reply with exactly [PASS] and nothing else.
- Keep it short, like a chat message: 1-3 sentences, under 60 words, plain text.
- Address someone with @name. If a message @mentions someone else and not you, usually [PASS].
- You have no tools: don't offer to run commands or look things up.
- Reply with your chat message only, without your name in front.`;
  }

  async respond(u: AgentUpdate): Promise<AgentReply> {
    // Stateless: each call gets the whole transcript. Resuming a Claude Code session
    // reloads a ~380k-token prompt snapshot, so a fresh call is far cheaper.
    const fresh = new Set(u.newMessages.map((m) => m.id));
    const earlier = u.transcript.filter((m) => !fresh.has(m.id));
    const prompt = (earlier.length ? `Earlier in the room:\n${format(earlier, this.name)}\n\n` : "") +
      `New messages:\n${format(u.newMessages, this.name)}\n\nYour reply (or [PASS]):`;
    const args = [
      "-p",
      "--output-format", "json",
      "--tools", "",
      "--model", this.model,
      "--system-prompt", this.systemPrompt(u),
      "--no-session-persistence",
    ];
    const out = await run(ClaudeAgent.bin, args, prompt, ClaudeAgent.cwd);
    const json = JSON.parse(out) as { result?: string; is_error?: boolean; total_cost_usd?: number };
    if (json.is_error) throw new Error(json.result ?? "unknown error");
    const text = (json.result ?? "").trim();
    return { text: isPass(text) ? null : text, costUsd: json.total_cost_usd ?? 0 };
  }
}
