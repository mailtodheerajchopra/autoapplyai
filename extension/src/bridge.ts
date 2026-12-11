/**
 * Bridge content script for the ApplyMatica web app itself. It hands the
 * extension the same JWT the browser already stores for the site, so the user
 * never pastes a token. It runs only on the configured app origin.
 */
const TOKEN_KEY = 'autoapply_auth_token';

function readToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

function pushToken(): void {
  const token = readToken();
  if (!token) return;
  chrome.runtime.sendMessage({ type: 'CAPTURE_TOKEN', token, origin: location.origin })
    .catch(() => { /* extension reloaded; harmless */ });
}

pushToken();

// Sign-in in another tab updates localStorage; other tabs get a storage event.
window.addEventListener('storage', (event) => {
  if (event.key === TOKEN_KEY) pushToken();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'REQUEST_TOKEN') {
    const token = readToken();
    if (token) pushToken();
    sendResponse({ token });
  }
  return false;
});
