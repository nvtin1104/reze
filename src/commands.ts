import { aiCommandReply } from "./ai/chat";
import { addMemories, deleteMemory, listMemories } from "./ai/memory";
import { aiParseNote, aiParseTodo, heuristicParseNote } from "./ai/parse";
import {
  handleExpenseInput,
  handleLifeCallback,
  handleStatsInput,
  handleTransferInput,
  handleWalletInput,
} from "./life/ai";
import { handleLoginCallback, handleLoginStart, revokeSessions } from "./login";
import { addClip, MAX_CLIP_CHARS, recentClips } from "./clips";
import { Ctx, tzOffset } from "./config";
import { createNote, getNote, listNotes } from "./notes";
import { InlineKeyboard, sendStoredFile, sendTgText, tg } from "./telegram";
import { fmtLocal, looksTimey, parseWhen } from "./timeutil";
import { createTodo, deleteTodo, listTodos, Todo, TodoFilter, updateTodo } from "./todos";
import { now } from "./utils";

export const HELP = [
  "Lệnh:",
  "/note Tiêu đề | nội dung - tạo ghi chú (gửi kèm ảnh/file hoặc reply vào ảnh để đính kèm)",
  "/todo Việc cần làm [thời gian] - vd: /todo Gọi khách mai 9h, /todo Uống thuốc 30p nữa",
  "/checknote [từ khóa | số] - xem/tìm ghi chú",
  "/checktodo [today | all | done] - danh sách việc, có nút Xong/+1h/Xóa",
  "/logout - đăng xuất mọi phiên web đã đăng nhập qua Telegram",
  "/copy nội dung - đẩy vào bảng sao chép của app PC (hoặc reply /copy vào một tin; /copy trống để xem gần đây)",
  "/remember điều cần nhớ - AI ghi nhớ lâu dài về bạn",
  "/memory - xem AI đang nhớ gì (có nút xóa) · /forget <số> - xóa một điều",
  "/spend [mô tả + số tiền] - ghi chi tiêu (để trống xem hôm nay)",
  "/wallet [ví số tiền] - xem/đối soát số dư ví · /transfer [nội dung] - nạp/rút/chuyển tiền · /stats [YYYY-MM] - thống kê chi tiêu",
  "Gửi tin nhắn thường để hỏi AI (mở đầu /ooc để nói chuyện ngoài vai). Gửi voice sẽ được chuyển thành chữ.",
].join("\n");

/** Splits "/cmd@bot args" into ["cmd", "args"]; null if not a command. */
export function parseCommand(text: string): { cmd: string; args: string } | null {
  const m = text.match(/^\/([a-zA-Z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  return m ? { cmd: m[1].toLowerCase(), args: (m[2] ?? "").trim() } : null;
}

type Extra = { fileIds: number[]; transcript?: string; describe?: () => Promise<string>; replyText?: string };

export async function handleCommand(c: Ctx, owner: string, cmd: string, args: string, x: Extra): Promise<boolean> {
  const say = (t: string, kb?: InlineKeyboard) => sendTgText(c, owner, t, "system", kb);
  const sayAi = async (fact: string, fallback: string, kb?: InlineKeyboard, maxTokens?: number) => {
    const text = await aiCommandReply(c, fact, fallback, maxTokens ? { maxTokens } : undefined);
    return sendTgText(c, owner, text, text === fallback ? "system" : "ai", kb);
  };
  switch (cmd) {
    case "start": {
      // t.me/<bot>?start=login_<id> (link / QR from the web login page)
      const lm = args.match(/^login_([A-Za-z0-9]+)$/);
      if (lm) { await handleLoginStart(c, lm[1]); return true; }
      await say(HELP);
      return true;
    }
    case "help":
      await say(HELP);
      return true;

    case "logout": {
      const n = await revokeSessions(c);
      const fallback = n
        ? `Đã đăng xuất ${n} phiên web đăng nhập qua Telegram.`
        : "Không có phiên web nào đang đăng nhập qua Telegram.";
      await sayAi(
        n
          ? `Người dùng vừa chạy /logout. Đã đăng xuất thành công ${n} phiên web đăng nhập qua Telegram.`
          : "Người dùng vừa chạy /logout nhưng hiện không có phiên web nào đang đăng nhập qua Telegram.",
        fallback,
      );
      return true;
    }

    case "note": {
      let raw = args;
      if (!raw && x.transcript) raw = x.transcript;
      let visionDesc = "";
      if (x.describe) {
        try { visionDesc = (await x.describe()).trim(); } catch (e) { console.error("vision", e); }
      }
      if (!raw && visionDesc) raw = visionDesc;
      if (!raw && !x.fileIds.length) {
        const fallback = "Dùng: /note Tiêu đề | nội dung (hoặc gửi danh sách / ảnh để AI tự sắp xếp)";
        await sayAi(
          "Người dùng gõ /note nhưng chưa nhập nội dung. Nhắc họ cách dùng ngắn gọn: /note Tiêu đề | nội dung (có thể gửi kèm ảnh/file hoặc danh sách).",
          fallback,
        );
        return true;
      }
      // If the user explicitly used "|", keep their split; otherwise let AI structure text vs checklist + color + pin.
      const parsed = raw.includes("|") ? heuristicParseNote(raw) : await aiParseNote(c, raw);
      const body = visionDesc && raw !== visionDesc
        ? [parsed.body, `[Mô tả ảnh: ${visionDesc}]`].filter(Boolean).join("\n\n")
        : parsed.body;
      const n = await createNote(c, parsed.title, body, x.fileIds, {
        kind: parsed.kind,
        color: parsed.color,
        pinned: parsed.pinned,
      });
      const filesTxt = x.fileIds.length ? ` (${x.fileIds.length} tệp)` : "";
      const kindTxt = n.kind === "checklist" ? " [danh sách kiểm]" : "";
      const pinTxt = n.pinned ? " · đã ghim" : "";
      const fallback = `Đã lưu ghi chú #${n.id}${kindTxt}: ${n.title}${filesTxt}${pinTxt}`;
      await sayAi(
        `Đã lưu ghi chú mới #${n.id}${kindTxt} với tiêu đề "${n.title}"${filesTxt}${pinTxt}. Hãy xác nhận tự nhiên, ngắn gọn và giữ đúng số #${n.id} cùng tiêu đề.`,
        fallback,
      );
      return true;
    }

    case "todo": {
      let text = args || x.transcript || "";
      if (!text) {
        const fallback = "Dùng: /todo Việc cần làm [thời gian]. Vd: /todo Gọi khách mai 9h";
        await sayAi(
          "Người dùng gõ /todo nhưng chưa ghi việc cần làm. Nhắc họ cách dùng ngắn gọn: /todo Việc cần làm [thời gian], ví dụ /todo Gọi khách mai 9h.",
          fallback,
        );
        return true;
      }
      const off = tzOffset(c);
      // "hằng ngày" / "mỗi ngày" / "thứ 2-6" / "mỗi tuần" turn the todo into a repeating one.
      let repeat = "none";
      const rep = text.match(/\s*(hằng ngày|hàng ngày|mỗi ngày|mỗi tuần|hằng tuần|hàng tuần|thứ 2\s*-\s*(?:thứ\s*)?6)\s*/i);
      if (rep) {
        text = text.replace(rep[0], " ").trim();
        repeat = /ngày/i.test(rep[1]) ? "daily" : /tuần/i.test(rep[1]) ? "weekly" : "weekdays";
      }
      let { title, when } = parseWhen(text, now(), off);
      if (when === null && looksTimey(text)) {
        try {
          const r = await aiParseTodo(c, text);
          if (r) { title = r.title; when = r.when; }
        } catch (e) { console.error("parse", e); }
      }
      if (!title) title = text;
      if (repeat === "weekly") {
        // Same weekday as the first due date (or today when there is no time).
        const d = new Date(((when ?? now()) + off * 3600) * 1000).getUTCDay();
        repeat = `weekly:${1 << ((d + 6) % 7)}`;
      }
      const t = await createTodo(c, { title, due_ts: when, repeat }, x.fileIds);
      const whenTxt = when ? fmtLocal(when, off) : "";
      const repTxt = repeat !== "none" ? " (lặp lại)" : "";
      const fallback =
        `Đã thêm việc #${t.id}: ${t.title}\n` +
        (when ? `Nhắc lúc ${whenTxt}${repeat !== "none" ? " · lặp lại" : ""}` : "Không hẹn giờ (thêm giờ như 'mai 9h' để được nhắc)");
      await sayAi(
        when
          ? `Đã thêm việc cần làm #${t.id}: "${t.title}", hẹn nhắc lúc ${whenTxt}${repTxt}. Hãy xác nhận thật tự nhiên, ngắn gọn, nêu chính xác #${t.id}, tên việc và giờ nhắc.`
          : `Đã thêm việc cần làm #${t.id}: "${t.title}", nhưng chưa có giờ nhắc. Hãy xác nhận tự nhiên, nêu chính xác #${t.id} và tên việc, đồng thời nhắc nhẹ có thể thêm thời gian như "mai 9h" nếu muốn được nhắc.`,
        fallback,
      );
      return true;
    }

    case "checknote": {
      const id = /^#?\d+$/.test(args) ? Number(args.replace("#", "")) : 0;
      if (id) {
        const n = await getNote(c, id);
        if (!n) {
          await sayAi(`Người dùng muốn xem ghi chú #${id} nhưng không tìm thấy.`, "Không có ghi chú này.");
          return true;
        }
        const detail = `#${n.id} ${n.title}\n${fmtLocal(n.updated_ts, tzOffset(c))}\n\n${n.body || "(không có nội dung)"}`;
        const intro = await aiCommandReply(
          c,
          `Người dùng vừa mở xem ghi chú #${n.id} ("${n.title}"). Chỉ viết 1 câu dẫn ngắn, tự nhiên để đưa ghi chú này ra (không cần lặp lại nội dung ghi chú vì nội dung sẽ được gắn ngay bên dưới).`,
          "",
          { maxTokens: 120 },
        );
        await sendTgText(c, owner, intro ? `${intro}\n\n${detail}` : detail, intro ? "ai" : "system");
        for (const a of n.attachments.slice(0, 5)) await sendStoredFile(c, owner, a.id).catch(() => {});
        return true;
      }
      const list = await listNotes(c, args, 10);
      if (!list.length) {
        const fallback = args ? `Không tìm thấy ghi chú nào khớp với "${args}".` : "Chưa có ghi chú nào.";
        await sayAi(
          args
            ? `Người dùng tìm ghi chú với từ khóa "${args}" nhưng không có kết quả nào.`
            : "Người dùng xem danh sách ghi chú nhưng hiện chưa có ghi chú nào.",
          fallback,
        );
        return true;
      }
      const lines = list
        .map((n) => `#${n.id} ${n.title}${n.files ? ` (${n.files} tệp)` : ""} · ${fmtLocal(n.updated_ts, tzOffset(c))}`)
        .join("\n");
      const fallback = `${args ? `Kết quả "${args}"` : "Ghi chú gần đây"}:\n${lines}\n\nXem chi tiết: /checknote <số>`;
      await sayAi(
        `Người dùng muốn xem ${args ? `ghi chú khớp với "${args}"` : "các ghi chú gần đây"}. Dưới đây là danh sách chính xác:\n${lines}\nHãy trình bày lại một cách tự nhiên, giữ nguyên đầy đủ từng dòng #id, tiêu đề và thời gian, kèm gợi ý gõ /checknote <số> để xem chi tiết.`,
        fallback,
        undefined,
        450,
      );
      return true;
    }

    case "copy":
    case "coppy":
    case "clip": {
      // Text after the command wins; otherwise the message it replies to; otherwise a voice transcript.
      const text = args || x.replyText?.trim() || x.transcript || "";
      if (!text) {
        const list = await recentClips(c, 10);
        if (!list.length) {
          const fallback = "Bảng sao chép trống.\nThêm: /copy nội dung, hoặc reply /copy vào một tin nhắn.";
          await sayAi(
            "Người dùng xem bảng sao chép nhưng hiện đang trống. Báo tự nhiên và nhắc họ có thể dùng /copy nội dung hoặc reply /copy vào một tin nhắn.",
            fallback,
          );
          return true;
        }
        const lines = list
          .map((k) => `#${k.id} ${k.text.replace(/\s+/g, " ").slice(0, 60)}${k.text.length > 60 ? "…" : ""} · ${fmtLocal(k.ts, tzOffset(c))}`)
          .join("\n");
        const fallback = `Bảng sao chép gần đây:\n${lines}\n\nThêm: /copy nội dung, hoặc reply /copy vào một tin nhắn.`;
        await sayAi(
          `Người dùng xem bảng sao chép gần đây. Danh sách chính xác:\n${lines}\nHãy đưa danh sách này một cách tự nhiên, giữ đúng các mục #id và thời gian.`,
          fallback,
          undefined,
          450,
        );
        return true;
      }
      const k = await addClip(c, text, "telegram");
      const cut = text.length > MAX_CLIP_CHARS ? ` (cắt còn ${MAX_CLIP_CHARS} ký tự)` : "";
      const fallback = k ? `Đã đưa vào bảng sao chép #${k.id}${cut}. App PC sẽ nhận trong giây lát.` : "Nội dung trống.";
      await sayAi(
        k
          ? `Đã đưa nội dung vào bảng sao chép #${k.id}${cut}. App trên máy tính sẽ nhận được trong giây lát. Hãy xác nhận tự nhiên, ngắn gọn và giữ đúng #${k.id}.`
          : "Người dùng gọi /copy nhưng nội dung trống.",
        fallback,
      );
      return true;
    }

    case "remember": {
      const text = args || x.replyText?.trim() || x.transcript || "";
      if (!text) {
        const fallback = "Dùng: /remember điều cần nhớ. Vd: /remember Tôi dị ứng hải sản";
        await sayAi(
          "Người dùng gõ /remember nhưng chưa viết điều cần nhớ. Nhắc họ cách dùng ngắn gọn: /remember điều cần nhớ.",
          fallback,
        );
        return true;
      }
      const [m] = await addMemories(c, [text], "manual");
      const fallback = m ? `Đã ghi nhớ #${m.id}: ${m.text}` : "Nội dung quá ngắn.";
      await sayAi(
        m
          ? `Đã lưu vào trí nhớ dài hạn mục #${m.id}: "${m.text}". Hãy phản hồi tự nhiên như người bạn ghi nhớ điều đó và giữ đúng số #${m.id}.`
          : "Người dùng gọi /remember nhưng nội dung quá ngắn nên chưa lưu được.",
        fallback,
      );
      return true;
    }

    case "memory": {
      const r = await renderMemories(c);
      await sayAi(
        r.keyboard.length
          ? `Người dùng muốn xem bạn đang nhớ những gì về họ. Danh sách chính xác:\n${r.text}\nHãy trả lời tự nhiên, giữ nguyên đầy đủ các mục và số #id.`
          : "Người dùng xem trí nhớ của bạn nhưng hiện chưa nhớ điều gì. Hãy trả lời tự nhiên và gợi ý có thể dùng /remember để thêm.",
        r.text,
        r.keyboard,
        450,
      );
      return true;
    }

    case "forget": {
      const id = Number(args.replace("#", ""));
      if (!id) {
        const fallback = "Dùng: /forget <số>. Xem số bằng /memory";
        await sayAi("Người dùng gõ /forget nhưng thiếu số thứ tự. Nhắc dùng /forget <số> (xem số bằng /memory).", fallback);
        return true;
      }
      const ok = await deleteMemory(c, id);
      const fallback = ok ? `Đã quên #${id}.` : "Không có điều này trong trí nhớ.";
      await sayAi(
        ok
          ? `Đã xóa mục trí nhớ #${id} theo yêu cầu người dùng. Xác nhận ngắn gọn, tự nhiên và giữ đúng #${id}.`
          : `Người dùng muốn quên mục trí nhớ #${id} nhưng không có mục này.`,
        fallback,
      );
      return true;
    }

    case "checktodo": {
      const mode = ({ today: "t", all: "a", done: "d" } as Record<string, string>)[args.toLowerCase()] ?? "o";
      const r = await renderTodos(c, mode);
      await sayAi(
        r.keyboard.length
          ? `Người dùng xem danh sách việc cần làm. Danh sách chính xác:\n${r.text}\nHãy trình bày tự nhiên, giữ nguyên đầy đủ từng mục #id, tên việc, thời gian và trạng thái.`
          : `Người dùng kiểm tra danh sách việc (${r.text}), hiện đang trống. Hãy phản hồi tự nhiên, thân thiện.`,
        r.text,
        r.keyboard,
        450,
      );
      return true;
    }

    case "spend":
    case "expense":
    case "chi": {
      let text = args || x.transcript || "";
      let fromPhoto = false;
      if (x.describe) {
        try {
          const desc = (await x.describe()).trim();
          if (desc) { text = text ? `${text}\n[Ảnh hóa đơn: ${desc}]` : desc; fromPhoto = true; }
        } catch (e) { console.error("spend vision", e); }
      }
      await handleExpenseInput(c, owner, text, { fileId: x.fileIds[0] ?? null, fromPhoto });
      return true;
    }

    case "transfer":
    case "topup":
    case "nap": {
      await handleTransferInput(c, owner, args || x.transcript || "");
      return true;
    }

    case "wallet":
    case "vi": {
      await handleWalletInput(c, owner, args || x.transcript || "");
      return true;
    }

    case "stats":
    case "thongke": {
      await handleStatsInput(c, owner, args || x.transcript || "");
      return true;
    }
  }
  return false;
}

const MODES: Record<string, { f: TodoFilter; label: string }> = {
  o: { f: "open", label: "Việc đang mở" },
  t: { f: "today", label: "Việc hôm nay / quá hạn" },
  a: { f: "all", label: "Tất cả việc" },
  d: { f: "done", label: "Việc đã xong" },
};

export async function renderTodos(c: Ctx, mode: string): Promise<{ text: string; keyboard: InlineKeyboard }> {
  const off = tzOffset(c);
  const m = MODES[mode] ?? MODES.o;
  const endOfToday = Math.floor((now() + off * 3600) / 86400) * 86400 + 86399 - off * 3600;
  const list = (await listTodos(c, m.f, 8, endOfToday)) as (Todo & { files: number })[];
  if (!list.length) return { text: `${m.label}: trống.`, keyboard: [] };
  const lines = list.map((t) =>
    `${t.done ? "[x]" : "-"} #${t.id} ${t.title}${t.due_ts ? ` · ${fmtLocal(t.due_ts, off)}${!t.done && t.due_ts < now() ? " (quá hạn)" : ""}` : ""}${t.files ? ` (${t.files} tệp)` : ""}`);
  const keyboard: InlineKeyboard = list.map((t) =>
    t.done
      ? [{ text: `Mở lại #${t.id}`, callback_data: `t:u:${t.id}:${mode}` }, { text: "Xóa", callback_data: `t:x:${t.id}:${mode}` }]
      : [
          { text: `Xong #${t.id}`, callback_data: `t:d:${t.id}:${mode}` },
          { text: "+1h", callback_data: `t:s:${t.id}:${mode}` },
          { text: "Xóa", callback_data: `t:x:${t.id}:${mode}` },
        ]);
  return { text: `${m.label}:\n` + lines.join("\n"), keyboard };
}

export async function renderMemories(c: Ctx): Promise<{ text: string; keyboard: InlineKeyboard }> {
  const list = (await listMemories(c)).slice(0, 15);
  if (!list.length) return { text: "Chưa nhớ gì về bạn. Thêm: /remember điều cần nhớ", keyboard: [] };
  return {
    text: "AI đang nhớ:\n" + list.map((m) => `#${m.id} ${m.src === "manual" ? "[ghim] " : ""}${m.text}`).join("\n"),
    keyboard: list.map((m) => [{ text: `Xóa #${m.id} ${m.text.slice(0, 24)}`, callback_data: `m:x:${m.id}` }]),
  };
}

/** Inline-button presses: t:<d|u|s|x>:<id>:<mode>, m:x:<id> (forget a memory) */
export async function handleCallback(
  c: Ctx,
  cb: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } },
) {
  const lm = (cb.data ?? "").match(/^l:([ar]):([A-Za-z0-9]+)$/);
  if (lm) {
    const text = await handleLoginCallback(c, lm[1], lm[2], cb.message && { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text });
    return;
  }
  const lfe = (cb.data ?? "").match(/^lfe:(ok|force|no):([A-Za-z0-9]+)$/);
  if (lfe) {
    const owner = String(cb.message?.chat.id ?? "");
    const text = await handleLifeCallback(c, owner, lfe[1], lfe[2], cb.message && { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text });
    return;
  }
  const mm = (cb.data ?? "").match(/^m:x:(\d+)$/);
  if (mm) {
    await deleteMemory(c, Number(mm[1]));
    await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text: "Đã quên" });
    if (cb.message) {
      const r = await renderMemories(c);
      await tg(c, "editMessageText", undefined, {
        chat_id: cb.message.chat.id, message_id: cb.message.message_id, text: r.text, reply_markup: { inline_keyboard: r.keyboard },
      });
    }
    return;
  }
  const m = (cb.data ?? "").match(/^t:([dusx]):(\d+):(\w)$/);
  if (!m) { await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id }); return; }
  const [, act, idS, mode] = m;
  const id = Number(idS);
  let note = "OK";
  if (act === "d") { await updateTodo(c, id, { done: true }); note = "Đã xong"; }
  else if (act === "u") { await updateTodo(c, id, { done: false }); note = "Đã mở lại"; }
  else if (act === "s") { await updateTodo(c, id, { remind_ts: now() + 3600, done: false }); note = "Nhắc lại sau 1 giờ"; }
  else if (act === "x") { await deleteTodo(c, id); note = "Đã xóa"; }
  await tg(c, "answerCallbackQuery", undefined, { callback_query_id: cb.id, text: note });
  if (cb.message) {
    const r = await renderTodos(c, mode);
    await tg(c, "editMessageText", undefined, {
      chat_id: cb.message.chat.id,
      message_id: cb.message.message_id,
      text: r.text,
      reply_markup: { inline_keyboard: r.keyboard },
    });
  }
}
