import { useEffect, useRef, useState } from "preact/hooks";
import { api, fmtSize, openFile, token, uploadFile } from "../api";
import { Icon } from "../Icon";
import { Avatar, useProfiles } from "../profile";

type Msg = { id: number; dir: "in" | "out"; src: string; text: string; ts: number; file_id: number | null; file_name: string | null; file_size: number | null };

export function Chat({ active = true }: { active?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<{ id: number; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const last = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const prof = useProfiles();
  const botAv = prof?.bot?.avatar ? <Avatar src={prof.bot.avatar} name={prof.bot.name} size={30} /> : <Icon name="leaf" size={16} />;
  const streaming = useRef(false);

  const merge = (add: Msg[]) =>
    setMsgs((cur) => {
      const ids = new Set(cur.map((m) => m.id));
      const next = [...cur, ...add.filter((m) => !ids.has(m.id))];
      last.current = Math.max(last.current, ...next.map((m) => m.id), 0);
      return next;
    });

  const poll = async () => {
    if (streaming.current) return;
    try { const r = await api<{ messages: Msg[] }>(`/api/messages?after=${last.current}`); if (r.messages.length) merge(r.messages); } catch {}
  };
  // Poll only while the Chat tab AND browser tab are visible; catch up immediately on return.
  useEffect(() => {
    if (!active) return;
    poll();
    const t = setInterval(() => { if (!document.hidden) poll(); }, 5000);
    const onVis = () => { if (!document.hidden) poll(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVis); };
  }, [active]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [msgs.length, draft]);

  const send = async () => {
    const t = text.trim();
    if ((!t && !file) || busy) return;
    setBusy(true); setErr(""); setText(""); streaming.current = true;
    const f = file; setFile(null);
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token.get()}` },
        body: JSON.stringify({ text: t, file_id: f?.id ?? null, stream: true }),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `Lỗi ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const p of parts) {
          const ev = p.match(/^event: (\w+)/)?.[1];
          const data = JSON.parse(p.match(/data: (.*)$/m)?.[1] ?? "null");
          if (ev === "user") merge([data.message]);
          else if (ev === "delta") setDraft((d) => d + data.t);
          else if (ev === "ai") { setDraft(""); merge([data.message]); }
        }
      }
    } catch (e) { setErr((e as Error).message); }
    finally { streaming.current = false; setDraft(""); setBusy(false); }
  };

  const pick = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    setErr("");
    try { const r = await uploadFile(f, { toTelegram: true }); setFile({ id: r.id, name: f.name }); } catch (x) { setErr((x as Error).message); }
    (e.target as HTMLInputElement).value = "";
  };

  const clear = async () => { if (confirm("Xóa toàn bộ hội thoại?")) { await api("/api/messages", { method: "DELETE" }); setMsgs([]); } };

  const grow = (el: HTMLTextAreaElement) => { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight, 160) + "px"; };
  useEffect(() => { if (!text && input.current) input.current.style.height = ""; }, [text]);

  return (
    <div class="chat">
      <div class="chat-head">
        <div class="grow">
          <h2>Trò chuyện</h2>
          <div class="muted">Tin nhắn đồng bộ với bot Telegram</div>
        </div>
        {msgs.length > 0 && <button class="icon ghost" onClick={clear} title="Xóa hội thoại" aria-label="Xóa hội thoại"><Icon name="trash" size={18} /></button>}
      </div>
      <div class="msgs" ref={box}>
        {!msgs.length && (
          <div class="empty" style="margin:auto">
            <Icon name="chat" size={40} />
            <div><b>Bắt đầu trò chuyện nào</b></div>
            <div class="muted">Hỏi AI bất cứ điều gì, hoặc gõ <code>/note</code>, <code>/todo</code> trong Telegram.</div>
          </div>
        )}
        {msgs.map((m, i) => {
          const prev = msgs[i - 1];
          const day = dayLabel(m.ts);
          const showDay = !prev || dayLabel(prev.ts) !== day;
          if (m.src === "system") {
            const t = clean(m.text);
            const short = !t.includes("\n") && t.length <= 90;
            return (<>
              {showDay && <div class="day-sep"><span>{day}</span></div>}
              <div class={short ? "sys-pill" : "sys-card"}>{t}</div>
            </>);
          }
          const mine = m.dir === "in";
          const grouped = prev && prev.dir === m.dir && prev.src !== "system" && !showDay;
          return (<>
            {showDay && <div class="day-sep"><span>{day}</span></div>}
            <div class={`row-msg ${mine ? "mine" : "theirs"} ${grouped ? "grouped" : ""}`}>
              {!mine && <span class="avatar" aria-hidden="true">{grouped ? null : botAv}</span>}
              <div class="bubble">
                <div class="text">{mine ? m.text : clean(m.text)}</div>
                {m.file_id && <a class="file-link" href="#" onClick={(e) => { e.preventDefault(); openFile(m.file_id!, m.file_name ?? "file"); }}><Icon name="clip" size={14} /><span>{m.file_name}</span><span class="sz">{fmtSize(m.file_size ?? 0)}</span></a>}
                <div class="meta">{fmtTime(m.ts)}{m.src === "telegram" ? " · Telegram" : ""}</div>
              </div>
            </div>
          </>);
        })}
        {draft && <div class="row-msg theirs"><span class="avatar">{botAv}</span><div class="bubble"><div class="text">{clean(draft)}</div></div></div>}
        {busy && !draft && <div class="row-msg theirs"><span class="avatar">{botAv}</span><div class="bubble typing"><i /><i /><i /></div></div>}
      </div>
      {err && <div class="err">{err}</div>}
      <div class="compose-wrap">
        {file && <div class="attach-chip"><Icon name="clip" size={14} /><span>{file.name}</span><button class="icon ghost" aria-label="Bỏ tệp" onClick={() => setFile(null)}><Icon name="x" size={14} /></button></div>}
        <div class="compose">
          <label class="attach-btn" title="Đính kèm tệp" aria-label="Đính kèm tệp"><Icon name="clip" size={19} /><input type="file" hidden onChange={pick} /></label>
          <textarea ref={input} value={text} rows={1} placeholder="Nhắn tin cho trợ lý…"
            onInput={(e) => { const el = e.target as HTMLTextAreaElement; setText(el.value); grow(el); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
          <button class="primary send-btn" onClick={send} disabled={busy || (!text.trim() && !file)} aria-label="Gửi"><Icon name="send" size={18} /></button>
        </div>
      </div>
    </div>
  );
}

// Bot replies often start with emoji markers; the web UI keeps text plain.
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2705}\u{FE0F}\u{200D}]/gu;
function clean(t: string) {
  return t.replace(EMOJI, "").replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+/gm, "").trim();
}
const toDate = (ts: number) => new Date(ts < 1e12 ? ts * 1000 : ts);
function fmtTime(ts: number) {
  return toDate(ts).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}
function dayLabel(ts: number) {
  const d = toDate(ts), now = new Date();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "Hôm nay";
  if (d.toDateString() === y.toDateString()) return "Hôm qua";
  return d.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
}
