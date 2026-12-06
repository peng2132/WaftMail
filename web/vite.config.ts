import { defineConfig } from "vite";
import { version } from "../package.json";

// Served from a domain root.
export default defineConfig({
  base: "/",
  define: { "import.meta.env.VITE_DESKTOP_VERSION": JSON.stringify(version) },
  server: { port: 4319, strictPort: false },
  preview: { port: 4320 },
  build: {
    target: "es2022",
    // three.js is the bulk of the script; it loads once and is cached.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      input: { main: "index.html", notFound: "404.html" },
    },
  },
});
