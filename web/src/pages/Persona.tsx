import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";

type Vals = Record<string, string | boolean>;
type Turn = { role: "user" | "assistant"; content: string };

// Every key this pane edits (and saves).
const KEYS = [
  "ai_enabled", "persona", "bot_name", "bot_pronoun", "user_pronoun",
  "user_name", "user_job", "user_interests", "user_about",
  "tone", "language", "max_tokens",
  "timezone", "ai_history", "memory_auto", "system_prompt",
];

const PERSONAS: { id: string; name: string; desc: string; me: string; you: string }[] = [
  { id: "", name: "Bạn thân trợ lý", desc: "Ấm áp, quan tâm, nói chuyện như bạn bè. Gọn gàng khi cần làm việc.", me: "mình", you: "bạn" },
  { id: "reze", name: "Reze", desc: "Nhập vai cô gái tinh nghịch, hay trêu nhẹ, dịu dàng khi bạn buồn.", me: "tớ", you: "cậu" },
];

const PRONOUNS: [string, string][] = [["mình", "bạn"], ["tớ", "cậu"], ["em", "anh"], ["em", "chị"], ["tui", "bà"]];
const TONES = ["thân thiện, ấm áp, quan tâm", "vui vẻ, hài hước, hay đùa", "dịu dàng, nhẹ nhàng, biết lắng nghe", "ngắn gọn nhưng vẫn thân thiện"];
const LENGTHS: [string, string][] = [["300", "Ngắn"], ["500", "Vừa"], ["1000", "Dài"]];
const SAMPLES = ["Chào buổi sáng!", "Hôm nay mình mệt quá…", "Mình vừa xong dự án lớn!", "Mai thi rồi, lo quá", "Gợi ý món tối nay đi", "Bạn là ai vậy?"];

export function PersonaPane({ reloadKey }: { reloadKey: number }) {
  const [v, setV] = useState<Vals | null>(null);
  const [defs, setDefs] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setDirty(false); api("/api/settings").then((r) => { setV(r.settings); setDefs(r.defaults); }).catch((e) => setMsg(e.message)); }, [reloadKey]);
  if (!v) return <div class="card muted">{msg || "Đang tải…"}</div>;

  const set = (patch: Vals) => { setV({ ...v, ...patch }); setDirty(true); setMsg(""); };
  const str = (k: string) => String(v[k] ?? "");
  const persona = PERSONAS.find((p) => p.id === str("persona")) ?? PERSONAS[1];
  const me = str("bot_pronoun").trim() || persona.me;
  const you = str("user_pronoun").trim() || persona.you;
  const save = async () => {
    const body: Vals = {};
    for (const k of KEYS) body[k] = v[k];
    try { await api("/api/settings", { method: "PUT", json: body }); setMsg("Đã lưu ✓"); setDirty(false); } catch (e) { setMsg((e as Error).message); }
  };

  const text = (k: string, label: string, opt: { hint?: string; ph?: string; area?: boolean; num?: boolean } = {}) => (
    <div>
      <label>{label}{opt.hint && <span> — {opt.hint}</span>}</label>
      {opt.area
        ? <textarea placeholder={opt.ph} value={str(k)} onInput={(e) => set({ [k]: (e.target as HTMLTextAreaElement).value })} />
        : <input type={opt.num ? "number" : "text"} step="any" placeholder={opt.ph} value={str(k)} onInput={(e) => set({ [k]: (e.target as HTMLInputElement).value })} />}
    </div>
  );
  const toggle = (k: string, label: string) => (
    <label class="toggle"><input type="checkbox" checked={v[k] === true || v[k] === "1"} onChange={(e) => set({ [k]: (e.target as HTMLInputElement).checked })} /> {label}</label>
  );

  return (
    <div class="persona-grid">
      <div>
        <div class="card">
          <div class="sec-head"><h3>Nhân vật AI</h3>{toggle("ai_enabled", "Bật trả lời AI")}</div>
          <div class="pick-row">
            {PERSONAS.map((p) => (
              <button type="button" class={`pick ${persona.id === p.id ? "on" : ""}`} onClick={() => set({ persona: p.id })}>
                <b>{p.name}</b><span>{p.desc}</span><em>xưng “{p.me}” · gọi “{p.you}”</em>
              </button>
            ))}
          </div>
          {persona.id === "" && text("bot_name", "Tên bot", { ph: "vd: Lan" })}
          <label>Cách xưng hô <span>— hiện tại: AI xưng “{me}”, gọi bạn là “{you}”</span></label>
          <div class="chips" style="margin-top:0">
            {PRONOUNS.map(([a, b]) => (
              <span class={`chip ${me === a && you === b ? "on" : ""}`} onClick={() => set({ bot_pronoun: a, user_pronoun: b })}>{a} / {b}</span>
            ))}
            <span class="chip" onClick={() => set({ bot_pronoun: "", user_pronoun: "" })}>Mặc định nhân vật</span>
          </div>
          <div class="two">
            {text("bot_pronoun", "AI xưng là", { ph: persona.me })}
            {text("user_pronoun", "AI gọi bạn là", { ph: persona.you })}
          </div>
        </div>

        <div class="card">
          <h3>Về bạn</h3>
          <p class="muted sec-sub">AI dùng những điều này để hỏi han, nhắc chuyện cũ cho tự nhiên như bạn thân.</p>
          <div class="two">
            {text("user_name", "Tên của bạn", { ph: "vd: Tín" })}
            {text("user_job", "Nghề nghiệp", { ph: "vd: lập trình viên" })}
          </div>
          {text("user_interests", "Sở thích", { ph: "vd: mèo, cà phê, chơi game" })}
          {text("user_about", "Giới thiệu thêm", { area: true, hint: "AI luôn đọc phần này", ph: "vd: Mình hay thức khuya, đang học tiếng Nhật, thích được động viên khi làm việc." })}
        </div>

        <div class="card">
          <h3>Phong cách trả lời</h3>
          <p class="muted sec-sub">Mặc định AI luôn thân thiện, ấm áp, đọc cảm xúc của bạn trước khi trả lời. Giọng điệu dưới đây thêm sắc thái riêng.</p>
          {text("tone", "Giọng điệu", { ph: "trống = thân thiện, ấm áp" })}
          <div class="chips">{TONES.map((t) => <span class={`chip ${str("tone") === t ? "on" : ""}`} onClick={() => set({ tone: t })}>{t}</span>)}</div>
          <div class="two">
            <div>
              <label>Độ dài trả lời</label>
              <div class="chips" style="margin-top:0">
                {LENGTHS.map(([n, l]) => <span class={`chip ${str("max_tokens") === n ? "on" : ""}`} onClick={() => set({ max_tokens: n })}>{l}</span>)}
                <input type="number" class="mini" value={str("max_tokens")} onInput={(e) => set({ max_tokens: (e.target as HTMLInputElement).value })} title="token tối đa" />
              </div>
            </div>
            {text("language", "Ngôn ngữ trả lời", { ph: "trống = theo ngôn ngữ bạn dùng" })}
          </div>
        </div>

        <details class="card adv">
          <summary><h3>Nâng cao</h3></summary>
          <div class="two">
            {text("timezone", "Múi giờ (UTC+)", { num: true, hint: "Việt Nam = 7" })}
            {text("ai_history", "Số tin nhắn lịch sử", { num: true, hint: "4–40" })}
          </div>
          {toggle("memory_auto", "Tự ghi nhớ điều về bạn từ cuộc trò chuyện")}
          <label>Hướng dẫn hệ thống <span>— {persona.id ? "khi nhập vai, chỉ dùng nếu khác mặc định" : "lời dặn gốc cho trợ lý"}</span></label>
          <textarea value={str("system_prompt")} onInput={(e) => set({ system_prompt: (e.target as HTMLTextAreaElement).value })} />
          {defs.system_prompt && str("system_prompt") !== defs.system_prompt &&
            <div class="chips"><span class="chip" onClick={() => set({ system_prompt: defs.system_prompt })}>Khôi phục mặc định</span></div>}
        </details>

        <div class="save-bar">
          <button class="primary" disabled={!dirty} onClick={save}>Lưu thay đổi</button>
          <span class="muted">{msg || (dirty ? "Có thay đổi chưa lưu — vẫn thử được ở khung bên cạnh" : "")}</span>
        </div>
      </div>

      <TestBox draft={v} name={persona.id ? persona.name : str("bot_name") || "Trợ lý"} />
    </div>
  );
}

/** Chat with the current (possibly unsaved) settings; nothing lands in the real chat history. */
function TestBox({ draft, name }: { draft: Vals; name: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [turns, busy]);

  const send = async (t: string) => {
    const content = t.trim();
    if (!content || busy) return;
    const next: Turn[] = [...turns, { role: "user", content }];
    setTurns(next); setInput(""); setErr(""); setBusy(true);
    try {
      const r = await api<{ reply: string }>("/api/ai/test", { method: "POST", json: { settings: draft, turns: next } });
      setTurns([...next, { role: "assistant", content: r.reply || "(không có trả lời)" }]);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div class="card test-box">
      <div class="sec-head">
        <h3><Icon name="sparkle" size={18} /> Thử trả lời</h3>
        {turns.length > 0 && <button class="ghost" onClick={() => { setTurns([]); setErr(""); }}><Icon name="reset" size={15} /> Làm mới</button>}
      </div>
      <p class="muted sec-sub">Dùng cài đặt đang chỉnh (kể cả chưa lưu). Không lưu vào lịch sử chat.</p>
      <div class="test-msgs" ref={box}>
        {!turns.length && <p class="muted test-empty">Chọn một câu mẫu hoặc tự gõ để xem {name} trả lời thế nào.</p>}
        {turns.map((t) => (
          <div class={`row-msg ${t.role === "user" ? "mine" : "theirs"}`}>
            <div class="bubble"><div class="text">{t.content}</div></div>
          </div>
        ))}
        {busy && <div class="row-msg theirs"><div class="bubble typing"><i /><i /><i /></div></div>}
      </div>
      {err && <p class="warn" style="margin:8px 0 0">{err}</p>}
      <div class="chips">{SAMPLES.map((s) => <span class="chip" onClick={() => send(s)}>{s}</span>)}</div>
      <div class="compose" style="margin-top:10px">
        <textarea rows={1} placeholder="Nhắn thử…" value={input} onInput={(e) => setInput((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }} />
        <button class="primary send-btn" disabled={busy || !input.trim()} onClick={() => send(input)} aria-label="Gửi"><Icon name="send" size={18} /></button>
      </div>
    </div>
  );
}
