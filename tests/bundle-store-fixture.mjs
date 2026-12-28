import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";

const token = "mock-bundle-token";

export async function objectStore(t) {
  const objects = new Map();
  const requests = [];
  const store = { objects, requests, intercept: null };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(req.url.slice("/bucket/".length));
    const current = objects.get(path);
    const etag = current && `"${hash("sha256", current)}"`;
    const entry = { path, method: req.method, headers: req.headers };
    requests.push(entry);
    if (req.headers.authorization !== `Bearer ${token}` || !req.url.startsWith("/bucket/")) {
      res.writeHead(401).end();
      return;
    }
    if (store.intercept?.(entry, res)) return;
    if (req.method === "PUT") {
      if ((req.headers["if-none-match"] === "*" && current) ||
          (req.headers["if-match"] && req.headers["if-match"] !== etag)) {
        res.writeHead(412).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      objects.set(path, Buffer.concat(chunks));
      res.writeHead(201).end();
    } else if (!current) {
      res.writeHead(404).end();
    } else if (req.headers["if-none-match"] === etag) {
      entry.unchanged = true;
      res.writeHead(304, { ETag: etag }).end();
    } else {
      res.writeHead(200, { ETag: etag }).end(current);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/bucket`;
  store.env = (dir) => {
    const file = join(dir, "token");
    writeFileSync(file, ` ${token}\n`);
    return {
      BUNDLE_STORE_URL: url + "/", BUNDLE_AUTH_TOKEN_FILE: file,
      BUNDLE_POLL_INTERVAL_MS: "1000", BUNDLE_REQUEST_TIMEOUT_MS: "1500",
    };
  };
  store.publish = async (dir, version, useFile = false, appSource = "app-" + version) => {
    const client = join(dir, "client");
    mkdirSync(join(client, "assets"), { recursive: true });
    writeFileSync(join(client, "index.html"), `<meta name="t3-infinity-build-version" content="${version}"><script src="/assets/app.js"></script>`);
    writeFileSync(join(client, "assets", "app.js"), appSource);
    const entries = [];
    const walk = (directory, prefix = "") => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const name = prefix + entry.name;
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path, name + "/");
        else if (entry.isFile()) {
          const bytes = readFileSync(path);
          entries.push([name, bytes.length, hash("sha256", bytes)]);
        }
      }
    };
    walk(client);
    writeFileSync(join(dir, "assets.json"), JSON.stringify(entries));
    const auth = useFile ? store.env(dir) : { BUNDLE_STORE_URL: url, BUNDLE_AUTH_TOKEN: token };
    return promisify(execFile)(process.execPath, [join(import.meta.dirname, "../src/publish-bundle.mjs")], {
      env: { ...auth, ASSET_DIR: dir, BUNDLE_VERSION: "release-" + version },
    });
  };
  return store;
}
