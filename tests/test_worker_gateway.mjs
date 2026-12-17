import { strict as assert } from "node:assert";
import test from "node:test";
import { readFile } from "node:fs/promises";
const workerSource = await readFile(new URL("../cloudflare/omnex-mobile-gateway/worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript;base64," + Buffer.from(workerSource).toString("base64"))).default;

const mobileToken = "m".repeat(48);
const workerToken = "w".repeat(48);
const env = {
  OMNEX_GATEWAY_TOKEN: mobileToken,
  OMNEX_WORKER_TOKEN: workerToken,
  AI: { run: async () => ({ response: "test response" }) },
  DB: {
    prepare() {
      return {
        bind() {
          return {
            first: async () => null,
            all: async () => ({ results: [] }),
            run: async () => ({ success: true }),
          };
        },
      };
    },
    batch: async () => [],
  },
};

async function call(path, { method = "GET", token, workerId, origin = "https://addachai03-stack.github.io", body } = {}) {
  const headers = new Headers();
  if (origin !== null) headers.set("Origin", origin);
  if (token) headers.set("Authorization", "Bearer " + token);
  if (workerId) headers.set("X-Omnex-Worker", workerId);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return worker.fetch(new Request("https://omnex-mobile-gateway.addachai03.workers.dev" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}

test("mobile routes reject missing bearer token", async () => {
  const response = await call("/api/v1/health");
  assert.equal(response.status, 401);
});

test("worker routes reject missing worker token", async () => {
  const response = await call("/internal/claim", { method: "POST", body: {} });
  assert.equal(response.status, 401);
});

test("health exposes configured AI routing modes to an authenticated owner", async () => {
  const response = await call("/api/v1/health", { token: mobileToken });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.ai_modes, ["balanced", "reasoning", "low_latency", "cost_optimized"]);
});

test("non-UUID task identifiers reach the task lookup route", async () => {
  const response = await call("/internal/tasks/omnex-check-mxs1k1rj", { token: workerToken, workerId: "gha-route-test" });
  assert.equal(response.status, 404);
  const data = await response.json();
  assert.equal(data.error, "Unknown task");
});

test("specialist execution route matches safe job identifiers", async () => {
  const response = await call("/api/v1/agent-jobs/test_job-1/execute", { method: "POST", token: mobileToken, body: {} });
  assert.equal(response.status, 404);
  const data = await response.json();
  assert.equal(data.error, "Specialist job not found.");
});

test("cross-origin requests are rejected", async () => {
  const response = await call("/api/v1/health", { token: mobileToken, origin: "https://evil.example" });
  assert.equal(response.status, 403);
});

test("preflight is accepted only for the configured PWA origin", async () => {
  const allowed = await call("/api/v1/health", { method: "OPTIONS" });
  const denied = await call("/api/v1/health", { method: "OPTIONS", origin: "https://evil.example" });
  assert.equal(allowed.status, 204);
  assert.equal(denied.status, 403);
});
