import { Icon } from "../Icon";

export function FabMenu({
  open,
  onToggle,
  onExpense,
  onTask,
}: {
  open: boolean;
  onToggle: () => void;
  onExpense: () => void;
  onTask: () => void;
}) {
  return (
    <div class="fab-wrap">
      {open && (
        <div class="fab-menu">
          <button type="button" class="fab-opt expense" onClick={onExpense}>
            <Icon name="wallet" size={14} /> Thêm Chi tiêu
          </button>
          <button type="button" class="fab-opt task" onClick={onTask}>
            <Icon name="todo" size={14} /> Thêm Công việc
          </button>
        </div>
      )}
      <button
        type="button"
        class={`fab ${open ? "open" : ""}`}
        onClick={onToggle}
        aria-label={open ? "Đóng" : "Thêm mới"}
        aria-expanded={open}
      >
        <Icon name="plus" size={20} />
      </button>
    </div>
  );
}
