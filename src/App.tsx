import React, { useState } from "react";
import { Box, Text, useApp } from "ink";
import TextInput from "ink-text-input";

type Message = { from: string; text: string };

export function App({ topic }: { topic: string }) {
  const { exit } = useApp();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");

  const submit = (value: string) => {
    const text = value.trim();
    setInput("");
    if (!text) return;
    if (text === "/exit" || text === "/quit") {
      exit();
      return;
    }
    setMessages((prev) => [...prev, { from: "you", text }]);
  };

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text>
        <Text bold color="cyan">find-a-room</Text>
        <Text dimColor> · </Text>
        <Text>{topic}</Text>
      </Text>

      <Box flexDirection="column" marginY={1}>
        {messages.length === 0 ? (
          <Text dimColor>The room is empty. Say something, or type /exit to leave.</Text>
        ) : (
          messages.map((m, i) => (
            <Text key={i}>
              <Text bold color="green">{m.from}:</Text> {m.text}
            </Text>
          ))
        )}
      </Box>

      <Box>
        <Text color="cyan">{"> "}</Text>
        <TextInput value={input} onChange={setInput} onSubmit={submit} />
      </Box>
    </Box>
  );
}
