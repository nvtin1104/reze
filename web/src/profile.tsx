import { useEffect, useState } from "preact/hooks";
import { api, token } from "./api";

// Owner + bot names and avatars from Telegram, loaded once per page load and shared by every component.

export type TgProfile = { id: string; name: string; username: string; has_avatar: boolean };
export type Profiles = { user: (TgProfile & { avatar?: string }) | null; bot: (TgProfile & { avatar?: string }) | null };

let cache: Promise<Profiles> | null = null;
const subs = new Set<(p: Profiles) => void>();

async function avatarUrl(who: "user" | "bot"): Promise<string | undefined> {
  const res = await fetch(`/api/profile/avatar/${who}`, { headers: { authorization: `Bearer ${token.get()}` } });
  return res.ok ? URL.createObjectURL(await res.blob()) : undefined;
}

async function load(): Promise<Profiles> {
  const p = await api<Profiles>("/api/profile");
  const [ua, ba] = await Promise.all([
    p.user?.has_avatar ? avatarUrl("user").catch(() => undefined) : undefined,
    p.bot?.has_avatar ? avatarUrl("bot").catch(() => undefined) : undefined,
  ]);
  return { user: p.user && { ...p.user, avatar: ua }, bot: p.bot && { ...p.bot, avatar: ba } };
}

/** Forget the cached profiles (e.g. after logout or after changing the Telegram photo). */
export function reloadProfiles() {
  cache = load().catch(() => ({ user: null, bot: null }));
  cache.then((p) => subs.forEach((f) => f(p)));
}

export function useProfiles(): Profiles | null {
  const [p, setP] = useState<Profiles | null>(null);
  useEffect(() => {
    if (!cache) cache = load().catch(() => ({ user: null, bot: null }));
    let live = true;
    cache.then((v) => { if (live) setP(v); });
    subs.add(setP);
    return () => { live = false; subs.delete(setP); };
  }, []);
  return p;
}

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(-2).map((w) => w[0]).join("").toUpperCase() || "?";

/** Round avatar: the Telegram photo, or the initials of the name when there is none. */
export function Avatar({ src, name, size = 32 }: { src?: string; name: string; size?: number }) {
  return src
    ? <img class="av" src={src} alt="" width={size} height={size} style={`width:${size}px;height:${size}px`} />
    : <span class="av av-txt" style={`width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px`} aria-hidden="true">{initials(name)}</span>;
}
