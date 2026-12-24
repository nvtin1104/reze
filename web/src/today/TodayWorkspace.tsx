import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { Icon, IconName } from "../Icon";
import { curMonth, LifeSummary } from "../life/types";
import { LoadError } from "../toast";
import { BudgetBento } from "./BudgetBento";
import { ExpenseQuickAdd } from "./ExpenseQuickAdd";
import { FabMenu } from "./FabMenu";
import { SpendPane } from "./SpendPane";
import { TaskQuickAdd } from "./TaskQuickAdd";
import { TaskDetail, TodayTasks, TodayTodo } from "./TodayTasks";
import { TasksPane } from "./TasksPane";

type Pane = "tasks" | "hub" | "spend";
type Sheet = null | "expense" | "task";

const ORDER: Pane[] = ["hub", "tasks", "spend"];
const VIEW_TABS: { id: Pane; label: string; icon: IconName }[] = [
  { id: "hub", label: "Hôm nay", icon: "sparkle" },
  { id: "tasks", label: "Công việc", icon: "todo" },
  { id: "spend", label: "Chi tiêu", icon: "wallet" },
];

function parsePane(sub?: string): Pane {
  if (sub === "tasks" || sub === "todos") return "tasks";
  if (sub === "spend" || sub === "expenses" || sub === "overview") return "spend";
  if (sub === "wallets" || sub === "stats") return "spend";
  return "hub";
}

function paneHash(p: Pane) {
  return p === "hub" ? "" : p;
}

export default function TodayWorkspace({
  active = true,
  sub,
  onSub,
  onGo,
}: {
  active?: boolean;
  sub?: string;
  onSub: (s: string) => void;
  onGo: (tab: string) => void;
}) {
  const pane = parsePane(sub);
  const [summary, setSummary] = useState<LifeSummary | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [walletId, setWalletId] = useState<number | null>(null);
  const [todos, setTodos] = useState<TodayTodo[]>([]);
  const [fabOpen, setFabOpen] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [detail, setDetail] = useState<TodayTodo | null>(null);
  const [tick, setTick] = useState(0);
  const [err, setErr] = useState("");
  const touchX = useRef<number | null>(null);
  const touchY = useRef<number | null>(null);

  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
    api<LifeSummary & { meta?: { categories: string[]; default_wallet_id: number | null } }>(`/api/life/summary?month=${curMonth()}`)
      .then((s) => {
        setSummary(s);
        if (s.meta?.categories) setCategories(s.meta.categories);
        setWalletId(s.meta?.default_wallet_id ?? s.wallets?.[0]?.id ?? null);
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));
    api<{ todos: TodayTodo[] }>("/api/todos?filter=today")
      .then((r) => setTodos(r.todos))
      .catch((e) => setErr((e as Error).message));
  }, [tick]);
  // Back on this tab: the other panes reload too, the bot may have written something meanwhile.
  const first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else if (active) refresh(); }, [active]);
  useEffect(() => {
    const f = () => { if (active && !document.hidden) refresh(); };
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, [active]);

  const goPane = (p: Pane) => onSub(paneHash(p));

  const onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0];
    touchX.current = t.clientX;
    touchY.current = t.clientY;
  };
  const onTouchEnd = (e: TouchEvent) => {
    if (touchX.current == null || touchY.current == null) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchX.current;
    const dy = t.clientY - touchY.current;
    touchX.current = null;
    touchY.current = null;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    const i = ORDER.indexOf(pane);
    if (dx < 0 && i < ORDER.length - 1) goPane(ORDER[i + 1]); // swipe left → next
    if (dx > 0 && i > 0) goPane(ORDER[i - 1]); // swipe right → prev
  };

  const openSheet = (s: Sheet) => {
    setFabOpen(false);
    setSheet(s);
  };

  return (
    <div class="today-ws">
      <div class="today-tabs-bar">
        <div class="today-tabs" role="tablist" aria-label="Chế độ Hôm nay">
          {VIEW_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              class={`today-tab ${pane === t.id ? "on" : ""}`}
              aria-selected={pane === t.id}
              onClick={() => goPane(t.id)}
            >
              <Icon name={t.icon} size={13} /> {t.label}
            </button>
          ))}
        </div>
      </div>

      <div
        class="today-pager"
        onTouchStart={onTouchStart as any}
        onTouchEnd={onTouchEnd as any}
      >
        <section
          class={`today-pane ${pane === "tasks" ? "is-active" : ""}`}
          aria-hidden={pane !== "tasks"}
          aria-label="Công việc"
        >
          <TasksPane refreshKey={tick} onChanged={refresh} onOpen={setDetail} />
        </section>
        <section
          class={`today-pane ${pane === "hub" ? "is-active" : ""}`}
          aria-hidden={pane !== "hub"}
          aria-label="Hôm nay"
        >
          <div class="bento">
            <div class="page-head" style="margin-bottom:0">
              <h2>Hôm nay</h2>
            </div>
            {err && <LoadError text={err} onRetry={refresh} />}
            <BudgetBento summary={summary} />
            <TodayTasks todos={todos} onChange={refresh} onOpen={setDetail} />
          </div>
        </section>
        <section
          class={`today-pane ${pane === "spend" ? "is-active" : ""}`}
          aria-hidden={pane !== "spend"}
          aria-label="Chi tiêu"
        >
          <SpendPane
            refreshKey={tick}
            onGoWallets={() => onGo("life/wallets")}
            onGoStats={() => onGo("life/stats")}
          />
        </section>
      </div>

      {active && (
        <FabMenu
          open={fabOpen}
          onToggle={() => setFabOpen((v) => !v)}
          onExpense={() => openSheet("expense")}
          onTask={() => openSheet("task")}
        />
      )}

      {sheet === "expense" && (
        <ExpenseQuickAdd
          categories={categories}
          walletId={walletId}
          onClose={() => setSheet(null)}
          onSaved={refresh}
        />
      )}
      {sheet === "task" && (
        <TaskQuickAdd onClose={() => setSheet(null)} onSaved={refresh} />
      )}
      {detail && (
        <TaskDetail todo={detail} onClose={() => setDetail(null)} onChanged={refresh} />
      )}
    </div>
  );
}
