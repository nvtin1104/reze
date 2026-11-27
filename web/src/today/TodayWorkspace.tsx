import { useEffect, useRef, useState } from "preact/hooks";
import { api } from "../api";
import { curMonth, LifeSummary } from "../life/types";
import { BudgetBento } from "./BudgetBento";
import { ExpenseQuickAdd } from "./ExpenseQuickAdd";
import { FabMenu } from "./FabMenu";
import { SpendPane } from "./SpendPane";
import { TaskQuickAdd } from "./TaskQuickAdd";
import { TaskDetail, TodayTasks, TodayTodo } from "./TodayTasks";
import { TasksPane } from "./TasksPane";

type Pane = "tasks" | "hub" | "spend";
type Sheet = null | "expense" | "task";

const ORDER: Pane[] = ["tasks", "hub", "spend"];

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
  const touchX = useRef<number | null>(null);
  const touchY = useRef<number | null>(null);

  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
    if (!active) return;
    api<LifeSummary & { meta?: { categories: string[] } }>(`/api/life/summary?month=${curMonth()}`)
      .then((s) => {
        setSummary(s);
        if (s.meta?.categories) setCategories(s.meta.categories);
        const w = s.wallets?.find((x) => !x.is_debt) || s.wallets?.[0];
        if (w) setWalletId(w.id);
      })
      .catch(() => setSummary(null));
    api<{ todos: TodayTodo[] }>("/api/todos?filter=today")
      .then((r) => setTodos(r.todos))
      .catch(() => setTodos([]));
  }, [tick, active]);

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
      <div class="today-dots" role="tablist" aria-label="Chế độ Hôm nay">
        {ORDER.map((p) => (
          <button
            key={p}
            type="button"
            class={pane === p ? "on" : ""}
            aria-label={p === "tasks" ? "Công việc" : p === "hub" ? "Hôm nay" : "Chi tiêu"}
            aria-selected={pane === p}
            onClick={() => goPane(p)}
          />
        ))}
      </div>
      <p class="pager-hint">Vuốt sang trái: Chi tiêu · Vuốt sang phải: Công việc</p>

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
              <h2 style="font-size:24px;margin:0">Hôm nay</h2>
            </div>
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
