import { useEffect, useState } from "preact/hooks";
import { api } from "../api";
import { Icon } from "../Icon";

export function Board({ onGo }: { onGo: (tab: string) => void }) {
  const [settings, setSettings] = useState<Record<string, any> | null>(null);
  const [status, setStatus] = useState<any>(null);
  const [editPersona, setEditPersona] = useState(false);
  const [personaDraft, setPersonaDraft] = useState({ bot_name: "", user_name: "", tone: "", system_prompt: "" });
  const [toast, setToast] = useState("");

  const loadAll = async () => {
    try {
      const [sRes, stRes] = await Promise.all([
        api<{ settings: Record<string, any> }>("/api/settings"),
        api<any>("/api/status").catch(() => null),
      ]);
      setSettings(sRes.settings);
      setStatus(stRes);
    } catch (e) {
      setToast((e as Error).message);
    }
  };

  useEffect(() => { loadAll(); }, []);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  };

  const saveSetting = async (patch: Record<string, any>, label = "Đã lưu thay đổi!") => {
    try {
      await api("/api/settings", { method: "PUT", json: patch });
      setSettings((prev) => ({ ...(prev ?? {}), ...patch }));
      setEditPersona(false);
      flash(label);
    } catch (e) {
      flash((e as Error).message);
    }
  };

  if (!settings) {
    return (
      <div class="empty">
        <Icon name="sparkle" size={36} />
        <div style="font-size:16px;font-weight:600">Đang chuẩn bị bảng điều khiển…</div>
      </div>
    );
  }

  const aiEnabled = !!settings.ai_enabled;
  const botName = settings.bot_name || "Reze";
  const userName = settings.user_name || "cậu";
  const tz = Number(settings.timezone ?? 7);

  return (
    <div class="board-main">
      <div class="page-head" style="margin-bottom:22px">
        <div>
          <span class="tag" style="margin-bottom:4px">
            Không gian cá nhân · Reze
          </span>
          <h2 style="font-size:34px;margin-top:4px">Bảng Điều Khiển {botName}</h2>
        </div>
        {toast && (
          <span class="tag ok" style="font-size:13.5px;padding:6px 12px">
            <Icon name="check" size={14} /> {toast}
          </span>
        )}
        <div class="row" style="gap:8px">
          <button onClick={() => onGo("journal")}>
            <Icon name="book" size={16} /> Nhật ký
          </button>
          <button class="primary" onClick={() => onGo("chat")}>
            <Icon name="chat" size={16} /> Mở Trò chuyện
          </button>
        </div>
      </div>

      {/* Bảng chính của AI */}
      <div class="sticky-note note-ivory board-hero">
        <div class="washi-tape corner-l" />
        <div class="washi-tape corner-r" />

        <div class="row board-hero-head">
          <div style="flex:1;min-width:240px">
            <div class="row" style="gap:8px;margin-bottom:8px">
              <span class={`tag ${aiEnabled ? "ok" : "bad"}`}>
                ● {aiEnabled ? "Reze Đang Sẵn Sàng" : "Reze Đang Nghỉ Ngơi"}
              </span>
              {status?.bot?.username && (
                <span class="tag">Telegram: @{status.bot.username}</span>
              )}
              <span class="tag">UTC+{tz}</span>
            </div>
            <h2 style="font-size:32px;margin:4px 0">
              “Chào {userName}, {botName} đây~”
            </h2>
            <p class="muted" style="margin:4px 0 0">
              Giọng điệu: <b>{settings.tone || "Tươi tắn, tinh nghịch, gần gũi"}</b> · Ngôn ngữ: <b>{settings.language || "Tiếng Việt"}</b>
            </p>
          </div>

          <div class="row" style="gap:8px">
            <button
              onClick={() => {
                setPersonaDraft({
                  bot_name: String(settings.bot_name ?? ""),
                  user_name: String(settings.user_name ?? ""),
                  tone: String(settings.tone ?? ""),
                  system_prompt: String(settings.system_prompt ?? ""),
                });
                setEditPersona(!editPersona);
              }}
            >
              <Icon name="edit" size={16} /> Sửa tính cách
            </button>
            <button
              class={aiEnabled ? "danger" : "primary"}
              onClick={() => saveSetting({ ai_enabled: !aiEnabled }, !aiEnabled ? "Đã bật trợ lý AI!" : "Đã tạm dừng AI")}
            >
              {aiEnabled ? "Tạm dừng AI" : "Bật AI"}
            </button>
          </div>
        </div>

        {/* Chỉnh nhanh nhân vật AI hoặc xem chỉ dẫn gốc */}
        {editPersona ? (
          <div class="board-edit-box">
            <div class="grid2">
              <div>
                <label style="margin-top:0">Tên trợ lý AI</label>
                <input
                  value={personaDraft.bot_name}
                  onInput={(e) => setPersonaDraft({ ...personaDraft, bot_name: (e.target as HTMLInputElement).value })}
                />
              </div>
              <div>
                <label style="margin-top:0">Tên của bạn</label>
                <input
                  value={personaDraft.user_name}
                  onInput={(e) => setPersonaDraft({ ...personaDraft, user_name: (e.target as HTMLInputElement).value })}
                />
              </div>
            </div>
            <label>Giọng điệu</label>
            <input
              value={personaDraft.tone}
              placeholder="vd: thân thiện, hài hước, ngắn gọn"
              onInput={(e) => setPersonaDraft({ ...personaDraft, tone: (e.target as HTMLInputElement).value })}
            />
            <label>Chỉ dẫn hệ thống</label>
            <textarea
              value={personaDraft.system_prompt}
              onInput={(e) => setPersonaDraft({ ...personaDraft, system_prompt: (e.target as HTMLTextAreaElement).value })}
            />
            <div class="row" style="margin-top:12px">
              <button class="primary" onClick={() => saveSetting(personaDraft, "Đã cập nhật nhân vật AI!")}>
                <Icon name="check" size={16} /> Lưu thay đổi
              </button>
              <button onClick={() => setEditPersona(false)}>Hủy</button>
            </div>
          </div>
        ) : (
          <div class="board-prompt-box">
            <div style="font-size:15px;font-weight:700;color:var(--accent)">
              “{settings.system_prompt || "Trợ lý cá nhân thông minh, hỗ trợ ghi chú, nhắc việc và giải đáp nhanh."}”
            </div>
          </div>
        )}

        {/* Thống kê tổng quan */}
        <div class="board-stats">
          <div class="stat-stamp" style="cursor:pointer" onClick={() => onGo("chat")}>
            <Icon name="chat" size={22} />
            <div>
              <div class="muted" style="font-size:12px">Tin nhắn</div>
              <div style="font-size:22px;font-weight:800;line-height:1.1;letter-spacing:-0.02em">{status?.counts?.m ?? 0} lượt</div>
            </div>
          </div>
          <div class="stat-stamp" style="cursor:pointer" onClick={() => onGo("notes")}>
            <Icon name="note" size={22} />
            <div>
              <div class="muted" style="font-size:12px">Ghi chú</div>
              <div style="font-size:22px;font-weight:800;line-height:1.1;letter-spacing:-0.02em">{status?.counts?.n ?? 0} tờ</div>
            </div>
          </div>
          <div class="stat-stamp" style="cursor:pointer" onClick={() => onGo("today/tasks")}>
            <Icon name="todo" size={22} />
            <div>
              <div class="muted" style="font-size:12px">Việc đang mở</div>
              <div style="font-size:22px;font-weight:800;line-height:1.1;letter-spacing:-0.02em">{status?.counts?.t ?? 0} việc</div>
            </div>
          </div>
          <div class="stat-stamp" style="cursor:pointer" onClick={() => onGo("files")}>
            <Icon name="folder" size={22} />
            <div>
              <div class="muted" style="font-size:12px">Tệp lưu trữ</div>
              <div style="font-size:22px;font-weight:800;line-height:1.1;letter-spacing:-0.02em">{status?.counts?.f ?? 0} tệp</div>
            </div>
          </div>
        </div>

        {/* Lối tắt nhanh sang Cài đặt */}
        <div class="board-hero-foot">
          <span class="muted" style="font-size:13.5px">
            Model AI & công tắc hệ thống được quản lý tập trung trong phần Cài đặt.
          </span>
          <div class="row" style="gap:8px">
            <button onClick={() => onGo("settings/models")} style="padding:7px 12px;font-size:13px">
              <Icon name="sparkle" size={14} /> Model AI
            </button>
            <button onClick={() => onGo("settings/features")} style="padding:7px 12px;font-size:13px">
              <Icon name="settings" size={14} /> Công tắc hệ thống
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
