(() => {
  // extension/src/bridge.ts
  var TOKEN_KEY = "autoapply_auth_token";
  function readToken() {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }
  function pushToken() {
    const token = readToken();
    if (!token) return;
    chrome.runtime.sendMessage({ type: "CAPTURE_TOKEN", token, origin: location.origin }).catch(() => {
    });
  }
  pushToken();
  window.addEventListener("storage", (event) => {
    if (event.key === TOKEN_KEY) pushToken();
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "REQUEST_TOKEN") {
      const token = readToken();
      if (token) pushToken();
      sendResponse({ token });
    }
    return false;
  });
})();
