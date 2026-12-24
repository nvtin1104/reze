export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

/** The request itself is wrong (bad date, unknown wallet…): the message is for the user, the API answers 400. */
export class InputError extends Error {}

export const now = () => Math.floor(Date.now() / 1000);

export function safeEq(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** URL-safe random token ([A-Za-z0-9_-]), valid as a Telegram webhook secret_token. */
export function randomToken(len = 40): string {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  return [...a].map((x) => abc[x % abc.length]).join("");
}

export const safeName = (n: string) => n.replace(/[^\w.\-]/g, "_");

export const nowMs = () => Date.now();

const MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp",
  heic: "image/heic", svg: "image/svg+xml", pdf: "application/pdf", txt: "text/plain", md: "text/markdown",
  csv: "text/csv", json: "application/json", zip: "application/zip", mp3: "audio/mpeg", m4a: "audio/mp4",
  ogg: "audio/ogg", wav: "audio/wav", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** MIME type from the file extension; octet-stream when unknown. */
export function guessMime(name: string): string {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return MIME[ext] ?? "application/octet-stream";
}

/** decodeURIComponent that never throws (malformed headers fall back to the raw value). */
export function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}
