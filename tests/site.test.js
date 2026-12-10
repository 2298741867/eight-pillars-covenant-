const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { createDevServer, staticFiles } = require("../dev-server.js");

const root = path.resolve(__dirname, "..");

function httpGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: requestPath,
        method: "GET",
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("dev-server serves index.html with CSP-safe reload script and exposes /__reload.js & /healthz", async () => {
  const server = createDevServer(0);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const indexRes = await httpGet(port, "/");
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers["content-type"], /text\/html/);
    assert.match(indexRes.body, /<script src="\/__reload\.js"><\/script><\/body>/);
    assert.doesNotMatch(indexRes.body, /new EventSource\("\/__events"\)/);

    const reloadRes = await httpGet(port, "/__reload.js");
    assert.equal(reloadRes.status, 200);
    assert.match(reloadRes.headers["content-type"], /application\/javascript/);
    assert.match(reloadRes.body, /new EventSource\("\/__events"\)/);

    const healthRes = await httpGet(port, "/healthz");
    assert.equal(healthRes.status, 200);
    const health = JSON.parse(healthRes.body);
    assert.equal(health.status, "ok");
    assert.ok(health.version);

    const configRes = await httpGet(port, "/site-config.js");
    assert.equal(configRes.status, 200);
    assert.match(configRes.body, /window\.NINE_PILLARS_CONFIG/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("dev-server blocks path traversal, nested paths, dotfiles, and malformed URLs", async () => {
  assert.equal(staticFiles.has(".env"), false);
  assert.equal(staticFiles.has(".gitignore"), false);
  assert.equal(staticFiles.has(".cspell.json"), false);
  assert.equal(staticFiles.has("index.html"), true);

  const server = createDevServer(0);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const blockedPaths = [
      "/../etc/passwd",
      "/%2e%2e/etc/passwd",
      "/..%2f..%2fetc%2fpasswd",
      "/%2e%2e%5csecret",
      "/a\\b",
      "/.env",
      "/.gitignore",
      "/.cspell.json",
      "/.github/workflows/github-pages.yml",
      "/tests/site.test.js",
      "/.",
      "/..",
    ];

    for (const target of blockedPaths) {
      const res = await httpGet(port, target);
      assert.equal(res.status, 404, `Expected 404 for ${target}, got ${res.status}`);
    }

    const malformed = await httpGet(port, "/%E0%A4%A");
    assert.equal(malformed.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("build-site.js builds dist with required site files, JSON metadata, and CSP headers", () => {
  execFileSync(process.execPath, [path.join(root, "build-site.js")], {
    cwd: root,
    env: {
      ...process.env,
      SITE_URL: "https://example.test/covenant/",
      ANALYTICS_ENABLED: "false",
    },
    stdio: "pipe",
  });

  const distDir = path.join(root, "dist");
  const expectedFiles = [
    "index.html",
    "status.html",
    "styles.css",
    "script.js",
    "analytics.js",
    "site-config.js",
    "version.json",
    "analytics.json",
    "status.json",
    "healthz.json",
    "deployment-certificate.json",
    "robots.txt",
    "sitemap.xml",
    "_headers",
    ".nojekyll",
  ];

  for (const file of expectedFiles) {
    assert.equal(
      fs.existsSync(path.join(distDir, file)),
      true,
      `Expected dist/${file} to exist`
    );
  }

  const version = fs.readFileSync(path.join(root, "VERSION"), "utf8").trim();
  const versionJson = JSON.parse(
    fs.readFileSync(path.join(distDir, "version.json"), "utf8")
  );
  assert.equal(versionJson.version, version);

  const healthz = JSON.parse(
    fs.readFileSync(path.join(distDir, "healthz.json"), "utf8")
  );
  assert.equal(healthz.status, "ok");

  const headers = fs.readFileSync(path.join(distDir, "_headers"), "utf8");
  assert.match(headers, /Content-Security-Policy:/);
  assert.match(headers, /X-Frame-Options: DENY/);

  const robots = fs.readFileSync(path.join(distDir, "robots.txt"), "utf8");
  assert.match(robots, /https:\/\/example\.test\/covenant\/sitemap\.xml/);

  // Clean up dist directory so working tree stays clean
  fs.rmSync(distDir, { recursive: true, force: true });
});

test("validate-site.js passes on repository root", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(root, "validate-site.js")],
    { cwd: root, encoding: "utf8" }
  );
  assert.match(output, /Site validation passed\./);
});
