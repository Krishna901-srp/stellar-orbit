// Talks to Warden. In the browser (npm start) that is the local server, and the
// session token comes from the link printed at startup (#t=…), is kept in
// sessionStorage, and sent as a header. In the desktop app the page is served by
// the app itself (warden://app), which only its own window can reach: no token.
const KEY = "warden-token";
export const DESKTOP = location.protocol === "warden:";

export function takeTokenFromUrl() {
  if (DESKTOP) return true;
  const m = location.hash.match(/^#t=([A-Za-z0-9_-]{20,})(?:&p=([a-z/0-9%#-]*))?/i);
  if (m) {
    sessionStorage.setItem(KEY, m[1]);
    history.replaceState(null, "", `#/${m[2] ?? ""}`);
  }
  return Boolean(sessionStorage.getItem(KEY));
}

export class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: {
      ...(DESKTOP ? {} : { Authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ""}` }),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`, data);
  return data;
}

export const get = (path) => call("GET", path);
export const post = (path, body = {}) => call("POST", path, body);

/** Download a file from the API (the token goes in a header, so a plain link won't do).
 *  Returns the file name the server chose. */
export async function download(path) {
  const res = await fetch(path, { headers: DESKTOP ? {} : { Authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ""}` } });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`, data);
  }
  const name = (res.headers.get("Content-Disposition") ?? "").match(/filename="([^"]+)"/)?.[1] ?? "warden-download";
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}
