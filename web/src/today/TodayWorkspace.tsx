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

const paneIndex = (p: Pane) => (p === "tasks" ? 0 : p === "hub" ? 1 : 2);
const indexPane = (i: number): Pane => (i <= 0 ? "tasks" : i === 1 ? "hub" : "spend");

function parsePane(sub?: string): Pane {
  if (sub === "tasks" || sub === "todos") return "tasks";
  if (sub === "spend" || sub === "expenses" || sub === "overview") return "spend";
  if (sub === "wallets" || sub === "stats") return "spend";
  return "hub";
}

export default function TodayWorkspace({
  sub,
  onSub,
  onGo,
}: {
  sub?: string;
  onSub: (s: string) => void;
  onGo: (tab: string) => void;
}) {
  const pane = parsePane(sub);
  const scroller = useRef<HTMLDivElement>(null);
  const [summary, setSummary] = useState<LifeSummary | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [walletId, setWalletId] = useState<number | null>(null);
  const [todos, setTodos] = useState<TodayTodo[]>([]);
  const [fabOpen, setFabOpen] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [detail, setDetail] = useState<TodayTodo | null>(null);
  const [tick, setTick] = useState(0);
  const syncing = useRef(false);

  const refresh = () => setTick((n) => n + 1);

  useEffect(() => {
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
  }, [tick]);

  // Sync scroll position when hash pane changes
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const i = paneIndex(pane);
    const target = i * el.clientWidth;
    if (Math.abs(el.scrollLeft - target) > 8) {
      syncing.current = true;
      el.scrollTo({ left: target, behavior: "smooth" });
      setTimeout(() => { syncing.current = false; }, 400);
    }
  }, [pane]);

  // Initial center on hub
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollLeft = paneIndex(pane) * el.clientWidth;
  }, []);

  const onScroll = () => {
    if (syncing.current) return;
    const el = scroller.current;
    if (!el) return;
    const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
    const next = indexPane(i);
    if (next !== pane) {
      onSub(next === "hub" ? "" : next);
    }
  };

  const openSheet = (s: Sheet) => {
    setFabOpen(false);
    setSheet(s);
  };

  return (
    <div class="today-ws">
      <div class="today-dots" aria-hidden="true">
        <i class={pane === "tasks" ? "on" : ""} />
        <i class={pane === "hub" ? "on" : ""} />
        <i class={pane === "spend" ? "on" : ""} />
      </div>
      <p class="pager-hint">Vuốt sang trái: Công việc · Vuốt sang phải: Chi tiêu</p>
      <div class="today-pager" ref={scroller} onScroll={onScroll}>
        <section class="today-pane" aria-label="Công việc">
          <TasksPane refreshKey={tick} onChanged={refresh} onOpen={setDetail} />
        </section>
        <section class="today-pane" aria-label="Hôm nay">
          <div class="bento">
            <div class="page-head" style="margin-bottom:0">
              <h2 style="font-size:24px;margin:0">Hôm nay</h2>
            </div>
            <BudgetBento summary={summary} />
            <TodayTasks todos={todos} onChange={refresh} onOpen={setDetail} />
          </div>
        </section>
        <section class="today-pane" aria-label="Chi tiêu">
          <SpendPane
            refreshKey={tick}
            onGoWallets={() => onGo("life/wallets")}
            onGoStats={() => onGo("life/stats")}
          />
        </section>
      </div>

      <FabMenu
        open={fabOpen}
        onToggle={() => setFabOpen((v) => !v)}
        onExpense={() => openSheet("expense")}
        onTask={() => openSheet("task")}
      />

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
