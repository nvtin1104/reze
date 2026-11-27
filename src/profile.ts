import { botToken, Ctx, ownerId } from "./config";
import { tg } from "./telegram";

// Names and avatars of the owner and the bot, read live from Telegram.

export type TgProfile = { id: string; name: string; username: string; has_avatar: boolean };

const fullName = (r: any) => [r?.first_name, r?.last_name].filter(Boolean).join(" ").trim();

async function hasPhoto(c: Ctx, userId: string): Promise<boolean> {
  const r = await tg(c, "getUserProfilePhotos", undefined, { user_id: Number(userId), limit: 1 }).catch(() => null);
  return Boolean(r?.ok && r.result?.total_count > 0);
}

export async function profiles(c: Ctx): Promise<{ user: TgProfile | null; bot: TgProfile | null }> {
  const owner = ownerId(c);
  const [chat, me] = await Promise.all([
    /^\d{5,}$/.test(owner) ? tg(c, "getChat", undefined, { chat_id: owner }).catch(() => null) : null,
    tg(c, "getMe").catch(() => null),
  ]);
  const user = chat?.ok
    ? { id: owner, name: fullName(chat.result), username: chat.result.username ?? "", has_avatar: Boolean(chat.result.photo) }
    : null;
  const bot = me?.ok
    ? { id: String(me.result.id), name: fullName(me.result), username: me.result.username ?? "", has_avatar: await hasPhoto(c, String(me.result.id)) }
    : null;
  return { user, bot };
}

/** The profile photo of the owner ("user") or the bot ("bot"), as an image response; null if there is none. */
export async function avatar(c: Ctx, who: "user" | "bot"): Promise<Response | null> {
  let id = "";
  if (who === "user") id = ownerId(c);
  else {
    const me = await tg(c, "getMe").catch(() => null);
    id = me?.ok ? String(me.result.id) : "";
  }
  if (!/^\d+$/.test(id)) return null;
  const photos = await tg(c, "getUserProfilePhotos", undefined, { user_id: Number(id), limit: 1 }).catch(() => null);
  const sizes: { file_id: string; width: number }[] = photos?.ok ? photos.result?.photos?.[0] ?? [] : [];
  if (!sizes.length) return null;
  // Smallest size that is still sharp at 2x for a ~40px avatar.
  const pick = sizes.find((s) => s.width >= 160) ?? sizes[sizes.length - 1];
  const info = await tg(c, "getFile", undefined, { file_id: pick.file_id });
  if (!info.ok || !info.result?.file_path) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${botToken(c)}/${info.result.file_path}`);
  if (!res.ok || !res.body) return null;
  return new Response(res.body, {
    // Telegram profile photos are JPEG; the file host sends octet-stream.
    headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" },
  });
}
