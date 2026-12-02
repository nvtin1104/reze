import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";
import { Avatar, Profiles, reloadProfiles, useProfiles } from "../profile";
import { PersonaPane } from "./Persona";
import { BotWizard, ItCheck, SetupState } from "./Setup";

type Vals = Record<string, string | boolean>;
type Field = {
  key: string; label: string; hint?: string; kind?: "text" | "area" | "bool" | "number" | "select";
  presets?: string[]; options?: [string, string][];
};

/** Presets mirror src/ai/models.ts — first option is the recommended default. */
const MODEL_OPTIONS: Record<string, [string, string][]> = {
  model_chat: [
    ["@cf/meta/llama-3.3-70b-instruct-fp8-fast", "Llama 3.3 70B — tốt nhất"],
    ["@cf/meta/llama-3.1-8b-instruct-fp8-fast", "Llama 3.1 8B — nhanh, rẻ"],
    ["@cf/meta/llama-3.2-3b-instruct", "Llama 3.2 3B — siêu rẻ"],
  ],
  model_vision: [
    ["@cf/meta/llama-3.2-11b-vision-instruct", "Llama 3.2 11B Vision — tốt nhất"],
  ],
  model_audio: [
    ["@cf/openai/whisper-large-v3-turbo", "Whisper Large v3 Turbo — tốt nhất"],
    ["@cf/openai/whisper", "Whisper — nhẹ hơn"],
  ],
  model_parse: [
    ["@cf/meta/llama-3.1-8b-instruct-fp8-fast", "Llama 3.1 8B — tốt cho tiếng Việt"],
    ["@cf/meta/llama-3.2-3b-instruct", "Llama 3.2 3B — rẻ (dễ lỗi dấu)"],
  ],
  model_embed: [
    ["@cf/baai/bge-m3", "BGE-M3 — đa ngữ / Vectorize"],
    ["@cf/baai/bge-base-en-v1.5", "BGE base EN — chỉ tiếng Anh"],
  ],
  model_tts: [
    ["@cf/deepgram/aura-2-en", "Aura-2 EN — Deepgram (thay MeloTTS)"],
  ],
};

const AURA_VOICES: [string, string][] = [
  ["luna", "luna — ấm, gần gũi (khuyên dùng)"],
  ["asteria", "asteria — rõ, năng động"],
  ["athena", "athena — chắc, điềm đạm"],
  ["aurora", "aurora — mềm"],
  ["helena", "helena — dịu"],
  ["hera", "hera — trang trọng"],
  ["iris", "iris — sáng"],
  ["juno", "juno — ấm"],
  ["ophelia", "ophelia — nhẹ"],
  ["thalia", "thalia — vui"],
];

const PANES: Record<string, { title: string; fields: Field[] }> = {
  models: {
    title: "Model AI",
    fields: [
      { key: "model_chat", label: "Chat / trả lời", hint: "Mặc định: model tốt nhất", kind: "select", options: MODEL_OPTIONS.model_chat },
      { key: "model_vision", label: "Hiểu ảnh", hint: "Chỉ chạy khi cần", kind: "select", options: MODEL_OPTIONS.model_vision },
      { key: "model_audio", label: "Âm thanh → chữ (STT)", kind: "select", options: MODEL_OPTIONS.model_audio },
      { key: "model_tts", label: "Chữ → giọng Reze (TTS)", kind: "select", options: MODEL_OPTIONS.model_tts },
      { key: "model_parse", label: "Tách việc/giờ (web)", kind: "select", options: MODEL_OPTIONS.model_parse },
      { key: "model_embed", label: "Embedding (RAG / Vectorize)", kind: "select", options: MODEL_OPTIONS.model_embed },
    ],
  },
  features: {
    title: "Cấu hình RAG & Phản hồi",
    fields: [
      { key: "max_tokens", label: "Giới hạn độ dài trả lời (tokens)", kind: "number", hint: "mặc định 550" },
      { key: "rag_top_k", label: "Số đoạn ghi chú dùng", kind: "number", hint: "tối đa 2 đoạn mỗi ghi chú" },
      { key: "rag_chunk_size", label: "Cỡ đoạn (ký tự)", kind: "number", hint: "150–2000; đổi xong bấm Lập chỉ mục lại" },
      { key: "rag_min_score", label: "Điểm tương đồng tối thiểu (0–1)", kind: "number" },
      {
        key: "tts_voice",
        label: "Giọng TTS Reze (Aura-2)",
        kind: "select",
        options: AURA_VOICES,
      },
    ],
  },
};

function QuickSwitches({ reloadKey }: { reloadKey: number }) {
  const [v, setV] = useState<Vals | null>(null);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    api("/api/settings").then((r) => setV(r.settings)).catch((e) => setMsg((e as Error).message));
  }, [reloadKey]);

  const toggle = async (key: string, next: boolean) => {
    setV((prev) => ({ ...(prev ?? {}), [key]: next }));
    setMsg("");
    try {
      await api("/api/settings", { method: "PUT", json: { [key]: next } });
      setMsg("Đã lưu");
      setTimeout(() => setMsg(""), 2000);
    } catch (e) {
      setV((prev) => ({ ...(prev ?? {}), [key]: !next }));
      setMsg((e as Error).message);
    }
  };

  if (!v) return <div class="card muted">Đang tải công tắc hệ thống…</div>;

  const on = (key: string) => v[key] === true || v[key] === "1";

  const items: [string, string, string][] = [
    ["ai_enabled", "Bật trợ lý AI", "Tự động trả lời tin nhắn trên Web và Telegram"],
    ["rag_enabled", "Trí nhớ ghi chú (RAG Vectorize)", "AI tham khảo ghi chú qua Cloudflare Vectorize"],
    ["auto_transcribe", "Tự chuyển Voice thành chữ", "Whisper ưu tiên tiếng Việt khi language = Tiếng Việt"],
    ["reply_as_voice", "Trả lời bằng giọng Reze (Telegram)", "Aura-2 đọc câu trả lời → gửi audio cho bạn"],
    ["tts_also_text", "Kèm chữ khi gửi voice", "Gửi caption / tin chữ cùng file audio"],
    ["auto_vision", "Tự mô tả ảnh đính kèm", "Tự phân tích nội dung ảnh khi chat kèm ảnh"],
  ];

  return (
    <div class="card">
      <div class="sec-head" style="margin-bottom:10px">
        <h3 style="margin:0">Công tắc hệ thống</h3>
        {msg && <span class="tag ok">{msg}</span>}
      </div>
      <div class="switch-list">
        {items.map(([key, title, desc]) => (
          <label key={key} class="switch-row">
            <span>
              <b>{title}</b>
              <small class="muted">{desc}</small>
            </span>
            <input
              type="checkbox"
              checked={on(key)}
              onChange={(e) => toggle(key, (e.target as HTMLInputElement).checked)}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

function Form({ pane }: { pane: string }) {
  const [v, setV] = useState<Vals | null>(null);
  const [defs, setDefs] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setDirty(false);
    api("/api/settings").then((r) => {
      setDefs(r.defaults ?? {});
      const s = { ...(r.settings ?? {}) } as Vals;
      // Always show the effective model (settings or code default) so selects are never blank.
      for (const f of PANES[pane]?.fields ?? []) {
        if (!String(s[f.key] ?? "").trim() && r.defaults?.[f.key] !== undefined) s[f.key] = r.defaults[f.key];
      }
      setV(s);
    }).catch((e) => setMsg((e as Error).message));
  }, [pane]);
  if (!v) return <div class="muted">{msg || "Đang tải…"}</div>;
  const P = PANES[pane];
  if (!P) return null;
  const set = (k: string, val: string | boolean) => { setV({ ...v, [k]: val }); setDirty(true); setMsg(""); };
  const save = async () => {
    const body: Vals = {};
    for (const f of P.fields) body[f.key] = v[f.key];
    try { await api("/api/settings", { method: "PUT", json: body }); setMsg("Đã lưu"); setDirty(false); } catch (e) { setMsg((e as Error).message); }
  };
  const showVal = (f: Field) => {
    const cur = String(v[f.key] ?? "").trim();
    return cur || String(defs[f.key] ?? "");
  };
  return (
    <div class="card">
      <h3 style="margin-bottom:4px">{P.title}</h3>
      {pane === "models" && (
        <p class="muted" style="margin-top:0">Mỗi tính năng dùng model tốt nhất mặc định. Đổi ở đây nếu muốn tối ưu tốc độ / chi phí.</p>
      )}
      {P.fields.map((f) => (
        <div key={f.key}>
          {f.kind === "bool"
            ? <label class="toggle"><input type="checkbox" checked={!!v[f.key] && v[f.key] !== "0"} onChange={(e) => set(f.key, (e.target as HTMLInputElement).checked)} /> {f.label}</label>
            : <>
                <label>{f.label}{f.hint && <span> - {f.hint}</span>}</label>
                {f.kind === "select"
                  ? <select value={showVal(f)} onChange={(e) => set(f.key, (e.target as HTMLSelectElement).value)}>
                      {(f.options ?? []).map(([val, lab]) => <option value={val}>{lab}</option>)}
                      {showVal(f) && !(f.options ?? []).some(([val]) => val === showVal(f)) && (
                        <option value={showVal(f)}>{showVal(f)}</option>
                      )}
                    </select>
                  : f.kind === "area"
                  ? <textarea value={String(v[f.key] ?? "")} onInput={(e) => set(f.key, (e.target as HTMLTextAreaElement).value)} />
                  : <input type={f.kind === "number" ? "number" : "text"} step="any" value={showVal(f)} onInput={(e) => set(f.key, (e.target as HTMLInputElement).value)} />}
                <div class="chips">
                  {f.presets?.map((p) => <span class="chip" onClick={() => set(f.key, p)}>{p.replace("@cf/", "")}</span>)}
                  {defs[f.key] !== undefined && defs[f.key] !== "" && showVal(f) !== defs[f.key] &&
                    <span class="chip" onClick={() => set(f.key, defs[f.key])}>Mặc định tốt nhất</span>}
                </div>
              </>}
        </div>
      ))}
      {pane === "features" && (
        <p><button onClick={async () => { setMsg("Đang lập chỉ mục…"); try { const r = await api("/api/rag/reindex", { method: "POST" }); setMsg(`Đã lập chỉ mục ${r.notes} ghi chú → Vectorize`); } catch (e) { setMsg((e as Error).message); } }}>Lập chỉ mục lại (D1 + Vectorize)</button></p>
      )}
      <p class="row"><button class="primary" disabled={!dirty} onClick={save}>Lưu thay đổi</button><span class="muted">{msg}</span></p>
    </div>
  );
}

/** Train / preview Reze voice with any text → play or send to Telegram. */
function VoiceTrain() {
  const [text, setText] = useState("Hey, I'm here. How was your day?");
  const [voice, setVoice] = useState("luna");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);

  const run = async (sendTg: boolean) => {
    setBusy(true); setMsg("");
    try {
      const r = await api<{ audio_base64: string; mime: string; lang: string; voice: string; sent_tg?: boolean }>(
        "/api/tts",
        { method: "POST", json: { text, voice, send_tg: sendTg } },
      );
      const bin = atob(r.audio_base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: r.mime || "audio/mpeg" }));
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(url);
      setMsg(sendTg ? `Đã gửi giọng ${r.voice} (${r.lang}) tới Telegram` : `Đã tạo giọng ${r.voice} · lang=${r.lang}`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="card">
      <h3 style="margin-bottom:4px">Luyện giọng Reze (TTS)</h3>
      <p class="muted">
        Dùng Deepgram Aura-2 trên Workers AI (thay MeloTTS đã ngừng từ 20/11/2026). Aura-2 hiện chỉ tiếng Anh.
        Bật “Trả lời bằng giọng Reze” ở tab Tính năng để bot gửi audio khi chat Telegram.
      </p>
      <label>Văn bản (tiếng Anh cho chất lượng tốt nhất)</label>
      <textarea
        rows={4}
        value={text}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        placeholder="VD: Hey, I missed you… how was work today?"
      />
      <label>Giọng Aura-2</label>
      <select value={voice} onChange={(e) => setVoice((e.target as HTMLSelectElement).value)}>
        {AURA_VOICES.map(([id, label]) => (
          <option key={id} value={id}>{label}</option>
        ))}
      </select>
      <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">
        <button class="primary" disabled={busy || !text.trim()} onClick={() => run(false)}>
          {busy ? "Đang tạo…" : "Nghe thử"}
        </button>
        <button disabled={busy || !text.trim()} onClick={() => run(true)}>Gửi tới Telegram</button>
        <button disabled={busy} onClick={async () => {
          try {
            await api("/api/settings", { method: "PUT", json: { tts_voice: voice } });
            setMsg(`Đã đặt giọng mặc định: ${voice}`);
          } catch (e) { setMsg((e as Error).message); }
        }}>Đặt làm giọng mặc định</button>
      </div>
      {audioUrl && (
        <p style="margin-top:12px">
          <audio controls src={audioUrl} style="width:100%" />
        </p>
      )}
      {msg && <p class="muted">{msg}</p>}
    </div>
  );
}

type Mem = { id: number; text: string; src: string; ts: number };

function Memories() {
  const [list, setList] = useState<Mem[] | null>(null);
  const [summary, setSummary] = useState("");
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const load = () => api("/api/memories").then((r) => { setList(r.memories); setSummary(r.summary ?? ""); }).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  const run = async (f: () => Promise<unknown>) => { try { await f(); setMsg(""); load(); } catch (e) { setMsg((e as Error).message); } };
  if (!list) return <div class="muted">{msg || "Đang tải…"}</div>;
  return (
    <div class="card">
      <h3 style="margin-bottom:4px">Trí nhớ của AI</h3>
      <p class="muted">AI tự rút ra từ trò chuyện (tắt ở tab Cá nhân) hoặc bạn thêm tay (gắn nhãn Ghim, luôn được nhắc tới).</p>
      <div class="row">
        <input type="text" placeholder="vd: Tôi dị ứng hải sản" value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
        <button class="primary" disabled={!text.trim()} onClick={() => run(async () => { await api("/api/memories", { method: "POST", json: { text } }); setText(""); })}>Thêm</button>
      </div>
      {list.length
        ? list.map((m) => (
            <div class="row" style="justify-content:space-between">
              <span>{m.src === "manual" && <span class="tag">Ghim</span>} {m.text}</span>
              <button class="danger" onClick={() => run(() => api(`/api/memories/${m.id}`, { method: "DELETE" }))}>Xóa</button>
            </div>
          ))
        : <p class="muted">Chưa nhớ gì.</p>}
      <h3 style="margin:16px 0 4px">Tóm tắt hội thoại cũ</h3>
      <p class="muted">{summary || "Chưa có (tạo sau khoảng 20 tin nhắn trượt khỏi lịch sử)."}</p>
      {summary && <button onClick={() => run(() => api("/api/memories/summary", { method: "DELETE" }))}>Xóa tóm tắt</button>}
      {msg && <p class="muted">{msg}</p>}
    </div>
  );
}

function Connection() {
  const [s, setS] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const load = () => api("/api/status").then(setS).catch((e) => setMsg(e.message));
  useEffect(() => { load(); }, []);
  if (!s) return <div class="muted">{msg || "Đang tải…"}</div>;
  return (
    <div class="card">
      <h3>Kết nối Telegram</h3>
      <p>Bot: {s.bot ? <b>@{s.bot.username}</b> : <span class="tag bad">{s.bot_error}</span>}</p>
      <p>Owner: {s.owner_set ? <span class="tag ok">{s.owner_id}</span> : <span class="tag bad">chưa đặt</span>}</p>
      <p>Webhook: {s.webhook?.url ? <span class="tag ok">đã đặt</span> : <span class="tag bad">chưa đặt</span>}
        {s.webhook?.last_error_message && <span class="warn"> · {s.webhook.last_error_message}</span>}</p>
      <p class="muted">{s.counts.m} tin nhắn · {s.counts.f} tệp · {s.counts.n} ghi chú · {s.counts.t} việc đang mở</p>
      <div class="row">
        <button onClick={async () => { try { await api("/api/setup/webhook", { method: "POST" }); setMsg("Đã đăng ký lại webhook"); load(); } catch (e) { setMsg((e as Error).message); } }}>Đăng ký lại webhook</button>
        <button class="danger" onClick={async () => { if (confirm("Mở lại bước liên kết owner? Gửi /start cho bot để đặt lại.")) { try { await api("/api/setup/owner", { method: "DELETE" }); location.reload(); } catch (e) { setMsg((e as Error).message); } } }}>Đổi owner</button>
      </div>
      {msg && <p class="muted">{msg}</p>}
    </div>
  );
}

/** Names + photos from Telegram; one click copies the names into the AI settings. */
function TgProfileCard({ onSynced }: { onSynced: () => void }) {
  const p = useProfiles();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  if (!p) return <div class="card muted">Đang đọc thông tin Telegram…</div>;
  if (!p.user && !p.bot) return <div class="card muted">Chưa đọc được thông tin từ Telegram. Kết nối bot ở tab Kết nối bot trước.</div>;
  const sync = async () => {
    setBusy(true); setMsg("");
    try {
      const r = await api("/api/profile/sync", { method: "POST" });
      reloadProfiles(); onSynced();
      setMsg(`Đã cập nhật: bạn là "${r.user_name ?? "?"}", bot là "${r.bot_name ?? "?"}"`);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
  };
  const Who = ({ x, role }: { x: Profiles["user"]; role: string }) => (
    <div class="tg-who">
      <Avatar src={x?.avatar} name={x?.name || role} size={48} />
      <div><div class="muted">{role}</div><b>{x?.name || "Không rõ"}</b>{x?.username && <div class="muted">@{x.username}</div>}</div>
    </div>
  );
  return (
    <div class="card">
      <h3 style="margin-bottom:12px">Hồ sơ Telegram</h3>
      <div class="tg-who-row"><Who x={p.user} role="Bạn" /><Who x={p.bot} role="Bot" /></div>
      <p class="muted" style="margin:12px 0">Ảnh đại diện luôn lấy trực tiếp từ Telegram. Bấm nút dưới để dùng tên Telegram làm tên của bạn và tên bot trong cài đặt AI.</p>
      <div class="row">
        <button class="primary" disabled={busy} onClick={sync}><Icon name="reset" size={16} /> Lấy tên từ Telegram</button>
        <button class="ghost" onClick={() => { reloadProfiles(); setMsg("Đã tải lại ảnh và tên"); }}>Tải lại</button>
        <span class="muted">{msg}</span>
      </div>
    </div>
  );
}

const TAB_KEYS = new Set(["persona", "memory", "models", "voice", "features", "conn", "setup"]);

export function Settings({ st, initial, onSetup, onGo }: {
  st: SetupState; initial?: string; onSetup: () => void; onGo?: (hash: string) => void;
}) {
  const start = initial && TAB_KEYS.has(initial) ? initial : "persona";
  const [pane, setPane] = useState(start);
  useEffect(() => {
    if (initial && TAB_KEYS.has(initial)) setPane(initial);
    else if (!initial) setPane("persona");
  }, [initial]);
  const [formKey, setFormKey] = useState(0);
  const goPane = (k: string) => {
    setPane(k);
    onGo?.(k === "persona" ? "settings" : `settings/${k}`);
  };
  const tabs: [string, string][] = [
    ["persona", "Cá nhân hóa"],
    ["memory", "Trí nhớ"],
    ["models", "Model AI"],
    ["voice", "Giọng nói"],
    ["features", "Tính năng"],
    ["conn", "Kết nối"],
    ["setup", "Kết nối bot"],
  ];
  return (
    <div>
      <div class="page-head"><h2>Cài đặt</h2></div>
      <div class="seg">{tabs.map(([k, l]) => <button class={pane === k ? "on" : ""} onClick={() => goPane(k)}>{l}</button>)}</div>
      {pane === "persona" && <PersonaPane reloadKey={formKey} />}
      {pane === "features" && <QuickSwitches reloadKey={formKey} />}
      {PANES[pane] && <Form key={`${pane}-${formKey}`} pane={pane} />}
      {pane === "voice" && <VoiceTrain />}
      {pane === "memory" && <Memories />}
      {pane === "conn" && <TgProfileCard onSynced={() => setFormKey((k) => k + 1)} />}
      {pane === "conn" && <Connection />}
      {pane === "setup" && (
        <div>
          {!st.done && st.mode !== "it" && <BotWizard st={st} onChange={onSetup} />}
          {!st.done && st.mode === "it" && <ItCheck onFinish={async () => { await api("/api/setup/finish", { method: "POST" }); onSetup(); }} />}
          {st.done && <ItCheck />}
          <div class="card">
            <p class="muted" style="margin-top:0">Chế độ hiện tại: <b>{st.mode === "it" ? "IT (env + GUIDE.md)" : "Từng bước trên web (lưu trong D1)"}</b>. Biến môi trường luôn ưu tiên hơn giá trị trong D1.</p>
            <button onClick={async () => { await api("/api/setup/mode", { method: "PUT", json: { mode: st.mode === "it" ? "nonit" : "it" } }); onSetup(); }}>
              Chuyển sang chế độ {st.mode === "it" ? "từng bước" : "IT"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
