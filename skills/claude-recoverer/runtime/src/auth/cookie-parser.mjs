import { RecoveryError } from "../core/errors.mjs";

export const DEFAULT_COOKIE_INPUT_LIMIT = 256 * 1024;

function fail(code, message, status = "unsupported") {
  throw new RecoveryError(message, { status, code });
}

function validClaudeDomain(domain) {
  const normalized = String(domain ?? "")
    .replace(/^#HttpOnly_/, "")
    .replace(/^\./, "")
    .toLowerCase();
  return normalized === "claude.ai" || normalized.endsWith(".claude.ai");
}

function normalizeCookie(cookie, defaults = {}) {
  if (
    !cookie ||
    typeof cookie !== "object" ||
    typeof cookie.name !== "string" ||
    cookie.name.length === 0 ||
    typeof cookie.value !== "string"
  ) {
    fail("COOKIE_INPUT_FORMAT_INVALID", "Cookie input contains an invalid record");
  }
  const domain = String(cookie.domain ?? defaults.domain ?? "")
    .replace(/^#HttpOnly_/, "");
  if (!validClaudeDomain(domain)) {
    fail("COOKIE_FILE_DOMAIN_REJECTED", "Cookie input contains an unsupported domain");
  }
  const path = String(cookie.path ?? defaults.path ?? "/");
  for (const value of [cookie.name, cookie.value, domain, path]) {
    if (/[\u0000-\u001f\u007f]/.test(value)) {
      fail("COOKIE_INPUT_CONTROL_CHARACTER", "Cookie input contains control characters");
    }
  }
  return {
    name: cookie.name,
    value: cookie.value,
    domain,
    path,
    secure: cookie.secure === undefined ? true : Boolean(cookie.secure),
  };
}

function rejectDuplicates(cookies, key) {
  const seen = new Set();
  for (const cookie of cookies) {
    const identity = key(cookie);
    if (seen.has(identity)) {
      fail("COOKIE_INPUT_DUPLICATE", "Cookie input contains duplicate records");
    }
    seen.add(identity);
  }
  return cookies;
}

function parseJson(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new RecoveryError("Cookie JSON is invalid", {
      status: "unsupported",
      code: "COOKIE_INPUT_FORMAT_INVALID",
      cause: error,
    });
  }
  const rows = Array.isArray(value) ? value : value?.cookies;
  if (!Array.isArray(rows)) {
    fail("COOKIE_INPUT_FORMAT_INVALID", "Cookie JSON must contain an array");
  }
  return rejectDuplicates(
    rows.map((cookie) => normalizeCookie(cookie)),
    (cookie) => `${cookie.domain.toLowerCase()}\0${cookie.path}\0${cookie.name}`,
  );
}

function parseNetscape(text) {
  const cookies = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || (line.startsWith("#") && !line.startsWith("#HttpOnly_"))) continue;
    const fields = rawLine.split("\t");
    if (fields.length < 7) {
      fail("COOKIE_INPUT_FORMAT_INVALID", "Netscape Cookie input is invalid");
    }
    cookies.push(normalizeCookie({
      domain: fields[0],
      path: fields[2],
      secure: fields[3]?.toUpperCase() === "TRUE",
      name: fields[5],
      value: fields.slice(6).join("\t"),
    }));
  }
  return rejectDuplicates(
    cookies,
    (cookie) => `${cookie.domain.toLowerCase()}\0${cookie.path}\0${cookie.name}`,
  );
}

function parseHeaderString(text) {
  if (/^\s*set-cookie\s*:/im.test(text)) {
    fail("COOKIE_INPUT_SET_COOKIE_REJECTED", "Set-Cookie input is not supported");
  }
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S+\s+HTTP\/\d/i.test(text)) {
    fail("COOKIE_INPUT_HTTP_REQUEST_REJECTED", "Complete HTTP requests are not supported");
  }
  const normalized = text.replace(/^\s*cookie\s*:\s*/i, "").trim();
  const rows = normalized.split(";").map((item) => item.trim()).filter(Boolean);
  if (rows.length === 0) fail("COOKIE_INPUT_EMPTY", "Cookie input is empty", "needsInput");
  const cookies = rows.map((row) => {
    const separator = row.indexOf("=");
    if (separator <= 0) {
      fail("COOKIE_INPUT_FORMAT_INVALID", "Cookie header input is invalid");
    }
    return normalizeCookie({
      name: row.slice(0, separator).trim(),
      value: row.slice(separator + 1).trim(),
      domain: "claude.ai",
      path: "/",
      secure: true,
    });
  });
  return rejectDuplicates(cookies, (cookie) => cookie.name);
}

export function parseCookieText(input, options = {}) {
  const bytes = Buffer.byteLength(String(input ?? ""), "utf8");
  const maxBytes = options.maxBytes ?? DEFAULT_COOKIE_INPUT_LIMIT;
  if (bytes > maxBytes) {
    fail("COOKIE_INPUT_TOO_LARGE", "Cookie input exceeds the size limit");
  }
  const text = String(input ?? "");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    fail("COOKIE_INPUT_CONTROL_CHARACTER", "Cookie input contains control characters");
  }
  const trimmed = text.trim();
  if (!trimmed) fail("COOKIE_INPUT_EMPTY", "Cookie input is empty", "needsInput");
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return parseJson(trimmed);
  if (/^#(?:\s*)Netscape HTTP Cookie File/i.test(trimmed) || trimmed.includes("\t")) {
    return parseNetscape(text);
  }
  return parseHeaderString(trimmed);
}

export { validClaudeDomain };
