import { defineConfig } from "vite";
import { version } from "../package.json";
import { phoneLanguage } from "./phone-lang";

// Served from a domain root.
export default defineConfig({
  base: "/",
  // One set of scripts for the phone demo per language.
  plugins: [phoneLanguage()],
  define: { "import.meta.env.VITE_DESKTOP_VERSION": JSON.stringify(version) },
  // The demos show mailbox icons that belong to the app and live one folder up.
  server: { port: 4319, strictPort: false, fs: { allow: [".."] } },
  preview: { port: 4320 },
  build: {
    target: "es2022",
    // three.js is the bulk of the script; it loads once and is cached.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      input: {
        main: "index.html",
        try: "try/index.html",
        app: "app/index.html",
        privacy: "privacy.html",
        notFound: "404.html",
      },
    },
  },
});
