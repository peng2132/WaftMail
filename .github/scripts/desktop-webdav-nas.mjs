// A pretend NAS for the installed-app checks: an HTTPS WebDAV folder on the loopback interface
// that presents a certificate it made itself, as home NAS boxes do. Files live in memory.
// The certificates are the Rust test fixtures, so both suites see the same devices.
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";

const FIXTURES = new URL("../../src-tauri/src/account_sync/fixtures/", import.meta.url);
export const NAS_USER = "nas";
export const NAS_PASSWORD = "nas-ci-password";
const AUTH = "Basic " + Buffer.from(NAS_USER + ":" + NAS_PASSWORD).toString("base64");
const FOLDER = "/WaftMail/";
const LISTING = '<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response>'
  + "<d:href>/WaftMail/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype>"
  + "</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>";

/** One of the fixture certificates ("nas" or "other") with its key and SHA-256 fingerprint. */
export function nasIdentity(name) {
  const der = readFileSync(new URL(name + "-cert.der", FIXTURES));
  const key = createPrivateKey({ key: readFileSync(new URL(name + "-key.der", FIXTURES)), format: "der", type: "pkcs8" });
  return {
    cert: new X509Certificate(der).toString(),
    key: key.export({ format: "pem", type: "pkcs8" }),
    fingerprint: createHash("sha256").update(der).digest("hex"),
  };
}

/** Starts the NAS with one certificate; `replaceCertificate` swaps it on the same address. */
export async function startNas(name = "nas") {
  const files = new Map();
  const requests = [];
  let version = 0;
  const handle = (request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const path = decodeURIComponent(new URL(request.url, "https://nas").pathname);
      requests.push(request.method + " " + path);
      const reply = (status, headers = {}, data) => {
        response.writeHead(status, { "Content-Length": data ? Buffer.byteLength(data) : 0, ...headers });
        response.end(data);
      };
      if (request.headers.authorization !== AUTH) return reply(401, { "WWW-Authenticate": 'Basic realm="NAS"' });
      if (request.method === "PROPFIND") {
        return path === FOLDER ? reply(207, { "Content-Type": "application/xml; charset=utf-8" }, LISTING) : reply(404);
      }
      if (!path.startsWith(FOLDER) || path === FOLDER) return reply(409);
      const current = files.get(path);
      const tag = current && '"' + current.version + '"';
      const match = request.headers["if-match"];
      if (request.method === "GET") {
        if (!current) return reply(404);
        if (request.headers["if-none-match"] === tag) return reply(304, { ETag: tag });
        return reply(200, { ETag: tag, "Content-Type": "application/octet-stream" }, current.data);
      }
      if (request.method === "PUT") {
        if (match !== undefined && match !== tag) return reply(412);
        if (request.headers["if-none-match"] === "*" && current) return reply(412);
        files.set(path, { data: body, version: ++version });
        return reply(current ? 204 : 201, { ETag: '"' + version + '"' });
      }
      if (request.method === "DELETE") {
        if (!current) return reply(404);
        if (match !== undefined && match !== tag) return reply(412);
        files.delete(path);
        return reply(204);
      }
      return reply(405);
    });
  };
  const listen = (identity, port) => new Promise((resolve, reject) => {
    const server = createServer({ cert: identity.cert, key: identity.key }, handle);
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
  let server = await listen(nasIdentity(name), 0);
  const port = server.address().port;
  const stop = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  return {
    url: "https://127.0.0.1:" + port + FOLDER,
    files,
    requests,
    async replaceCertificate(next) {
      await stop();
      server = await listen(nasIdentity(next), port);
    },
    stop,
  };
}
