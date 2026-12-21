import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli.tsx", web: "src/web/server.ts" },
  format: ["esm"],
  target: "node20",
  clean: true,
  banner: { js: "#!/usr/bin/env node" },
});
