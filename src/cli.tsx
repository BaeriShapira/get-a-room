import React from "react";
import { render } from "ink";
import { App } from "./App.js";

const topic = process.argv.slice(2).join(" ").trim() || "Untitled room";

render(<App topic={topic} />);
