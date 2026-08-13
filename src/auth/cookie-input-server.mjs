import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { parseCookieText, DEFAULT_COOKIE_INPUT_LIMIT } from "./cookie-parser.mjs";
import { RecoveryError, safeErrorResult } from "../core/errors.mjs";

const SECURITY_HEADERS = Object.freeze({
  "Content-Security-Policy": "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
});

function page(candidates = []) {
  const options = ["<option value=\"\">Automatic modern Chromium User-Agent</option>"]
    .concat(candidates.map((candidate) => `<option value="${escapeHtml(candidate.id)}">${escapeHtml(candidate.name)} ${escapeHtml(candidate.version)}</option>`))
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>ClaudeRecoverer credential input</title><style>
:root{color-scheme:dark;font:16px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,sans-serif;color:#e2e8f0;background:#07101e}*{box-sizing:border-box}body{min-height:100vh;margin:0;padding:32px 18px;display:grid;place-items:center;background:radial-gradient(circle at 15% 5%,#172554 0,transparent 38%),radial-gradient(circle at 90% 90%,#312e81 0,transparent 34%),#07101e}.card{width:min(720px,100%);padding:30px;border:1px solid #334155;border-radius:24px;background:rgba(15,23,42,.92);box-shadow:0 28px 80px #02061799}.brand{display:flex;align-items:center;gap:14px;margin-bottom:24px}.logo{width:48px;height:48px;flex:none}.brand strong{display:block;font-size:1.25rem;letter-spacing:-.02em}.brand span,.intro,.hint{color:#94a3b8}.intro{margin:0 0 24px}.field{display:block;margin-top:18px;font-size:.875rem;font-weight:650;color:#cbd5e1}select,textarea{width:100%;margin-top:8px;border:1px solid #475569;border-radius:12px;color:#f8fafc;background:#0b1220;outline:none;transition:.16s border-color,.16s box-shadow}select{padding:11px 12px}textarea{min-height:210px;padding:14px;resize:vertical;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}select:focus,textarea:focus{border-color:#67e8f9;box-shadow:0 0 0 3px #22d3ee24}.hint{display:block;margin-top:7px;font-size:.78rem;font-weight:400}.actions{display:flex;align-items:center;gap:14px;margin-top:20px}button{border:0;border-radius:12px;padding:11px 18px;font-weight:750;color:#082f49;background:linear-gradient(135deg,#67e8f9,#a78bfa);cursor:pointer}button:hover{filter:brightness(1.08)}button:disabled{cursor:wait;opacity:.65}.status{min-height:24px;margin:0;font-size:.875rem;color:#94a3b8}.status.success{color:#86efac}.status.error{color:#fda4af}.footer{display:flex;justify-content:space-between;gap:16px;align-items:center;margin-top:22px;padding-top:18px;border-top:1px solid #273449;color:#94a3b8;font-size:.78rem}.privacy{display:flex;gap:8px;align-items:center}.privacy b{color:#67e8f9}.browsers{display:flex;gap:9px;align-items:center}.browser-icon{width:21px;height:21px}.browser-icon path,.browser-icon circle{vector-effect:non-scaling-stroke}@media(max-width:580px){body{padding:14px}.card{padding:22px;border-radius:18px}.actions,.footer{align-items:stretch;flex-direction:column}button{width:100%}}
</style></head><body><main class="card"><header class="brand">
<svg class="logo" viewBox="0 0 52 52" role="img" aria-label="ClaudeRecoverer"><defs><linearGradient id="brand-accent" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#67e8f9"/><stop offset="1" stop-color="#a78bfa"/></linearGradient></defs><rect width="52" height="52" rx="15" fill="url(#brand-accent)"/><path d="M15 19h22v18H15zM18 16h16l4 5H14z" fill="#0f172a" opacity=".9"/><path d="M21 28h10m-5-5v10" stroke="#a5f3fc" stroke-width="3" stroke-linecap="round"/></svg>
<div><strong>ClaudeRecoverer</strong><span>Secure local credential input</span></div></header>
<p class="intro">Paste a Claude Cookie header, Cookies Editor header string, Netscape jar, or supported JSON. The value stays in this local process.</p>
<label class="field" for="ua">User-Agent<select id="ua">${options}</select></label>
<label class="field" for="cookies">Claude Cookie data<textarea id="cookies" autocomplete="off" spellcheck="false" placeholder="Paste locally here…" aria-describedby="cookie-hint"></textarea><span class="hint" id="cookie-hint">Nothing entered here is written to logs or included in a recovery package.</span></label>
<div class="actions"><button id="submit" type="button">Verify securely</button><p class="status" id="status" role="status" aria-live="polite"></p></div>
<footer class="footer"><div class="privacy"><b>Local only</b><span>127.0.0.1 · one-time token · expires automatically</span></div><div class="browsers" aria-label="This local page works in Chrome, Edge, and Safari">
<svg class="browser-icon" viewBox="0 0 24 24" role="img" aria-label="Chrome"><path d="M12 12 5.2 3.8A10 10 0 0 1 21.3 8H12Z" fill="#ef4444"/><path d="m12 12 9.3-4A10 10 0 0 1 9.8 21.8Z" fill="#facc15"/><path d="M12 12 9.8 21.8A10 10 0 0 1 5.2 3.8Z" fill="#22c55e"/><circle cx="12" cy="12" r="4.2" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.2"/></svg>
<svg class="browser-icon" viewBox="0 0 24 24" role="img" aria-label="Edge"><defs><linearGradient id="edge-mark" x1="3" y1="2" x2="20" y2="22"><stop stop-color="#22d3ee"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs><path d="M21 15.2c-1.2 4.1-4.7 6.8-9.2 6.8C6.4 22 2 18.1 2 12.8 2 7 6.5 2 12.6 2c4.6 0 8 2.8 9 6.8-2.1-2-5.4-3.4-8.8-2.2-2.4.8-3.8 2.5-4.2 4.1 2.4-1.8 6.8-2.3 9.3-.6 1.8 1.2 2.8 3 3.1 5.1Z" fill="url(#edge-mark)"/><path d="M8.5 10.7c-.5 2.1.7 4.8 3.9 5.3 3.2.5 5.9-.3 8.6-.8-1.4 4.3-5.4 6.8-9.6 6.5-4.6-.3-7.7-3.5-7.8-7.3 0-2.4 1.3-4.7 3.5-5.8Z" fill="#10b981"/></svg>
<svg class="browser-icon" viewBox="0 0 24 24" role="img" aria-label="Safari"><circle cx="12" cy="12" r="10" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1.5"/><circle cx="12" cy="12" r="7.4" fill="#0ea5e9"/><path d="m13.7 9.9 3-3-2 4.1-4.4 3.1-3 3 2-4.1Z" fill="#f8fafc"/><path d="m13.7 9.9-3.4 4.2 1.8-4.9Z" fill="#ef4444"/><circle cx="12" cy="12" r="1" fill="#0f172a"/></svg>
</div></footer>
</main><script>const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);document.getElementById('submit').onclick=async()=>{const box=document.getElementById('cookies'),status=document.getElementById('status'),ua=document.getElementById('ua'),button=document.getElementById('submit');button.disabled=true;status.className='status';status.textContent='Verifying…';try{const response=await fetch('/submit',{method:'POST',headers:{'Content-Type':'application/json','X-Claude-Recoverer-Token':token},body:JSON.stringify({cookies:box.value,userAgentBrowser:ua.value||null})});const value=await response.json();status.textContent=value.ok?'Verified. You may close this page.':value.message;status.classList.add(value.ok?'success':'error');if(value.ok){box.value='';button.textContent='Verified'}else button.disabled=false}catch{status.textContent='Local submission failed.';status.classList.add('error');button.disabled=false}}</script></body></html>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function send(response, status, headers, body) {
  response.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  response.end(body);
}

export async function startCookieInputServer(options = {}) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest();
  const timeoutMs = options.timeoutMs ?? 600000;
  const bodyLimit = options.bodyLimit ?? DEFAULT_COOKIE_INPUT_LIMIT;
  let consumed = false;
  let settled = false;
  let settle;
  const submission = new Promise((accept, reject) => { settle = { accept, reject }; });
  const server = createServer((request, response) => {
    const address = server.address();
    const expectedHost = `127.0.0.1:${address.port}`;
    const origin = `http://${expectedHost}`;
    if (request.headers.host !== expectedHost) {
      send(response, 400, { "Content-Type": "application/json" }, JSON.stringify({ ok: false, code: "COOKIE_INPUT_HOST_REJECTED", message: "Invalid local host" }));
      return;
    }
    if (request.method === "GET" && request.url === "/") {
      send(response, 200, { "Content-Type": "text/html; charset=utf-8" }, page(options.userAgentCandidates));
      return;
    }
    if (request.method !== "POST" || request.url !== "/submit") {
      send(response, 405, { "Content-Type": "application/json" }, JSON.stringify({ ok: false, code: "COOKIE_INPUT_METHOD_REJECTED", message: "POST required" }));
      return;
    }
    const portlessLoopbackOrigin = request.headers.origin === "http://127.0.0.1";
    if (request.headers.origin !== origin && !portlessLoopbackOrigin) {
      let code = "COOKIE_INPUT_ORIGIN_MISSING";
      let message = "Local Origin header is missing";
      if (request.headers.origin === "null") {
        code = "COOKIE_INPUT_ORIGIN_OPAQUE";
        message = "Browser sent an opaque Local Origin";
      } else if (request.headers.origin) {
        code = "COOKIE_INPUT_ORIGIN_MISMATCH";
        try {
          const actual = new URL(request.headers.origin);
          const differences = [];
          if (actual.protocol !== "http:") differences.push("protocol");
          if (actual.hostname !== "127.0.0.1") differences.push("host");
          if (actual.port !== String(address.port)) differences.push(`port ${actual.port || "default"} -> ${address.port}`);
          message = `Local Origin mismatch (${differences.join(", ") || "format"})`;
        } catch {
          message = "Local Origin has an invalid format";
        }
      }
      send(response, 403, { "Content-Type": "application/json" }, JSON.stringify({ ok: false, code, message }));
      return;
    }
    const supplied = Buffer.from(String(request.headers["x-claude-recoverer-token"] ?? ""));
    const suppliedHash = createHash("sha256").update(supplied).digest();
    if (suppliedHash.length !== tokenHash.length || !cryptoTimingEqual(suppliedHash, tokenHash)) {
      send(response, 403, { "Content-Type": "application/json" }, JSON.stringify({ ok: false, code: "COOKIE_INPUT_TOKEN_REJECTED", message: "Invalid one-time token" }));
      return;
    }
    if (consumed) {
      send(response, 409, { "Content-Type": "application/json" }, JSON.stringify({ ok: false, code: "COOKIE_INPUT_TOKEN_CONSUMED", message: "One-time token already used" }));
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = Number(request.headers["content-length"] ?? 0) > bodyLimit;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > bodyLimit) tooLarge = true;
      if (!tooLarge) chunks.push(chunk);
    });
    request.on("end", async () => {
      try {
        if (tooLarge) {
          throw new RecoveryError("Cookie input exceeds the size limit", {
            status: "unsupported",
            code: "COOKIE_INPUT_TOO_LARGE",
          });
        }
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const cookies = parseCookieText(value.cookies, { maxBytes: bodyLimit });
        const verification = await options.verify(cookies, value);
        consumed = true;
        send(response, 200, { "Content-Type": "application/json" }, JSON.stringify({ ok: true }));
        if (!settled) {
          settled = true;
          settle.accept({ cookies, selection: value, verification });
        }
        setTimeout(() => void closeServer(), 100).unref?.();
      } catch (error) {
        const safe = safeErrorResult(error);
        send(response, 400, { "Content-Type": "application/json" }, JSON.stringify({ ok: false, code: safe.code, message: safe.message }));
      }
    });
  });
  let closePromise = null;
  function closeServer() {
    if (closePromise) return closePromise;
    closePromise = new Promise((accept) => {
      if (!server.listening) {
        server.closeAllConnections?.();
        accept();
        return;
      }
      let forceTimer;
      server.close(() => {
        clearTimeout(forceTimer);
        accept();
      });
      server.closeIdleConnections?.();
      forceTimer = setTimeout(() => server.closeAllConnections?.(), 250);
      forceTimer.unref?.();
    });
    return closePromise;
  }
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const port = server.address().port;
  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      settle.reject(new RecoveryError("Cookie input timed out", {
        status: "needsInput",
        code: "COOKIE_INPUT_TIMEOUT",
      }));
    }
    void closeServer();
  }, timeoutMs);
  timer.unref?.();
  submission.finally(() => clearTimeout(timer)).catch(() => {});
  return {
    host: "127.0.0.1",
    port,
    url: `http://127.0.0.1:${port}/#${token}`,
    submission,
    close: closeServer,
  };
}

function cryptoTimingEqual(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

export { SECURITY_HEADERS };
