import { useEffect, useRef, useState } from "preact/hooks";

const KEY = "reze_tok";
export const token = {
  get: () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } },
  set: (v: string) => { try { localStorage.setItem(KEY, v); } catch {} },
  clear: () => { try { localStorage.removeItem(KEY); } catch {} },
};

export class ApiError extends Error {
  constructor(msg: string, public status: number) { super(msg); }
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const t = token.get();
  if (t) headers.set("authorization", `Bearer ${t}`);
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(init.json);
  }
  const res = await fetch(path, { ...init, headers });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && token.get()) window.dispatchEvent(new Event("reze-unauth"));
    throw new ApiError(data?.error ?? `Lỗi ${res.status}`, res.status);
  }
  return data as T;
}

/** Fetch an authenticated file and return an object URL. */
export async function fileUrl(id: number, inline = true): Promise<string> {
  const res = await fetch(`/api/files/${id}${inline ? "?inline=1" : ""}`, { headers: { authorization: `Bearer ${token.get()}` } });
  if (!res.ok) throw new Error("Không tải được tệp");
  return URL.createObjectURL(await res.blob());
}

/** Download a picture only when its placeholder (the returned ref) is about to be seen. */
export function useFileUrl(id: number) {
  const box = useRef<any>(null);
  const [src, setSrc] = useState("");
  useEffect(() => {
    let url = "", gone = false;
    const get = () => fileUrl(id).then((u) => { if (gone) URL.revokeObjectURL(u); else { url = u; setSrc(u); } }).catch(() => {});
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); get(); } }, { rootMargin: "300px" });
    if (box.current) io.observe(box.current); else get();
    return () => { gone = true; io.disconnect(); if (url) URL.revokeObjectURL(url); setSrc(""); };
  }, [id]);
  return [box, src] as const;
}

export async function openFile(id: number, name: string) {
  const u = await fileUrl(id, false);
  const a = document.createElement("a");
  a.href = u; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(u), 10000);
}

export async function uploadFile(file: File, opts: { toTelegram?: boolean } = {}): Promise<{ id: number; file: { id: number; name: string; mime: string; size: number } }> {
  return api(`/api/files?silent=1${opts.toTelegram ? "" : "&tg=0"}`, {
    method: "POST",
    headers: { "x-filename": encodeURIComponent(file.name), "x-source": "web", "content-type": file.type || "application/octet-stream" },
    body: file,
  });
}

export function useHash(): [string, (h: string) => void] {
  const [h, setH] = useState(location.hash.slice(1));
  useEffect(() => {
    const f = () => setH(location.hash.slice(1));
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  return [h, (v) => { location.hash = v; }];
}

// ----- time helpers: the owner's timezone offset (hours) comes from settings -----
const pad = (n: number) => String(n).padStart(2, "0");
export const fmtTs = (ts: number, off: number) => {
  const d = new Date((ts + off * 3600) * 1000);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
export const tsToInput = (ts: number | null, off: number) => {
  if (!ts) return "";
  const d = new Date((ts + off * 3600) * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
export const inputToTs = (v: string, off: number): number | null => {
  const m = v.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000 - off * 3600 : null;
};
export const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
