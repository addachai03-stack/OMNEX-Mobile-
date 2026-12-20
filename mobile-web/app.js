(() => {
  const $ = (id) => document.getElementById(id);
  const state = { baseUrl: "", token: "", connected: false, refreshing: false, installPrompt: null, brainReady: false, chatHistory: [], chatSending: false, voiceOutputEnabled: false, recognition: null };
  $("serverUrl").value = "https://omnex-mobile-gateway.addachai03.workers.dev";
  const badge = $("connectionBadge");
  const message = $("connectionMessage");
  const setConnected = (yes, text) => {
    state.connected = yes;
    badge.textContent = yes ? "CONNECTED" : "OFFLINE";
    badge.className = "badge " + (yes ? "online" : "offline");
    message.textContent = text;
    ["taskInput","runBtn","stopBtn","refreshBtn","disconnectBtn","agentGoal","autonomyMode","createAgentRunBtn","refreshAgentsBtn","githubPath","githubTitle","githubCommitMessage","githubContent","proposeGitHubBtn","refreshGitHubBtn"].forEach(id => $(id).disabled = !yes);
    $("chatInput").disabled = !yes || !state.brainReady;
    $("sendChatBtn").disabled = !yes || !state.brainReady || state.chatSending;
    $("aiRoutingMode").disabled = !yes || !state.brainReady;
    $("voiceInputBtn").disabled = !yes || !state.brainReady || !(window.SpeechRecognition || window.webkitSpeechRecognition);
    $("voiceOutputBtn").disabled = !yes || !("speechSynthesis" in window);
    $("connectBtn").disabled = false;
  };
  const api = async (path, options = {}) => {
    const response = await fetch(state.baseUrl + path, {
      ...options,
      headers: { "Authorization": "Bearer " + state.token, "Content-Type": "application/json", ...(options.headers || {}) },
      cache: "no-store"
    });
    if (!response.ok) throw new Error("Gateway returned HTTP " + response.status);
    return response.status === 204 ? null : response.json();
  };
  const refreshTasks = async () => {
    if (!state.connected || state.refreshing) return;
    state.refreshing = true;
    try { const data = await api("/api/v1/tasks"); renderTasks(data.tasks); }
    catch (error) { clearCredentials(); setConnected(false, error.message + " Access token cleared."); }
    finally { state.refreshing = false; }
  };
  const clearCredentials = () => {
    state.token = ""; state.baseUrl = "";
    $("accessToken").value = "";
  };
  const renderTasks = (items) => {
    const root = $("activityList");
    root.replaceChildren();
    if (!Array.isArray(items) || !items.length) {
      const p = document.createElement("p"); p.className = "empty"; p.textContent = "No tasks returned by the gateway."; root.append(p); return;
    }
    items.forEach(item => {
      const row = document.createElement("article"); row.className = "task";
      const title = document.createElement("strong"); title.textContent = item.title || item.text || ("Task " + (item.id ?? ""));
      const meta = document.createElement("small"); meta.textContent = [item.status || "unknown", item.updated_at || ""].filter(Boolean).join(" · ");
      row.append(title, meta);
      if (item.summary) { const p = document.createElement("p"); p.textContent = item.summary; row.append(p); }
      root.append(row);
    });
  };

  $("connectBtn").addEventListener("click", async () => {
    const url = $("serverUrl").value.trim().replace(/\/$/, "");
    const token = $("accessToken").value.trim();
    if (!/^https:\/\//i.test(url) || !token) { setConnected(false, "Enter an HTTPS gateway URL and access token."); return; }
    state.baseUrl = url; state.token = token;
    $("connectBtn").disabled = true; message.textContent = "Checking secure gateway…";
    try {
      const health = await api("/api/v1/health");
      if (!health || health.status !== "ok") throw new Error("Gateway health check was not successful.");
      state.brainReady = health.brain === "ready";
      $("brainStatus").textContent = state.brainReady ? "Cloudflare Workers AI is ready. Choose a routing mode. Requests beyond the included daily allocation may be billable." : "AI Brain unavailable: Cloudflare AI service is not ready. Check gateway health and Workers AI binding.";
      const data = await api("/api/v1/tasks");
      const executorText = health.executor === "scheduled_read_only"
        ? "Scheduled browser worker configured: read-only, one task per run."
        : "Gateway connected; remote browser worker is not attached.";
      setConnected(true, "Secure gateway verified. " + executorText + " Live task data loaded. " + (state.brainReady ? "AI Brain ready." : "AI Brain unavailable."));
      renderTasks(data.tasks);
      await refreshAgents();
      await refreshGitHubRequests();
    } catch (error) {
      clearCredentials();
      setConnected(false, error.message + " Access token cleared. Check the gateway setup.");
    }
  });
  $("disconnectBtn").addEventListener("click", () => {
    if(state.recognition){try{state.recognition.stop();}catch(_){}}
    if("speechSynthesis" in window)window.speechSynthesis.cancel();
    state.voiceOutputEnabled=false;$("voiceOutputBtn").textContent="Voice replies: OFF";$("voiceOutputBtn").setAttribute("aria-pressed","false");
    clearCredentials(); renderTasks([]); renderGitHubRequests([]);
    setConnected(false, "Disconnected. Access token cleared from page memory.");
  });
  $("toggleTokenBtn").addEventListener("click", () => {
    const input = $("accessToken");
    const reveal = input.type === "password";
    input.type = reveal ? "text" : "password";
    $("toggleTokenBtn").textContent = reveal ? "Hide" : "Show";
    $("toggleTokenBtn").setAttribute("aria-label", reveal ? "Hide access token" : "Show access token");
    $("toggleTokenBtn").setAttribute("aria-pressed", String(reveal));
  });
  $("refreshBtn").addEventListener("click", refreshTasks);
  const agentNames = {strategist:"Strategist",project_manager:"Project Manager",workflow_designer:"Workflow Designer",web_researcher:"Web Researcher",document_analyst:"Document Analyst",market_analyst:"Market Analyst",architect:"Solution Architect",frontend_builder:"Frontend Builder",backend_engineer:"Backend Engineer",qa_engineer:"QA Engineer",data_analyst:"Data Analyst",security_reviewer:"Security Reviewer",browser_operator:"Browser Operator",integration_operator:"Integration Operator",release_manager:"Release Manager"};
  const renderAgentData = (data, approvals, workforce) => {
    const root=$("agentRunList"); root.replaceChildren();
    const runs=Array.isArray(data.runs)?data.runs:[];
    const jobs=Array.isArray(data.jobs)?data.jobs:[];
    if(!runs.length){const p=document.createElement("p");p.className="empty";p.textContent="No agent runs loaded.";root.append(p);}
    runs.forEach(run=>{
      const card=document.createElement("article");card.className="task";
      const title=document.createElement("strong");title.textContent="Run · "+(run.goal||"Untitled goal");
      const meta=document.createElement("small");const modeLabel=run.autonomy_mode==="full"?"legacy full · planning only":run.autonomy_mode==="semi_auto"?"review-first · no execution":"supervised · approval required";meta.textContent=(run.status||"unknown")+" · "+modeLabel+" · "+new Date(Number(run.created_at)*1000).toLocaleString();
      card.append(title,meta);
      const related=jobs.filter(job=>job.run_id===run.id);
      const summary=document.createElement("p");summary.textContent=related.length+" specialist job(s) · "+related.filter(job=>job.status==="awaiting_approval").length+" awaiting approval";card.append(summary);
      root.append(card);
      related.forEach(job=>{
        const row=document.createElement("article");row.className="task";row.style.marginLeft="12px";
        const jt=document.createElement("strong");jt.textContent=(agentNames[job.agent_id]||job.agent_id)+" · "+job.title;
        const jm=document.createElement("small");jm.textContent=job.status+" · "+(job.requires_approval?"approval-gated":"review-first");
        const desc=document.createElement("p");desc.textContent=job.description;row.append(jt,jm,desc);
        if(job.status==="ready_for_review"||job.status==="approved_for_review"){
          const run=document.createElement("button");run.className="secondary";run.textContent="Run specialist analysis";
          run.disabled=!state.connected||!state.brainReady;
          run.addEventListener("click",()=>executeSpecialistJob(job.id,run));row.append(run);
        }
        if(job.result){const output=document.createElement("p");output.className="specialist-result";output.textContent=job.result;row.append(output);}
        root.append(row);
      });
    });
    const ar=$("approvalList");ar.replaceChildren();
    const pending=(approvals.approvals||[]).filter(a=>a.decision==="pending");
    if(!pending.length){const p=document.createElement("p");p.className="empty";p.textContent="No pending approvals.";ar.append(p);}
    pending.forEach(a=>{const row=document.createElement("article");row.className="task";const title=document.createElement("strong");title.textContent=(agentNames[a.agent_id]||a.agent_id)+" · "+a.title;const desc=document.createElement("p");desc.textContent=a.description;const buttons=document.createElement("div");buttons.className="button-row";["approved","rejected"].forEach(decision=>{const b=document.createElement("button");b.className=decision==="approved"?"secondary":"danger";b.textContent=decision==="approved"?"Approve":"Reject";b.addEventListener("click",()=>decideApproval(a.id,decision));buttons.append(b);});row.append(title,desc,buttons);ar.append(row);});
    if(workforce){const status=document.querySelector(".agent-control-note span");if(status)status.textContent=workforce.deployed_agents+" / "+workforce.agents.length+" deployed · "+workforce.note;}
  };
  const renderAudit = (events) => {
    const root=$("auditList");root.replaceChildren();
    if(!Array.isArray(events)||!events.length){const p=document.createElement("p");p.className="empty";p.textContent="No orchestration audit events yet.";root.append(p);return;}
    events.forEach(event=>{
      const row=document.createElement("article");row.className="task";
      const title=document.createElement("strong");title.textContent=String(event.event||"event").replaceAll("_"," ");
      const meta=document.createElement("small");meta.textContent=new Date(Number(event.created_at)*1000).toLocaleString()+" · "+(event.run_id?"Run "+event.run_id.slice(0,8):"System");
      const detail=document.createElement("p");detail.textContent=event.detail||"No additional details.";
      row.append(title,meta,detail);root.append(row);
    });
  };
  const refreshAgents = async () => {
    if(!state.connected)return;
    try{const [data,approvals,workforce,audit]=await Promise.all([api("/api/v1/agent-runs"),api("/api/v1/approvals"),api("/api/v1/workforce"),api("/api/v1/audit")]);renderAgentData(data,approvals,workforce);renderAudit(audit.events);}
    catch(error){$("agentRunStatus").textContent="Agent data load failed: "+error.message;}
  };
  const executeSpecialistJob = async (id,button) => {
    if(!state.connected||!state.brainReady)return;
    button.disabled=true;button.textContent="Working…";
    $("agentRunStatus").textContent="Specialist is producing an internal AI work result. No external action will run.";
    try{
      const result=await api("/api/v1/agent-jobs/"+encodeURIComponent(id)+"/execute",{method:"POST",body:JSON.stringify({routing_mode:$("aiRoutingMode").value})});
      $("agentRunStatus").textContent="Specialist analysis completed and saved.";
      if(result&&result.result)$("agentRunStatus").textContent+=" Open the job to review its saved result.";
      await refreshAgents();
    }catch(error){
      $("agentRunStatus").textContent="Specialist execution: "+error.message;
      button.disabled=false;button.textContent="Retry specialist analysis";
    }
  };
  const decideApproval = async (id,decision) => {
    try{const result=await api("/api/v1/approvals/"+id+"/decision",{method:"POST",body:JSON.stringify({decision})});$("agentRunStatus").textContent=decision==="approved"?"Approval recorded. No external action executed.":"Request rejected.";await refreshAgents();}
    catch(error){$("agentRunStatus").textContent=error.message;}
  };

  const renderGitHubRequests = items => {
    const root = $("githubRequestList"); root.replaceChildren();
    if (!Array.isArray(items) || !items.length) {
      const p=document.createElement("p");p.className="empty";p.textContent="No GitHub proposals yet.";root.append(p);return;
    }
    items.forEach(item => {
      const row=document.createElement("article");row.className="task";
      const title=document.createElement("strong");title.textContent=(item.operation==="create_file"?"Create file":"Update file")+" · "+item.path;
      const meta=document.createElement("small");meta.textContent=item.status+" · "+new Date(Number(item.created_at)*1000).toLocaleString();
      row.append(title,meta);
      const detail=document.createElement("p");detail.textContent=item.title+" · "+item.commit_message;row.append(detail);
      const preview=document.createElement("details");const summary=document.createElement("summary");summary.textContent="Review proposed file content";const content=document.createElement("pre");content.className="specialist-result";content.textContent=item.content||"(No content)";preview.append(summary,content);row.append(preview);
      if(item.status==="awaiting_approval"){
        const buttons=document.createElement("div");buttons.className="button-row";
        ["approved","rejected"].forEach(decision=>{
          const b=document.createElement("button");b.className=decision==="approved"?"primary":"danger";b.textContent=decision==="approved"?"Approve & queue":"Reject";
          b.addEventListener("click",()=>decideGitHubRequest(item.id,decision,b));buttons.append(b);
        });
        row.append(buttons);
      }
      if(item.result_url){
        const link=document.createElement("a");link.href=item.result_url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Open draft pull request #"+item.result_pr;link.className="github-result-link";row.append(link);
      }
      if(item.approval_reason && item.status==="failed"){const error=document.createElement("p");error.textContent="Worker error: "+item.approval_reason;row.append(error);}
      root.append(row);
    });
  };
  const refreshGitHubRequests = async () => {
    if(!state.connected)return;
    try{const data=await api("/api/v1/github-operator/requests");renderGitHubRequests(data.requests);}
    catch(error){$("githubOperatorStatus").textContent="GitHub Operator load failed: "+error.message;}
  };
  const decideGitHubRequest = async (id,decision,button) => {
    button.disabled=true;
    try{
      await api("/api/v1/github-operator/requests/"+encodeURIComponent(id)+"/decision",{method:"POST",body:JSON.stringify({decision,reason:decision==="approved"?"Owner approved from OMNEX mobile console.":"Rejected by owner from OMNEX mobile console."})});
      $("githubOperatorStatus").textContent=decision==="approved"?"Approved. The private worker will create a draft PR on its next scheduled run.":"Proposal rejected; no repository change was made.";
      await refreshGitHubRequests();
    }catch(error){$("githubOperatorStatus").textContent=error.message;button.disabled=false;}
  };
  $("proposeGitHubBtn").addEventListener("click",async()=>{
    const path=$("githubPath").value.trim(),title=$("githubTitle").value.trim(),commit_message=$("githubCommitMessage").value.trim(),content=$("githubContent").value;
    if(!path||!title||!commit_message||!content){$("githubOperatorStatus").textContent="Complete all fields before submitting.";return;}
    $("proposeGitHubBtn").disabled=true;$("githubOperatorStatus").textContent="Submitting a proposal for owner approval…";
    try{
      const result=await api("/api/v1/github-operator/requests",{method:"POST",body:JSON.stringify({operation:"create_file",path,title,commit_message,content,base_ref:"main"})});
      $("githubPath").value="";$("githubTitle").value="";$("githubCommitMessage").value="";$("githubContent").value="";
      $("githubOperatorStatus").textContent="Proposal "+result.id.slice(0,8)+" saved. Nothing is written until you approve it.";
      await refreshGitHubRequests();
    }catch(error){$("githubOperatorStatus").textContent="Proposal failed: "+error.message;}
    finally{$("proposeGitHubBtn").disabled=!state.connected;}
  });
  $("refreshGitHubBtn").addEventListener("click",refreshGitHubRequests);
  $("createAgentRunBtn").addEventListener("click",async()=>{
    const goal=$("agentGoal").value.trim();if(!goal)return;
    $("createAgentRunBtn").disabled=true;$("agentRunStatus").textContent="OMNEX AI is planning specialist assignments…";
    try{const result=await api("/api/v1/agent-runs",{method:"POST",body:JSON.stringify({goal,autonomy_mode:$("autonomyMode").value})});$("agentGoal").value="";$("agentRunStatus").textContent="Plan saved. "+result.jobs.length+" specialist jobs created; check approvals and review queue.";await refreshAgents();}
    catch(error){$("agentRunStatus").textContent=error.message;}
    finally{$("createAgentRunBtn").disabled=!state.connected;}
  });
  $("refreshAgentsBtn").addEventListener("click",refreshAgents);

  window.setInterval(refreshTasks, 5000);
  window.setInterval(refreshAgents, 10000);
  window.setInterval(refreshGitHubRequests, 10000);
  $("runBtn").addEventListener("click", async () => {
    const text = $("taskInput").value.trim();
    if (!text) { message.textContent = "Enter a task first."; return; }
    if (!/^open\s+https:\/\/\S+$/i.test(text)) { message.textContent = "Unsupported task. Use: open https://approved-host/path"; return; }
    $("runBtn").disabled = true;
    try {
      const result = await api("/api/v1/tasks", { method: "POST", body: JSON.stringify({ text, mode: "dry-run" }) });
      if (!result || !result.task_id) throw new Error("Gateway did not return a task_id.");
      $("taskInput").value = "";
      message.textContent = "Dry-run task submitted. Waiting for gateway updates.";
      await refreshTasks();
    } catch (error) { message.textContent = error.message; }
    finally { $("runBtn").disabled = !state.connected; }
  });
  const renderChat = () => {
    const root = $("chatMessages");
    root.replaceChildren();
    if (!state.chatHistory.length) {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = "Your private OMNEX conversation will appear here.";
      root.append(p);
      return;
    }
    state.chatHistory.forEach(item => {
      const row = document.createElement("div");
      row.className = "chat-message " + item.role;
      const label = document.createElement("small");
      label.textContent = item.role === "user" ? "YOU" : "OMNEX";
      const content = document.createElement("p");
      content.textContent = item.content;
      row.append(label, content);
      root.append(row);
    });
    root.scrollTop = root.scrollHeight;
  };
  $("sendChatBtn").addEventListener("click", async () => {
    const content = $("chatInput").value.trim();
    if (!content || !state.connected || !state.brainReady || state.chatSending) return;
    state.chatHistory.push({ role: "user", content });
    state.chatHistory = state.chatHistory.slice(-10);
    $("chatInput").value = "";
    state.chatSending = true;
    $("sendChatBtn").disabled = true;
    renderChat();
    try {
      const result = await api("/api/v1/chat", {
        method: "POST",
        body: JSON.stringify({ messages: state.chatHistory, routing_mode: $("aiRoutingMode").value })
      });
      if (!result || typeof result.reply !== "string") throw new Error("OMNEX returned an empty reply.");
      state.chatHistory.push({ role: "assistant", content: result.reply });
      $("brainStatus").textContent = "Routed to " + (result.model || "Workers AI") + " · " + (result.routing_mode || "balanced") + (result.fallback_used ? " · fallback used" : "");
      state.chatHistory = state.chatHistory.slice(-10);
      renderChat();
      speakReply(result.reply);
    } catch (error) {
      const notice = document.createElement("p");
      notice.className = "hint";
      notice.textContent = error.message;
      $("chatMessages").append(notice);
    } finally {
      state.chatSending = false;
      $("sendChatBtn").disabled = !state.connected || !state.brainReady;
    }
  });
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SpeechRecognition) {
    $("voiceInputBtn").disabled = true;
    $("voiceInputBtn").addEventListener("click", () => {
      if (!state.connected || !state.brainReady) return;
      if (state.recognition) { try { state.recognition.stop(); } catch (_) {} }
      const recognition = new SpeechRecognition();
      state.recognition = recognition;
      recognition.lang = "hi-IN";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onstart = () => { $("voiceInputBtn").textContent = "Listening…"; $("voiceStatus").textContent = "Listening. Speak now."; };
      recognition.onresult = event => {
        const transcript = event.results?.[0]?.[0]?.transcript || "";
        if (transcript) $("chatInput").value = ($("chatInput").value.trim() + " " + transcript).trim();
        $("voiceStatus").textContent = transcript ? "Voice captured. Review the text, then tap Send message." : "No speech was captured.";
      };
      recognition.onerror = event => { $("voiceStatus").textContent = "Voice input error: " + (event.error || "unknown"); };
      recognition.onend = () => { $("voiceInputBtn").textContent = "Tap to speak"; state.recognition = null; };
      try { recognition.start(); } catch (error) { $("voiceStatus").textContent = "Could not start microphone: " + error.message; }
    });
  } else {
    $("voiceInputBtn").textContent = "Use keyboard mic";
    $("voiceStatus").textContent = "Speech recognition is unavailable in this browser. Tap the microphone on the iPhone keyboard to dictate into the message box.";
  }
  $("voiceOutputBtn").addEventListener("click", () => {
    if (!("speechSynthesis" in window)) return;
    state.voiceOutputEnabled = !state.voiceOutputEnabled;
    $("voiceOutputBtn").textContent = "Voice replies: " + (state.voiceOutputEnabled ? "ON" : "OFF");
    $("voiceOutputBtn").setAttribute("aria-pressed", String(state.voiceOutputEnabled));
    if (!state.voiceOutputEnabled) window.speechSynthesis.cancel();
    $("voiceStatus").textContent = state.voiceOutputEnabled ? "Spoken replies enabled on this device." : "Spoken replies disabled.";
  });
  const speakReply = text => {
    if (!state.voiceOutputEnabled || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 1800));
    utterance.lang = "hi-IN"; utterance.rate = 1;
    window.speechSynthesis.speak(utterance);
  };
  $("chatInput").addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("sendChatBtn").click();
    }
  });

  $("stopBtn").addEventListener("click", async () => {
    if (!state.connected || !window.confirm("Stop the active OMNEX task?")) return;
    $("stopBtn").disabled = true;
    try { await api("/api/v1/stop", { method: "POST", body: "{}" }); message.textContent = "Stop request accepted by gateway."; }
    catch (error) { message.textContent = error.message; }
    finally { $("stopBtn").disabled = !state.connected; }
  });

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) {
    $("installPanel").classList.add("installed");
    $("installTitle").textContent = "OMNEX is installed";
    $("installHelp").textContent = "Open OMNEX from your home screen for the standalone app experience.";
    $("iosInstallHelp").hidden = true;
  } else if (isIOS) {
    $("iosInstallHelp").open = true;
    $("installHelp").textContent = "On iPhone, install from Safari using the Share menu. Other iOS browsers may not offer Add to Home Screen.";
    $("installStatus").textContent = "Tip: use Safari, not an in-app browser.";
  } else {
    $("installHelp").textContent = "Install OMNEX on a supported browser for a standalone app experience.";
    $("iosInstallHelp").hidden = true;
  }
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    state.installPrompt = event;
    $("installBtn").hidden = false;
  });
  $("installBtn").addEventListener("click", async () => {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    const choice = await state.installPrompt.userChoice;
    $("installStatus").textContent = choice.outcome === "accepted" ? "Install started." : "Install dismissed.";
    state.installPrompt = null;
    $("installBtn").hidden = true;
  });
  window.addEventListener("appinstalled", () => {
    $("installPanel").classList.add("installed");
    $("installTitle").textContent = "OMNEX is installed";
    $("installHelp").textContent = "Open OMNEX from your home screen.";
    $("installBtn").hidden = true;
    $("iosInstallHelp").hidden = true;
  });

  if ("serviceWorker" in navigator) window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {
    $("installStatus").textContent = "Offline app caching could not be enabled in this browser.";
  }));
  setConnected(false, "No gateway configured. Nothing is being sent.");
})();