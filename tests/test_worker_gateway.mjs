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

async function call(path, { method = "GET", token, workerId, origin = "https://addachai03-stack.github.io", body } = {}, runtime = env) {
  const headers = new Headers();
  if (origin !== null) headers.set("Origin", origin);
  if (token) headers.set("Authorization", "Bearer " + token);
  if (workerId) headers.set("X-Omnex-Worker", workerId);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return worker.fetch(new Request("https://omnex-mobile-gateway.addachai03.workers.dev" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }), runtime);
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

test("approved specialist job executes bounded AI analysis and persists a result", async () => {
  const job = {
    id: "job_test-1",
    run_id: "run_test-1",
    agent_id: "strategist",
    title: "Draft strategy",
    description: "Identify priorities and success criteria.",
    status: "approved_for_review",
    requires_approval: 1,
    goal: "Prepare a safe launch plan.",
  };
  let aiCalls = 0;
  let batchCalls = 0;
  const testEnv = {
    ...env,
    AI: { run: async () => { aiCalls += 1; return { response: "Priorities: scope, owners, milestones and measurable launch checks." }; } },
    DB: {
      prepare(sql) {
        return {
          bind() {
            return {
              first: async () => {
                if (sql.includes("SELECT j.*, r.goal")) return job;
                if (sql.includes("UPDATE agent_jobs SET status='running'")) return { id: job.id };
                return null;
              },
              run: async () => ({ success: true }),
            };
          },
        };
      },
      batch: async () => { batchCalls += 1; return []; },
    },
  };
  const response = await call("/api/v1/agent-jobs/job_test-1/execute", { method: "POST", token: mobileToken, body: {} }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, "completed");
  assert.equal(data.execution, "internal_ai_analysis_only");
  assert.equal(data.result.includes("Priorities"), true);
  assert.equal(aiCalls, 1);
  assert.equal(batchCalls, 1);
});

test("specialist jobs awaiting approval cannot execute", async () => {
  const job = {
    id: "job_pending-1",
    run_id: "run_test-1",
    agent_id: "strategist",
    title: "Draft strategy",
    description: "Identify priorities.",
    status: "awaiting_approval",
    requires_approval: 1,
    goal: "Prepare a safe launch plan.",
  };
  let aiCalls = 0;
  const testEnv = {
    ...env,
    AI: { run: async () => { aiCalls += 1; return { response: "This must not run." }; } },
    DB: {
      prepare(sql) {
        return { bind() { return { first: async () => job }; } };
      },
    },
  };
  const response = await call("/api/v1/agent-jobs/job_pending-1/execute", { method: "POST", token: mobileToken, body: {} }, testEnv);
  assert.equal(response.status, 409);
  assert.equal(aiCalls, 0);
});

test("reasoning mode routes to the verified GPT-OSS 120B model", async () => {
  let selectedModel = "";
  const testEnv = {
    ...env,
    AI: { run: async (model) => { selectedModel = model; return { response: "Reasoned answer." }; } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Check a simple plan." }], routing_mode: "reasoning" },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(selectedModel, "@cf/openai/gpt-oss-120b");
  assert.equal(data.model, "@cf/openai/gpt-oss-120b");
  assert.equal(data.routing_mode, "reasoning");
  assert.equal(data.fallback_used, false);
});

test("router falls back to Gemma when a selected model fails", async () => {
  const calls = [];
  const testEnv = {
    ...env,
    AI: { run: async (model) => {
      calls.push(model);
      if (model === "@cf/openai/gpt-oss-20b") throw new Error("model temporarily unavailable");
      return { response: "Fallback response." };
    } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello OMNEX." }], routing_mode: "low_latency" },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(calls, ["@cf/openai/gpt-oss-20b", "@cf/google/gemma-4-26b-a4b-it"]);
  assert.equal(data.fallback_used, true);
  assert.equal(data.model, "@cf/google/gemma-4-26b-a4b-it");
});

test("unknown AI routing modes are rejected", async () => {
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello." }], routing_mode: "unlisted-provider" },
  });
  assert.equal(response.status, 422);
});

test("chat defaults to the cost-optimized model", async () => {
  let selectedModel = "";
  const testEnv = {
    ...env,
    AI: { run: async (model) => { selectedModel = model; return { response: "Low-cost answer." }; } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello." }] },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(selectedModel, "@cf/meta/llama-3.2-3b-instruct");
  assert.equal(data.routing_mode, "cost_optimized");
});

test("cost-optimized route fails closed instead of silently selecting a larger model", async () => {
  const calls = [];
  const testEnv = {
    ...env,
    AI: { run: async (model) => { calls.push(model); throw new Error("model unavailable"); } },
  };
  const response = await call("/api/v1/chat", {
    method: "POST",
    token: mobileToken,
    body: { messages: [{ role: "user", content: "Hello." }], routing_mode: "cost_optimized" },
  }, testEnv);
  assert.equal(response.status, 502);
  assert.deepEqual(calls, ["@cf/meta/llama-3.2-3b-instruct"]);
});

test("GitHub change proposals require the authenticated owner", async () => {
  const response = await call("/api/v1/github-operator/requests", { method: "POST", body: { operation: "create_file", path: "docs/test.md", title: "Test", commit_message: "Add test", content: "safe" } });
  assert.equal(response.status, 401);
});

test("GitHub Operator blocks workflow and secret paths", async () => {
  for (const path of [".github/workflows/evil.yml", "docs/.env", "mobile-web/secrets.txt", "../docs/escape.md"]) {
    const response = await call("/api/v1/github-operator/requests", {
      method: "POST", token: mobileToken,
      body: { operation: "create_file", path, title: "Blocked", commit_message: "Blocked", content: "x" },
    });
    assert.equal(response.status, 422, path);
  }
});

test("GitHub Operator accepts a bounded proposal and stores it as awaiting approval", async () => {
  let inserted = null;
  const testEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { bind(...args) { return { run: async () => { if (sql.includes("INSERT INTO github_operator_requests")) inserted = args; return { success: true }; } }; } };
      },
    },
  };
  const response = await call("/api/v1/github-operator/requests", {
    method: "POST", token: mobileToken,
    body: { operation: "create_file", path: "docs/proposal.md", title: "Add proposal", commit_message: "Add proposal file", content: "# Proposal", base_ref: "main" },
  }, testEnv);
  assert.equal(response.status, 202);
  assert.ok(inserted);
  assert.equal(inserted[1], "create_file");
  assert.equal(inserted[2], "docs/proposal.md");
  assert.equal(inserted.length, 10);
  assert.equal(typeof inserted[8], "number");
});

test("GitHub Operator requires an expected SHA for file updates", async () => {
  const response = await call("/api/v1/github-operator/requests", {
    method: "POST", token: mobileToken,
    body: { operation: "update_file", path: "docs/existing.md", title: "Update", commit_message: "Update doc", content: "new content", base_ref: "main" },
  });
  assert.equal(response.status, 422);
});

test("GitHub Operator owner decision queues an approved proposal without direct execution", async () => {
  let updateArgs = null;
  const testEnv = {
    ...env,
    DB: {
      prepare(sql) {
        return { bind(...args) { return {
          first: async () => { if (sql.includes("UPDATE github_operator_requests")) { updateArgs = args; return { id: "123e4567-e89b-12d3-a456-426614174000" }; } return null; },
          run: async () => ({ success: true }),
        }; } };
      },
      batch: async () => [],
    },
  };
  const response = await call("/api/v1/github-operator/requests/123e4567-e89b-12d3-a456-426614174000/decision", {
    method: "POST", token: mobileToken, body: { decision: "approved", reason: "Owner review passed." },
  }, testEnv);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, "approved");
  assert.equal(data.execution, "queued_for_private_github_worker");
  assert.equal(updateArgs[0], "approved");
});

test("GitHub worker claim requires its private token", async () => {
  const response = await call("/internal/github-operator/claim", { method: "POST", body: {} });
  assert.equal(response.status, 401);
});

test("GitHub worker cannot mark a request completed without a draft PR receipt", async () => {
  const response = await call("/internal/github-operator/requests/123e4567-e89b-12d3-a456-426614174000/status", {
    method: "POST", token: workerToken, workerId: "gha-test",
    body: { status: "completed", detail: "pretend complete" },
  });
  assert.equal(response.status, 422);
});
