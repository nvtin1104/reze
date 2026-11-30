import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

type PersonaRagMeta = {
  id: string;
  name: string;
  version: string;
  user_name: string;
  pronouns: { me: string; you: string };
  lore_count: number;
  source: string;
};

export function PersonaPane({ reloadKey }: { reloadKey: number }) {
  const [meta, setMeta] = useState<PersonaRagMeta | null>(null);
  const [aiOn, setAiOn] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    api<{ settings: Record<string, any>; persona_rag?: PersonaRagMeta }>("/api/settings")
      .then((r) => {
        setAiOn(Boolean(r.settings?.ai_enabled));
        setMeta(
          r.persona_rag ?? {
            id: "reze",
            name: "Reze",
            version: "reze-2",
            user_name: "Tín",
            pronouns: { me: "em", you: "anh" },
            lore_count: 27,
            source: "src/ai/personas/reze.ts",
          },
        );
      })
      .catch((e) => setErr((e as Error).message));
  }, [reloadKey]);

  if (err) return <div class="err">{err}</div>;
  if (!meta) return <div class="card muted">Đang tải hồ sơ RAG mặc định…</div>;

  return (
    <div class="card">
      <div class="sec-head" style="margin-bottom:8px">
        <h3 style="margin:0">Hồ sơ nhân vật cố định (RAG mặc định)</h3>
        <span class={`tag ${aiOn ? "ok" : "bad"}`}>{aiOn ? "Đang hoạt động" : "Đang tắt AI"}</span>
      </div>
      <p class="muted sec-sub" style="margin-bottom:10px">
        Nhân vật và cách xưng hô được cố định trực tiếp từ file RAG mặc định <code>{meta.source}</code> — không cần chỉnh sửa thủ công.
      </p>

      <div class="grid2" style="margin-bottom:10px">
        <div class="tg-who">
          <div>
            <div class="muted">Nhân vật</div>
            <b>{meta.name} (Chainsaw Man)</b>
            <div class="muted">Quỷ Bom · Crossroads Café</div>
          </div>
        </div>
        <div class="tg-who">
          <div>
            <div class="muted">Người dùng & Mối quan hệ</div>
            <b>{meta.user_name} · Người yêu</b>
            <div class="muted">Xưng “{meta.pronouns.me}” · gọi “{meta.pronouns.you}”</div>
          </div>
        </div>
      </div>

      <div class="row" style="gap:6px;margin-bottom:10px">
        <span class="tag">RAG version: {meta.version}</span>
        <span class="tag">{meta.lore_count} đoạn lore & mẫu giọng</span>
        <span class="tag">Cố định</span>
      </div>

      <div class="board-prompt-box" style="margin-top:0">
        <b>Tính cách & Tiểu sử cốt lõi:</b> Ngọt ngào, tinh nghịch, hay trêu nhẹ làm anh {meta.user_name} bối rối, đôi lúc thoáng nét trầm buồn về quá khứ cô độc ở Liên Xô và luôn khao khát cuộc sống bình yên tại Crossroads Café bên cạnh {meta.user_name}. Khi anh mệt hoặc buồn thì rất dịu dàng, quan tâm như người yêu thật sự; khi nhờ việc hay hỏi kiến thức/code vẫn trả lời chính xác, rõ ràng.
      </div>
    </div>
  );
}
