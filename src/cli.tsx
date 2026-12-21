import React from "react";
import { render } from "ink";
import { App } from "./App.js";
import { Room } from "./room.js";
import { ClaudeAgent } from "./agents/claude.js";

// Usage: get-a-room "topic" [--model sonnet] [--agents "name:role;name:role"] [--budget 10]
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};

const model = opt("model") ?? "sonnet";
const budget = Number(opt("budget") ?? 10);
const agentSpec =
  opt("agents") ??
  "planner:You propose concrete plans and solutions;critic:You look for weaknesses, risks and missing pieces in what is proposed, and suggest fixes";
const topic = args.join(" ").trim() || "Untitled room";

const agents = agentSpec.split(";").map((part) => {
  const [name, ...role] = part.split(":");
  return new ClaudeAgent(name.trim(), role.join(":").trim() || "A helpful participant", model);
});

const room = new Room(topic, agents, "you", budget);
render(<App room={room} />);
room.post("room", `Topic: ${topic}. Start the discussion.`);
