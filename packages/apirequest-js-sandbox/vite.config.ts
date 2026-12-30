import { resolve } from "path"
import { defineConfig } from "vite"

export default defineConfig({
  build: {
    outDir: "./dist",
    emptyOutDir: true,
    lib: {
      entry: {
        web: "./src/web/index.ts",
        node: "./src/node/index.ts",
        scripting: "./src/scripting.ts",
      },
      name: "js-sandbox",
      formats: ["es", "cjs"],
    },
    rollupOptions: {
      // The host already provides the shared request model and table utilities.
      external: ["module", "@apirequest/data"],
    },
  },
  test: {
    environment: "node",
    setupFiles: ["./setupFiles.ts"],
  },
  resolve: {
    alias: {
      "~": resolve(__dirname, "./src"),
    },
  },
})
