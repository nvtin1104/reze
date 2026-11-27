import { useEffect, useState } from "preact/hooks";
import { api, fmtTs } from "../api";
import { Icon } from "../Icon";

type Msg = { id: number; dir: "in" | "out"; src: string; text: string; ts: number };
type Filter = "all" | "in" | "out";

export function Journal({ onGo }: { onGo: (tab: string) => void }) {
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");

  const load = async () => {
    setErr("");
    try {
      const [sRes, mRes] = await Promise.all([
        api<{ settings: Record<string, any> }>("/api/settings"),
        api<{ messages: Msg[] }>("/api/messages?after=0"),
      ]);
      setSettings(sRes.settings ?? {});
      setMsgs([...(mRes.messages ?? [])].reverse());
    } catch (e) {
      setErr((e as Error).message);
      setMsgs([]);
    }
  };

  useEffect(() => { load(); }, []);

  const botName = settings.bot_name || "Ailan";
  const userName = settings.user_name || "Bạn";
  const tz = Number(settings.timezone ?? 7);

  const visible = (msgs ?? []).filter((m) => {
    if (filter !== "all" && m.dir !== filter) return false;
    if (q.trim() && !m.text.toLowerCase().includes(q.trim().toLowerCase())) return false;
    return true;
  });

  return (
    <div>
      <div class="page-head">
        <h2>Nhật ký tương tác</h2>
        <button onClick={load} title="Tải lại"><Icon name="reset" size={16} /> Tải lại</button>
        <button class="primary" onClick={() => onGo("chat")}>
          <Icon name="chat" size={16} /> Mở Trò chuyện
        </button>
      </div>

      <div class="row" style="margin-bottom:18px;justify-content:space-between">
        <div class="seg" style="margin-bottom:0">
          <button class={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>Tất cả ({msgs?.length ?? 0})</button>
          <button class={filter === "in" ? "on" : ""} onClick={() => setFilter("in")}>{userName}</button>
          <button class={filter === "out" ? "on" : ""} onClick={() => setFilter("out")}>{botName}</button>
        </div>
        <div class="field-icon" style="flex:1;min-width:200px;max-width:340px">
          <Icon name="search" size={16} />
          <input value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Tìm trong nhật ký…" />
        </div>
      </div>

      {err && <div class="err">{err}</div>}

      <section class="notebook journal-notebook">
        <div class="spiral-rings">
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} class="spiral-ring" />
          ))}
        </div>
        <div class="notebook-tab">Nhật ký AI</div>

        {msgs === null ? (
          <p class="muted" style="line-height:32px;margin:0">Đang mở sổ nhật ký…</p>
        ) : !visible.length ? (
          <p class="muted" style="line-height:32px;margin:0">
            {q.trim() ? "Không tìm thấy bản ghi nào khớp từ khóa." : "Chưa có bản ghi hội thoại nào trong sổ."}
          </p>
        ) : (
          <div class="journal-list">
            {visible.map((m) => (
              <div key={m.id} class="journal-entry">
                <span class="font-hand" style={`font-size:18px;font-weight:700;color:${m.dir === "in" ? "var(--pin-accent)" : "var(--accent)"}`}>
                  [{m.dir === "in" ? userName : botName} • {fmtTs(m.ts, tz)}]:{" "}
                </span>
                <span class="journal-text">{m.text}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
