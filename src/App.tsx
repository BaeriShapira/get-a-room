import React, { useEffect, useReducer, useState } from "react";
import { Box, Text, useApp } from "ink";
import TextInput from "ink-text-input";
import type { Room } from "./room.js";

const COLORS = ["magenta", "yellow", "blue", "red", "cyan"] as const;

export function App({ room }: { room: Room }) {
  const { exit } = useApp();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [input, setInput] = useState("");

  useEffect(() => {
    room.on("change", rerender);
    return () => {
      room.off("change", rerender);
    };
  }, [room]);

  const color = (name: string) => {
    if (name === room.humanName) return "green";
    const i = room.agents.findIndex((a) => a.name === name);
    return i >= 0 ? COLORS[i % COLORS.length] : "gray";
  };

  const submit = (value: string) => {
    const text = value.trim();
    setInput("");
    if (!text) return;
    if (text === "/exit" || text === "/quit") {
      exit();
      return;
    }
    room.post(room.humanName, text);
  };

  const typing = [...room.typing];
  const quiet = typing.length === 0 && room.messages.length > 1 && !room.paused;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text>
        <Text bold color="cyan">Get a Room</Text>
        <Text dimColor> · </Text>
        <Text>{room.topic}</Text>
        <Text dimColor> · {room.participants().join(", ")}</Text>
      </Text>

      <Box flexDirection="column" marginY={1}>
        {room.messages.map((m) =>
          m.kind === "system" ? (
            <Text key={m.id} dimColor italic>
              · {m.text}
            </Text>
          ) : (
            <Text key={m.id}>
              <Text bold color={color(m.from)}>{m.from}:</Text> {m.text}
            </Text>
          ),
        )}
      </Box>

      <Text dimColor>
        {typing.length > 0
          ? `${typing.join(", ")} ${typing.length > 1 ? "are" : "is"} typing...`
          : quiet
            ? "Everyone is quiet."
            : " "}
        {`   ${room.calls} calls · $${room.totalCost.toFixed(3)}`}
      </Text>

      <Box>
        <Text color="cyan">{"> "}</Text>
        <TextInput value={input} onChange={setInput} onSubmit={submit} />
      </Box>
    </Box>
  );
}
