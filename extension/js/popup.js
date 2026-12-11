(() => {
  // extension/src/popup.ts
  var $ = (id) => document.getElementById(id);
  var connected = false;
  var applications = [];
  var activeTab = null;
  var busy = false;
  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  function isWorkdayUrl(url) {
    if (!url) return false;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return /(^|\.)(myworkdayjobs\.com|myworkday\.com|workday\.com)$/.test(host);
    } catch {
      return false;
    }
  }
  function setStatus(text, kind = "muted") {
    const el = $("status");
    el.textContent = text;
    el.className = `status ${kind === "muted" ? "" : kind}`;
  }
  function showNotice(text, isError = false) {
    const el = $("notice");
    el.textContent = text;
    el.classList.toggle("error", isError);
    el.hidden = false;
  }
  function hideNotice() {
    $("notice").hidden = true;
  }
  function renderConnection() {
    $("disconnected").hidden = connected;
    $("connected").hidden = !connected;
    if (connected) {
      setStatus("Connected \u2014 ready to fill", "ok");
    } else {
      setStatus("Not connected", "bad");
    }
    const fill = $("fill");
    fill.disabled = !connected || busy || applications.length === 0;
  }
  function renderApplications() {
    const select = $("appSelect");
    select.innerHTML = "";
    if (!applications.length) {
      const option = document.createElement("option");
      option.textContent = "No staged applications \u2014 prepare one first";
      option.value = "";
      select.appendChild(option);
      $("appMeta").textContent = "";
      renderConnection();
      return;
    }
    for (const app of applications) {
      const option = document.createElement("option");
      option.value = app.id;
      option.textContent = `${app.company} \u2014 ${app.jobTitle}`;
      select.appendChild(option);
    }
    if (activeTab?.url) {
      try {
        const tabHost = new URL(activeTab.url).hostname;
        const match = applications.find((app) => {
          try {
            return new URL(app.portalUrl).hostname === tabHost;
          } catch {
            return false;
          }
        });
        if (match) select.value = match.id;
      } catch {
      }
    }
    updateMeta();
    renderConnection();
  }
  function updateMeta() {
    const id = $("appSelect").value;
    const app = applications.find((a) => a.id === id);
    $("appMeta").textContent = app ? `Status: ${app.status.replace(/_/g, " ")} \xB7 updated ${new Date(app.updatedAt).toLocaleDateString()}` : "";
  }
  async function loadApplications() {
    const reply = await send({ type: "LIST_APPLICATIONS" });
    if (!reply.ok) {
      if (reply.status === 401) {
        connected = false;
        renderConnection();
        showNotice(reply.error || "Session expired \u2014 reconnect.", true);
        return;
      }
      applications = [];
      renderApplications();
      showNotice(reply.error || "Could not load applications.", true);
      return;
    }
    applications = reply.items || [];
    renderApplications();
  }
  async function refreshActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab || null;
  }
  async function init() {
    const status = await send({ type: "GET_STATUS" });
    connected = Boolean(status.connected);
    if (status.baseUrl) $("baseUrl").value = status.baseUrl;
    if (!connected) {
      const sync = await send({ type: "SYNC_TOKEN" });
      if (sync.connected) connected = true;
    }
    await refreshActiveTab();
    renderConnection();
    if (connected) {
      setStatus("Connected \u2014 loading packages\u2026", "ok");
      await loadApplications();
    }
  }
  function fillHint() {
    if (isWorkdayUrl(activeTab?.url)) return "";
    return "Open the employer\u2019s Workday application tab, then click Fill. This extension only runs on Workday pages.";
  }
  async function handleFill() {
    if (busy) return;
    hideNotice();
    if (!activeTab?.id) {
      showNotice("No active tab found.", true);
      return;
    }
    if (!isWorkdayUrl(activeTab.url)) {
      showNotice(fillHint(), true);
      return;
    }
    const applicationId = $("appSelect").value;
    if (!applicationId) {
      showNotice("Pick an application package first.", true);
      return;
    }
    busy = true;
    renderConnection();
    $("fill").textContent = "Filling\u2026";
    try {
      const reply = await send({ type: "GET_PAYLOAD", applicationId });
      if (!reply.ok || !reply.payload) {
        showNotice(reply.error || "Could not load the package.", true);
        return;
      }
      const result = await chrome.tabs.sendMessage(activeTab.id, {
        type: "FILL_WORKDAY",
        payload: reply.payload,
        overwrite: $("overwrite").checked
      });
      if (!result?.ok) {
        showNotice(result?.error || "Filling failed \u2014 reload the Workday tab and try again.", true);
        return;
      }
      showNotice(
        `Filled ${result.filled} field${result.filled === 1 ? "" : "s"}${result.skipped ? `, skipped ${result.skipped}` : ""}. Check the panel on the page, correct anything, then submit yourself.`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showNotice(
        /Receiving end does not exist/i.test(message) ? "Reload the Workday tab once (the extension was just installed), then click Fill again." : message,
        true
      );
    } finally {
      busy = false;
      $("fill").textContent = "Fill this Workday page";
      renderConnection();
    }
  }
  $("connect").addEventListener("click", async () => {
    const status = await send({ type: "GET_STATUS" });
    const url = status.baseUrl || "https://www.applymatica.com";
    await chrome.tabs.create({ url });
    setStatus("Sign in there, then come back and refresh.", "muted");
  });
  $("sync").addEventListener("click", async () => {
    const reply = await send({ type: "SYNC_TOKEN" });
    if (!reply.ok) {
      showNotice(reply.error || "Could not read the session.", true);
      return;
    }
    await init();
    if (!connected) setStatus("Still not connected \u2014 is ApplyMatica open and signed in?", "bad");
  });
  $("refreshStatus").addEventListener("click", async () => {
    await init();
    hideNotice();
  });
  $("reload").addEventListener("click", async () => {
    hideNotice();
    await loadApplications();
  });
  $("appSelect").addEventListener("change", updateMeta);
  $("fill").addEventListener("click", handleFill);
  $("saveBase").addEventListener("click", async () => {
    const reply = await send({ type: "SET_BASE_URL", baseUrl: $("baseUrl").value });
    if (!reply.ok) {
      showNotice(reply.error || "Invalid URL.", true);
      return;
    }
    await init();
    showNotice(`Saved ${reply.baseUrl}. Connect to that server if needed.`);
  });
  $("disconnect").addEventListener("click", async () => {
    await send({ type: "DISCONNECT" });
    connected = false;
    applications = [];
    renderApplications();
    renderConnection();
    showNotice("Disconnected. The stored token was removed.");
  });
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.token || changes.baseUrl) init();
  });
  init().catch((err) => {
    setStatus("Extension error", "bad");
    showNotice(err instanceof Error ? err.message : String(err), true);
  });
})();
