import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = resolve(import.meta.dirname, "src/sdk");

export default defineConfig({
  build: {
    outDir: resolve(import.meta.dirname, "dist/sdk"),
    emptyOutDir: false,
    target: "es2022",
    minify: "esbuild",
    lib: {
      entry: {
        "xacpx-client": resolve(root, "xacpx-client.ts"),
        "xacpx-elements": resolve(root, "xacpx-elements.ts"),
      },
      formats: ["es"],
      fileName: (format, name) => `${name}.${format === "es" ? "js" : "cjs"}`,
    },
    rollupOptions: {
      output: {
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
