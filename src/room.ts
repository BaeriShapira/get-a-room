import { EventEmitter } from "node:events";

export type Message = {
  id: number;
  from: string;
  text: string;
  at: number;
  kind: "chat" | "system";
};

export type AgentUpdate = {
  topic: string;
  participants: string[];
  humanName: string;
  newMessages: Message[];
  /** Every chat message so far, including the new ones and the agent's own. */
  transcript: Message[];
};

export type AgentReply = { text: string | null; costUsd: number };

export interface Agent {
  name: string;
  respond(update: AgentUpdate): Promise<AgentReply>;
}

/**
 * The room: one transcript (the source of truth) and a set of agents.
 * Every chat message wakes every other agent it concerns; each agent decides
 * whether to speak or to [PASS].
 */
export class Room extends EventEmitter {
  readonly messages: Message[] = [];
  readonly typing = new Set<string>();
  totalCost = 0;
  calls = 0;
  paused = false;

  private seen = new Map<string, number>();
  private agentStreak = 0;
  private nextId = 1;

  constructor(
    readonly topic: string,
    readonly agents: Agent[],
    readonly humanName = "you",
    readonly budget = 10,
  ) {
    super();
    for (const a of agents) this.seen.set(a.name, 0);
  }

  participants() {
    return [this.humanName, ...this.agents.map((a) => a.name)];
  }

  post(from: string, text: string) {
    this.messages.push({ id: this.nextId++, from, text, at: Date.now(), kind: "chat" });
    const isAgent = this.agents.some((a) => a.name === from);
    if (isAgent) {
      this.agentStreak++;
      if (this.agentStreak >= this.budget && !this.paused) {
        this.paused = true;
        this.system(`Paused after ${this.budget} agent messages in a row. Say something to continue.`);
      }
    } else {
      this.agentStreak = 0;
      this.paused = false;
    }
    this.emit("change");
    this.pump();
  }

  private system(text: string) {
    this.messages.push({ id: this.nextId++, from: "room", text, at: Date.now(), kind: "system" });
    this.emit("change");
  }

  /** Does this message ask for this agent? No @mention of an agent = open to all. */
  private concerns(m: Message, agent: string) {
    const names = this.agents.map((a) => a.name.toLowerCase());
    const mentioned = [...m.text.toLowerCase().matchAll(/@([\w-]+)/g)].map((x) => x[1]);
    const agentMentions = mentioned.filter((n) => n === "all" || names.includes(n));
    return agentMentions.length === 0 || agentMentions.includes("all") || agentMentions.includes(agent.toLowerCase());
  }

  private pump() {
    if (this.paused) return;
    for (const agent of this.agents) {
      if (this.typing.has(agent.name)) continue;
      const from = this.seen.get(agent.name)!;
      const unseen = this.messages.slice(from).filter((m) => m.kind === "chat" && m.from !== agent.name);
      if (!unseen.some((m) => this.concerns(m, agent.name))) continue;
      void this.run(agent, from);
    }
  }

  private async run(agent: Agent, from: number) {
    const upTo = this.messages.length;
    const newMessages = this.messages
      .slice(from, upTo)
      .filter((m) => m.kind === "chat" && m.from !== agent.name);
    this.typing.add(agent.name);
    this.emit("change");
    try {
      const reply = await agent.respond({
        topic: this.topic,
        participants: this.participants(),
        humanName: this.humanName,
        newMessages,
        transcript: this.messages.slice(0, upTo).filter((m) => m.kind === "chat"),
      });
      this.calls++;
      this.totalCost += reply.costUsd;
      this.seen.set(agent.name, upTo);
      this.typing.delete(agent.name);
      if (reply.text) this.post(agent.name, reply.text);
    } catch (err) {
      this.seen.set(agent.name, upTo);
      this.typing.delete(agent.name);
      this.system(`${agent.name} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.typing.delete(agent.name);
      this.emit("change");
      this.pump();
    }
  }
}
