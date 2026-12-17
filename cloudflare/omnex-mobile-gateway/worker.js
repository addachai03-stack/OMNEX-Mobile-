const ORIGIN = "https://addachai03-stack.github.io";
const MAX_TASK_CHARS = 2000;
const STATES = new Set(["running", "completed", "failed", "stopped"]);

function json(data, status = 200, origin = ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": origin,
      "vary": "Origin",
    },
  });
}
function cors(origin) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type, X-Omnex-Worker",
    "access-control-max-age": "300",
    "vary": "Origin",
  };
}
function task(row) {
  return {
    id: row.id, task_id: row.id, text: row.text, title: row.text.slice(0, 100),
    mode: row.mode, status: row.status, summary: row.summary || "",
    created_at: row.created_at, updated_at: row.updated_at,
    stop_requested: Boolean(row.stop_requested), verified: Boolean(row.verified),
  };
}
function auth(request, secret) {
  const supplied = request.headers.get("authorization") || "";
  if (!secret || supplied.length !== secret.length + 7) return false;
  let diff = 0;
  const expected = "Bearer " + secret;
  for (let i = 0; i < expected.length; i++) diff |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
async function body(request, limit = 8192) {
  const raw = await request.text();
  if (raw.length > limit) throw new Error("Request body too large");
  const value = raw ? JSON.parse(raw) : {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") {
      if (origin !== ORIGIN) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors(origin) });
    }
    if (origin && origin !== ORIGIN) return json({ error: "Origin not allowed" }, 403, ORIGIN);
    const path = url.pathname;
    const mobile = () => auth(request, env.OMNEX_GATEWAY_TOKEN);
    const worker = () => auth(request, env.OMNEX_WORKER_TOKEN);
    if (path === "/api/v1/health" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      return json({ status: "ok", service: "omnex-mobile-gateway", executor: "scheduled_read_only", executor_mode: "github_actions", task_limit_per_run: 1, schedule_minutes: 5, brain: env.AI ? "ready" : "unavailable", brain_provider: env.AI ? "cloudflare_workers_ai" : null });
    }
    if (path === "/api/v1/chat" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      if (!env.AI) return json({ error: "Cloudflare Workers AI binding is not configured." }, 503);
      let data;
      try { data = await body(request, 20000); } catch (e) { return json({ error: "Invalid JSON request" }, 400); }
      const messages = data.messages;
      if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) {
        return json({ error: "messages must contain between 1 and 12 entries" }, 422);
      }
      let totalChars = 0;
      const cleanMessages = [];
      for (const item of messages) {
        if (!item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string" || !item.content.trim() || item.content.length > 4000) {
          return json({ error: "Each message must have a user/assistant role and 1–4000 characters" }, 422);
        }
        totalChars += item.content.length;
        cleanMessages.push({ role: item.role, content: item.content.trim() });
      }
      if (totalChars > 12000 || cleanMessages[cleanMessages.length - 1].role !== "user") {
        return json({ error: "Conversation is too long or does not end with a user message" }, 422);
      }
      try {
        const result = await env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
          messages: [
            { role: "system", content: "You are OMNEX, a concise and careful personal AI assistant. Address the user as Boss when natural. Reply in the user's language, including Hindi or Hinglish when appropriate. Help with reasoning, planning, explanations and drafting. You cannot access websites, control the browser, execute commands, or change accounts from this chat. Never claim an external action was completed. If a task needs the remote browser, explain that the current browser worker only supports read-only page inspection using an approved HTTPS URL." },
            ...cleanMessages,
          ],
          max_tokens: 600,
          temperature: 0.4,
        });
        const reply = typeof result?.response === "string" ? result.response : result?.choices?.[0]?.message?.content;
        if (typeof reply !== "string" || !reply.trim()) return json({ error: "Cloudflare AI returned no text reply" }, 502);
        return json({ reply: reply.trim(), model: "@cf/google/gemma-4-26b-a4b-it", provider: "cloudflare_workers_ai" });
      } catch (e) {
        return json({ error: "Cloudflare AI request failed or its free daily allowance is unavailable. Please retry later." }, 502);
      }
    }
    if (path === "/api/v1/workforce" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const agents = [
        ["strategist","Strategist","planning"],["project_manager","Project Manager","planning"],["workflow_designer","Workflow Designer","planning"],
        ["web_researcher","Web Researcher","research"],["document_analyst","Document Analyst","research"],["market_analyst","Market Analyst","research"],
        ["architect","Solution Architect","build"],["frontend_builder","Frontend Builder","build"],["backend_engineer","Backend Engineer","build"],["qa_engineer","QA Engineer","build"],
        ["data_analyst","Data Analyst","analysis"],["security_reviewer","Security Reviewer","analysis"],
        ["browser_operator","Browser Operator","system"],["integration_operator","Integration Operator","system"],["release_manager","Release Manager","system"]
      ].map(([id,name,group])=>({id,name,group,execution:"planner_only"}));
      return json({agents, deployed_agents:0, execution_mode:"planning_only", note:"These are logical specialist roles. Independent tool execution is not enabled."});
    }
    if (path === "/api/v1/agent-runs" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const runs = await env.DB.prepare("SELECT * FROM agent_runs ORDER BY created_at DESC LIMIT 30").all();
      const jobs = await env.DB.prepare("SELECT * FROM agent_jobs ORDER BY created_at ASC LIMIT 200").all();
      return json({runs:runs.results||[], jobs:jobs.results||[]});
    }
    if (path === "/api/v1/approvals" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const rows = await env.DB.prepare("SELECT a.*, j.agent_id, j.title, j.description, j.run_id FROM approvals a JOIN agent_jobs j ON j.id=a.job_id ORDER BY a.created_at DESC LIMIT 100").all();
      return json({approvals:rows.results||[]});
    }
    if (path === "/api/v1/agent-runs" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      if (!env.AI) return json({error:"AI Brain is unavailable."},503);
      let data;
      try { data = await body(request, 6000); } catch(e) { return json({error:"Invalid JSON request"},400); }
      const goal = typeof data.goal === "string" ? data.goal.trim() : "";
      const mode = data.autonomy_mode ?? "supervised";
      if (!["supervised","semi_auto"].includes(mode)) return json({error:"Unsupported autonomy mode. Full autonomy is not enabled; choose supervised or semi_auto review mode."},422);
      if (!goal || goal.length > 2000) return json({error:"goal must contain 1–2000 characters"},422);
      const allowed = ["strategist","project_manager","workflow_designer","web_researcher","document_analyst","market_analyst","architect","frontend_builder","backend_engineer","qa_engineer","data_analyst","security_reviewer","browser_operator","integration_operator","release_manager"];
      let plan;
      try {
        const result = await env.AI.run("@cf/google/gemma-4-26b-a4b-it", {
          messages:[
            {role:"system",content:"You are OMNEX's task planner. Convert the user's goal into 2 to 5 small, ordered specialist work items. Return ONLY valid JSON: {\"steps\":[{\"agent_id\":\"one allowed id\",\"title\":\"short title\",\"description\":\"specific bounded work\"}]}. Allowed agent_id values: "+allowed.join(", ")+". Do not claim external actions. These are planning/research work descriptions only. Never request credentials, payments, sending messages, deleting data, or changing accounts."},
            {role:"user",content:goal}
          ],max_tokens:500,temperature:0.2
        });
        let raw = typeof result?.response === "string" ? result.response : result?.choices?.[0]?.message?.content;
        const match = typeof raw === "string" ? raw.match(/\{[\s\S]*\}/) : null;
        plan = match ? JSON.parse(match[0]) : null;
      } catch(e) { plan = null; }
      if (!plan || !Array.isArray(plan.steps)) {
        plan = {steps:[{agent_id:"strategist",title:"Clarify goal and success criteria",description:"Break the request into bounded objectives and acceptance criteria."},{agent_id:"project_manager",title:"Sequence the work",description:"Identify dependencies, milestones and safe next steps."},{agent_id:"qa_engineer",title:"Review the plan",description:"Check completeness, risks and verifiable outcomes."}]};
      }
      const steps = plan.steps.filter(s=>s && allowed.includes(s.agent_id) && typeof s.title==="string" && typeof s.description==="string").slice(0,5);
      if (!steps.length) return json({error:"Planner did not return valid specialist steps. Please retry."},502);
      const runId=crypto.randomUUID(), now=Math.floor(Date.now()/1000);
      await env.DB.prepare("INSERT INTO agent_runs(id,goal,status,autonomy_mode,created_at,updated_at) VALUES(?,?,'planned',?,?,?)").bind(runId,goal,mode,now,now).run();
      const jobs=[], batch=[];
      for (const step of steps) {
        const jobId=crypto.randomUUID();
        const needsApproval = mode==="supervised" || ["frontend_builder","backend_engineer","browser_operator","integration_operator","release_manager","security_reviewer"].includes(step.agent_id);
        const status=needsApproval?"awaiting_approval":"ready_for_review";
        jobs.push({id:jobId,agent_id:step.agent_id,title:step.title,description:step.description,status,requires_approval:needsApproval});
        batch.push(env.DB.prepare("INSERT INTO agent_jobs(id,run_id,agent_id,title,description,status,requires_approval,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(jobId,runId,step.agent_id,step.title,step.description,status,needsApproval?1:0,now,now));
        if(needsApproval) batch.push(env.DB.prepare("INSERT INTO approvals(id,job_id,decision,reason,created_at,updated_at) VALUES(?,?,'pending','',?,?)").bind(crypto.randomUUID(),jobId,now,now));
        batch.push(env.DB.prepare("INSERT INTO audit_events(id,run_id,job_id,event,detail,created_at) VALUES(?,?,?,'job_planned',?,?)").bind(crypto.randomUUID(),runId,jobId,"Assigned to "+step.agent_id,now));
      }
      await env.DB.batch(batch);
      await env.DB.prepare("INSERT INTO audit_events(id,run_id,event,detail,created_at) VALUES(?,?, 'run_created', ?, ?)").bind(crypto.randomUUID(),runId,"Autonomy mode: "+mode,now).run();
      return json({run_id:runId,status:"planned",autonomy_mode:mode,jobs},202);
    }
    const approvalMatch = path.match(/^\/api\/v1\/approvals\/([a-f0-9-]+)\/decision$/i);
    if (approvalMatch && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      let data;
      try { data=await body(request,2000); } catch(e) { return json({error:"Invalid JSON request"},400); }
      if (!["approved","rejected"].includes(data.decision)) return json({error:"decision must be approved or rejected"},422);
      const reason=typeof data.reason==="string"?data.reason.slice(0,500):"";
      const now=Math.floor(Date.now()/1000);
      const decided=await env.DB.prepare("UPDATE approvals SET decision=?,reason=?,updated_at=? WHERE id=? AND decision='pending' RETURNING job_id").bind(data.decision,reason,now,approvalMatch[1]).first();
      if(!decided) {
        const exists=await env.DB.prepare("SELECT id FROM approvals WHERE id=?").bind(approvalMatch[1]).first();
        return exists?json({error:"This approval has already been decided"},409):json({error:"Approval not found"},404);
      }
      await env.DB.batch([
        env.DB.prepare("UPDATE agent_jobs SET status=?,updated_at=? WHERE id=? AND status='awaiting_approval'").bind(data.decision==="approved"?"approved_for_review":"rejected",now,decided.job_id),
        env.DB.prepare("INSERT INTO audit_events(id,job_id,event,detail,created_at) VALUES(?,?,?, ?, ?)").bind(crypto.randomUUID(),decided.job_id,"approval_"+data.decision,reason,now)
      ]);
      return json({status:data.decision,job_id:decided.job_id,execution:"not_started",note:"Approval records permission for a future execution adapter; no external action was performed."});
    }
    if (path === "/api/v1/audit" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const rows = await env.DB.prepare("SELECT id, run_id, job_id, event, detail, created_at FROM audit_events ORDER BY created_at DESC LIMIT 100").all();
      return json({ events: rows.results || [] });
    }
    if (path === "/api/v1/tasks" && request.method === "GET") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const result = await env.DB.prepare("SELECT * FROM tasks ORDER BY created_at DESC LIMIT 100").all();
      return json({ tasks: (result.results || []).map(task) });
    }
    if (path === "/api/v1/tasks" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      let data;
      try { data = await body(request); } catch (e) { return json({ error: "Invalid JSON request" }, 400); }
      const text = data.text;
      if (typeof text !== "string" || !text.trim() || text.length > MAX_TASK_CHARS) {
        return json({ error: "text must contain 1–2000 characters" }, 422);
      }
      if ((data.mode || "dry-run") !== "dry-run") return json({ error: "Only dry-run mode is enabled" }, 403);
      const id = crypto.randomUUID();
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("INSERT INTO tasks(id,text,mode,status,created_at,updated_at) VALUES(?,?,'dry-run','queued',?,?)")
        .bind(id, text.trim(), now, now).run();
      return json({ task_id: id, status: "queued" }, 202);
    }
    if (path === "/api/v1/stop" && request.method === "POST") {
      if (!mobile()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("UPDATE tasks SET stop_requested=1,status=CASE WHEN status='queued' THEN 'stopped' ELSE status END,updated_at=? WHERE status IN ('queued','running','needs_confirmation')")
        .bind(now).run();
      return new Response(null, { status: 204, headers: cors(ORIGIN) });
    }
    if (path === "/internal/claim" && request.method === "POST") {
      if (!worker()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      try {
        const workerId = (request.headers.get("x-omnex-worker") || "worker").slice(0, 80);
        const now = Math.floor(Date.now() / 1000);
        const staleBefore = now - 900;
        await env.DB.prepare("UPDATE tasks SET status='stopped',summary='Worker lease expired after stop request',updated_at=? WHERE status='running' AND stop_requested=1 AND updated_at<?")
          .bind(now, staleBefore).run();
        await env.DB.prepare("UPDATE tasks SET status='queued',worker_id=NULL,summary='Worker lease expired; requeued for retry',updated_at=? WHERE status='running' AND stop_requested=0 AND updated_at<?")
          .bind(now, staleBefore).run();
        const row = await env.DB.prepare("UPDATE tasks SET status='running',worker_id=?,updated_at=? WHERE id=(SELECT id FROM tasks WHERE status='queued' ORDER BY created_at ASC LIMIT 1) AND status='queued' RETURNING *")
          .bind(workerId, now).first();
        return json({ task: row ? task(row) : null });
      } catch (error) {
        const detail = String(error && error.message ? error.message : error).slice(0, 400);
        return json({ error: "Browser task claim failed", detail }, 500);
      }
    }
    const pollMatch = path.match(/^\/internal\/tasks\/([A-Za-z0-9_-]{1,80})$/);
    const statusMatch = path.match(/^\/internal\/tasks\/([A-Za-z0-9_-]{1,80})\/status$/);
    if (pollMatch && request.method === "GET") {
      if (!worker()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      const workerId = (request.headers.get("x-omnex-worker") || "").slice(0, 80);
      const row = await env.DB.prepare("SELECT * FROM tasks WHERE id=?").bind(pollMatch[1]).first();
      if (!row) return json({ error: "Unknown task" }, 404);
      if (!workerId || row.worker_id !== workerId) return new Response(null, { status: 403, headers: cors(ORIGIN) });
      return json({ task: task(row) });
    }
    if (statusMatch && request.method === "POST") {
      if (!worker()) return new Response(null, { status: 401, headers: cors(ORIGIN) });
      let data;
      try { data = await body(request); } catch (e) { return json({ error: "Invalid JSON request" }, 400); }
      const workerId = (request.headers.get("x-omnex-worker") || "").slice(0, 80);
      const status = data.status;
      const summary = data.summary ?? "";
      const verified = data.verified ?? false;
      if (typeof status !== "string" || !STATES.has(status) || typeof summary !== "string" || summary.length > 1000 || typeof verified !== "boolean") {
        return json({ error: "Invalid status, summary or verified flag" }, 422);
      }
      if (status === "completed" && verified !== true) return json({ error: "A completed task requires verified=true" }, 409);
      if (verified && status !== "completed") return json({ error: "Only completed tasks may be verified" }, 422);
      const row = await env.DB.prepare("SELECT * FROM tasks WHERE id=?").bind(statusMatch[1]).first();
      if (!row) return json({ error: "Unknown task" }, 404);
      if (!workerId || row.worker_id !== workerId) return new Response(null, { status: 403, headers: cors(ORIGIN) });
      if (row.status !== "running") return json({ error: "Only a running task may be updated by its worker" }, 409);
      if (row.stop_requested && !["stopped", "failed"].includes(status)) return json({ error: "Stop was requested; worker must stop this task" }, 409);
      const now = Math.floor(Date.now() / 1000);
      const updated = await env.DB.prepare("UPDATE tasks SET status=?,summary=?,verified=?,updated_at=? WHERE id=? AND worker_id=? AND status='running' AND (stop_requested=0 OR ? IN ('stopped','failed')) RETURNING *")
        .bind(status, summary, verified ? 1 : 0, now, statusMatch[1], workerId, status).first();
      if (!updated) return json({ error: "Task state changed before the update; refresh and stop if requested" }, 409);
      return json({ task: task(updated) });
    }
    return json({ error: "Not found" }, 404);
  },
};