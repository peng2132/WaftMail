// Runs the pretend NAS of the install checks until stopped, for scripts outside Node.
// Writes {url, requests, files} to STATE as it changes; SIGUSR2 swaps in a different certificate.
//   node qa-nas-serve.mjs STATE
import { writeFileSync } from "node:fs";
import { startNas } from "./desktop-webdav-nas.mjs";

const state = process.argv[2];
const nas = await startNas("nas");
let certificate = "nas";
const save = () => writeFileSync(state, JSON.stringify({
  url: nas.url, certificate, requests: nas.requests, files: [...nas.files.keys()],
}));
save();
setInterval(save, 200);
process.on("SIGUSR2", async () => {
  certificate = "other";
  await nas.replaceCertificate("other");
  save();
});
process.on("SIGTERM", async () => {
  await nas.stop();
  process.exit(0);
});
