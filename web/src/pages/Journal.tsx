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

  const botName = settings.bot_name || "Reze";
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
        <button onClick={load} title="Tải lại"><Icon name="reset" size={14} /> Tải lại</button>
        <button class="primary" onClick={() => onGo("chat")}>
          <Icon name="chat" size={14} /> Mở Trò chuyện
        </button>
      </div>

      <div class="row" style="margin-bottom:12px;justify-content:space-between">
        <div class="seg" style="margin-bottom:0">
          <button class={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>Tất cả ({msgs?.length ?? 0})</button>
          <button class={filter === "in" ? "on" : ""} onClick={() => setFilter("in")}>{userName}</button>
          <button class={filter === "out" ? "on" : ""} onClick={() => setFilter("out")}>{botName}</button>
        </div>
        <div class="field-icon" style="flex:1;min-width:180px;max-width:280px">
          <Icon name="search" size={14} />
          <input value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Tìm trong nhật ký…" />
        </div>
      </div>

      {err && <div class="err">{err}</div>}

      <section class="journal-doc">
        {msgs === null ? (
          <p class="empty">Đang tải nhật ký…</p>
        ) : !visible.length ? (
          <p class="empty">
            {q.trim() ? "Không tìm thấy bản ghi nào khớp từ khóa." : "Chưa có bản ghi hội thoại nào."}
          </p>
        ) : (
          <div class="journal-list">
            {visible.map((m) => (
              <div key={m.id} class="journal-entry">
                <div class="journal-meta">
                  <span class={`journal-who ${m.dir === "out" ? "is-bot" : ""}`}>
                    {m.dir === "in" ? userName : botName}
                  </span>
                  <span>·</span>
                  <span>{fmtTs(m.ts, tz)}</span>
                </div>
                <div class="journal-text">{m.text}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
