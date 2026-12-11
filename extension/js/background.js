(() => {
  // extension/src/shared.ts
  var DEFAULT_BASE_URL = "https://www.applymatica.com";

  // extension/src/background.ts
  async function getState() {
    const stored = await chrome.storage.local.get(["baseUrl", "token", "connectedAt"]);
    return {
      baseUrl: typeof stored.baseUrl === "string" && stored.baseUrl ? stored.baseUrl : DEFAULT_BASE_URL,
      token: typeof stored.token === "string" ? stored.token : void 0,
      connectedAt: typeof stored.connectedAt === "string" ? stored.connectedAt : void 0
    };
  }
  function originOf(url) {
    try {
      return new URL(url).origin;
    } catch {
      return null;
    }
  }
  var ApiError = class extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  };
  async function api(path, init) {
    const { baseUrl, token } = await getState();
    if (!token) throw new ApiError("Not connected. Open ApplyMatica and sign in first.", 401);
    let res;
    try {
      res = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...init?.headers || {}
        }
      });
    } catch {
      throw new ApiError(`Cannot reach ${baseUrl}. Check your connection and the server URL in Settings.`, 0);
    }
    if (res.status === 401) {
      await chrome.storage.local.remove(["token", "connectedAt"]);
      throw new ApiError("Your session expired. Open ApplyMatica and sign in again.", 401);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || `Request failed (${res.status}).`, res.status);
    }
    return data;
  }
  function fail(err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message, status: err instanceof ApiError ? err.status : void 0 };
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const type = message?.type;
    if (type === "CAPTURE_TOKEN") {
      (async () => {
        const { baseUrl } = await getState();
        const token = typeof message.token === "string" ? message.token : "";
        if (!token) return { ok: false, error: "No token found \u2014 sign in to ApplyMatica first." };
        if (originOf(message.origin || "") !== originOf(baseUrl)) {
          return { ok: false, error: "Token came from a different origin; ignoring." };
        }
        await chrome.storage.local.set({ token, connectedAt: (/* @__PURE__ */ new Date()).toISOString() });
        return { ok: true };
      })().then(sendResponse, (err) => sendResponse(fail(err)));
      return true;
    }
    if (type === "GET_STATUS") {
      (async () => {
        const { baseUrl, token, connectedAt } = await getState();
        return { ok: true, connected: Boolean(token), baseUrl, connectedAt };
      })().then(sendResponse, (err) => sendResponse(fail(err)));
      return true;
    }
    if (type === "SET_BASE_URL") {
      (async () => {
        const raw = String(message.baseUrl || "").trim();
        let url;
        try {
          url = new URL(raw);
        } catch {
          return { ok: false, error: "Enter a valid http(s) URL." };
        }
        if (!/^https?:$/.test(url.protocol)) return { ok: false, error: "Only http(s) URLs are supported." };
        const previous = await getState();
        const next = url.origin + (url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, ""));
        await chrome.storage.local.set({ baseUrl: next });
        if (originOf(previous.baseUrl) !== url.origin) await chrome.storage.local.remove(["token", "connectedAt"]);
        return { ok: true, baseUrl: next };
      })().then(sendResponse, (err) => sendResponse(fail(err)));
      return true;
    }
    if (type === "DISCONNECT") {
      chrome.storage.local.remove(["token", "connectedAt"]).then(
        () => sendResponse({ ok: true }),
        (err) => sendResponse(fail(err))
      );
      return true;
    }
    if (type === "SYNC_TOKEN") {
      (async () => {
        const { baseUrl } = await getState();
        const origin = originOf(baseUrl);
        const tabs = await chrome.tabs.query({ url: `${origin}/*` });
        for (const tab of tabs) {
          if (!tab.id) continue;
          try {
            const response = await chrome.tabs.sendMessage(tab.id, { type: "REQUEST_TOKEN" });
            if (response?.token) {
              await chrome.storage.local.set({ token: response.token, connectedAt: (/* @__PURE__ */ new Date()).toISOString() });
              return { ok: true, connected: true };
            }
          } catch {
          }
        }
        return { ok: true, connected: Boolean((await getState()).token) };
      })().then(sendResponse, (err) => sendResponse(fail(err)));
      return true;
    }
    if (type === "LIST_APPLICATIONS") {
      api("/api/workday/applications?status=pending_review,autofilled").then((items) => sendResponse({ ok: true, items })).catch((err) => sendResponse(fail(err)));
      return true;
    }
    if (type === "GET_PAYLOAD") {
      api(`/api/workday/extension/payload/${encodeURIComponent(String(message.applicationId || ""))}`).then((payload) => sendResponse({ ok: true, payload })).catch((err) => sendResponse(fail(err)));
      return true;
    }
    if (type === "REPORT_FILL") {
      api("/api/workday/extension/report", {
        method: "POST",
        body: JSON.stringify({
          applicationId: message.applicationId,
          filled: Number(message.filled) || 0,
          skipped: Number(message.skipped) || 0,
          url: typeof message.url === "string" ? message.url : void 0
        })
      }).then(() => sendResponse({ ok: true })).catch((err) => sendResponse(fail(err)));
      return true;
    }
    return false;
  });
  chrome.runtime.onInstalled.addListener(() => {
    chrome.action.setBadgeBackgroundColor({ color: "#4f46e5" });
    chrome.action.setBadgeText({ text: "" });
  });
})();
