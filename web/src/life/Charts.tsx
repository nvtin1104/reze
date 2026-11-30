import { useEffect, useRef } from "preact/hooks";
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  Legend,
  LinearScale,
  Tooltip,
} from "chart.js";
import { vnd, vndShort } from "./types";

Chart.register(ArcElement, BarController, BarElement, CategoryScale, DoughnutController, Legend, LinearScale, Tooltip);

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export function DonutChart({ labels, values, colors }: { labels: string[]; values: number[]; colors: string[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !values.length) return;
    const fg = cssVar("--fg", "#F8F9FA");
    const card = cssVar("--card", "#2B1B3D");
    const chart = new Chart(el, {
      type: "doughnut",
      data: {
        labels,
        datasets: [{ data: values, backgroundColor: colors, borderWidth: 2, borderColor: card }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "64%",
        plugins: {
          legend: {
            position: "right",
            labels: { color: fg, boxWidth: 10, padding: 10, font: { size: 12, family: "Figtree, sans-serif" } },
          },
          tooltip: {
            callbacks: { label: (ctx) => ` ${ctx.label}: ${vnd(Number(ctx.raw))}` },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [labels.join("|"), values.join("|")]);

  if (!values.length) return <div class="muted flex h-60 items-center justify-center">Chưa có dữ liệu chi tiêu</div>;
  return <div class="relative h-60 w-full"><canvas ref={ref} /></div>;
}

export function BarChart({ labels, values, color }: { labels: string[]; values: number[]; color?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !values.length) return;
    const muted = cssVar("--muted", "#787774");
    const line = cssVar("--line", "rgba(55, 53, 47, 0.12)");
    const accent = color || cssVar("--accent", "#2383E2");
    const chart = new Chart(el, {
      type: "bar",
      data: {
        labels,
        datasets: [{ data: values, backgroundColor: accent, borderRadius: 6, maxBarThickness: 30 }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: { label: (ctx) => ` ${vnd(Number(ctx.raw))}` } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: muted, font: { size: 11 } } },
          y: {
            grid: { color: line },
            ticks: { color: muted, font: { size: 11 }, callback: (v) => vndShort(Number(v)) },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [labels.join("|"), values.join("|"), color]);

  if (!values.length) return <div class="muted flex h-60 items-center justify-center">Chưa có dữ liệu</div>;
  return <div class="relative h-60 w-full"><canvas ref={ref} /></div>;
}

export function CompareBarChart({
  labels,
  curValues,
  prevValues,
  curLabel,
  prevLabel,
}: {
  labels: string[];
  curValues: number[];
  prevValues: number[];
  curLabel: string;
  prevLabel: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !labels.length) return;
    const fg = cssVar("--fg", "#F8F9FA");
    const muted = cssVar("--muted", "#C4B5D6");
    const line = cssVar("--line", "#432B5E");
    const accent = cssVar("--accent", "#A855F7");
    const chart = new Chart(el, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: curLabel, data: curValues, backgroundColor: accent, borderRadius: 5, maxBarThickness: 24 },
          { label: prevLabel, data: prevValues, backgroundColor: line, borderRadius: 5, maxBarThickness: 24 },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "top", labels: { color: fg, boxWidth: 10, font: { size: 12 } } },
          tooltip: { callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${vnd(Number(ctx.raw))}` } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: muted, font: { size: 11 } } },
          y: {
            grid: { color: line },
            ticks: { color: muted, font: { size: 11 }, callback: (v) => vndShort(Number(v)) },
          },
        },
      },
    });
    return () => chart.destroy();
  }, [labels.join("|"), curValues.join("|"), prevValues.join("|")]);

  if (!labels.length) return <div class="muted flex h-64 items-center justify-center">Chưa có dữ liệu so sánh</div>;
  return <div class="relative h-64 w-full"><canvas ref={ref} /></div>;
}
