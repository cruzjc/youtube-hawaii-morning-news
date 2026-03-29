import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "src/client",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../../dist/client",
    emptyOutDir: false
  },
  server: {
    port: 5173,
    host: "0.0.0.0"
  }
});
