import type { ReactNode } from "react";
import Link from "next/link";
import { formatMinor } from "@/lib/money";
import { formatDate } from "@/lib/format";

export function Money({
  minor,
  currency = "USD",
  className = "",
  withCurrency = false,
  showSign = false,
}: {
  minor: number;
  currency?: string;
  className?: string;
  withCurrency?: boolean;
  showSign?: boolean;
}) {
  const negative = minor < 0;
  const text = formatMinor(Math.abs(minor), currency);
  return (
    <span className={`tabular ${className}`}>
      {negative ? "−" : showSign && minor > 0 ? "+" : ""}
      {text}
      {withCurrency ? <span className="faint tiny"> {currency}</span> : null}
    </span>
  );
}

export type Tone = "green" | "amber" | "red" | "blue" | "gray" | "slate";

export function toneForStatus(status: string): Tone {
  const map: Record<string, Tone> = {
    active: "green",
    paid: "green",
    credited: "blue",
    matched: "green",
    confirmed: "green",
    resolved: "green",
    valid: "green",
    allocated: "green",
    issued: "blue",
    open: "amber",
    partially_paid: "amber",
    partially_allocated: "amber",
    partially_refunded: "amber",
    unallocated: "amber",
    preview_ready: "blue",
    in_review: "blue",
    overdue: "red",
    critical: "red",
    invalid: "red",
    reversed: "red",
    cancelled: "gray",
    dismissed: "gray",
    draft: "gray",
    archived: "gray",
    uploaded: "gray",
    excluded: "gray",
    duplicate: "amber",
    refunded: "blue",
    auto: "blue",
    manual: "gray",
    succeeded: "green",
  };
  return map[status] ?? "gray";
}

export function Badge({
  children,
  tone,
  dot = false,
}: {
  children: ReactNode;
  tone?: Tone;
  dot?: boolean;
}) {
  return (
    <span className={`badge badge-${tone ?? "gray"}`}>
      {dot ? <span className="dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function StatusBadge({ status, label }: { status: string; label?: string }) {
  const text = label ?? status.replace(/_/g, " ");
  return (
    <Badge tone={toneForStatus(status)} dot>
      <span style={{ textTransform: "capitalize" }}>{text}</span>
    </Badge>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
        <h1 className="page-title">{title}</h1>
        {description ? <p className="page-desc">{description}</p> : null}
      </div>
      {actions ? <div className="head-actions">{actions}</div> : null}
    </header>
  );
}

export function Stat({
  label,
  value,
  foot,
  tone,
}: {
  label: string;
  value: ReactNode;
  foot?: ReactNode;
  tone?: "negative" | "positive";
}) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${tone === "negative" ? "negative" : ""}`}>{value}</div>
      {foot ? <div className="stat-foot">{foot}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  text,
  action,
  mark = "∅",
}: {
  title: string;
  text?: string;
  action?: ReactNode;
  mark?: string;
}) {
  return (
    <div className="empty">
      <div className="empty-mark" aria-hidden="true">{mark}</div>
      <div className="empty-title">{title}</div>
      {text ? <p className="empty-text">{text}</p> : null}
      {action ? <div style={{ marginTop: 14 }}>{action}</div> : null}
    </div>
  );
}

export interface TabItem {
  href: string;
  label: string;
  count?: number | string;
  active: boolean;
}

export function Tabs({ items, label }: { items: TabItem[]; label: string }) {
  return (
    <nav className="filter-tabs" aria-label={label}>
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={`filter-tab ${item.active ? "active" : ""}`}
          aria-current={item.active ? "page" : undefined}
        >
          {item.label}
          {item.count !== undefined ? <span className="count">{item.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

export function Pagination({
  path,
  params,
  page,
  totalPages,
  total,
}: {
  path: string;
  params: Record<string, string | undefined>;
  page: number;
  totalPages: number;
  total: number;
}) {
  const make = (target: number) => {
    const sp = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== "") sp.set(key, value);
    }
    sp.set("page", String(target));
    return `${path}?${sp.toString()}`;
  };
  return (
    <div className="pagination">
      <span>
        {total.toLocaleString("en-US")} record{total === 1 ? "" : "s"} · page {page} of {totalPages}
      </span>
      <span className="pages">
        {page > 1 ? <Link href={make(page - 1)}>Previous</Link> : <span className="disabled">Previous</span>}
        <span className="current">{page}</span>
        {page < totalPages ? <Link href={make(page + 1)}>Next</Link> : <span className="disabled">Next</span>}
      </span>
    </div>
  );
}

export function BarChart({
  points,
  currency,
  height = 170,
  label,
}: {
  points: Array<{ label: string; value: number; caption?: string }>;
  currency: string;
  height?: number;
  label: string;
}) {
  if (!points.length) return <EmptyState title="No activity in this period" text="Collections will appear here once payments are recorded." />;
  const width = 760;
  const padding = { top: 12, right: 8, bottom: 24, left: 8 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const max = Math.max(...points.map((p) => p.value), 1);
  const step = innerW / points.length;
  const barW = Math.max(2, Math.min(26, step * 0.58));
  const showEvery = Math.max(1, Math.ceil(points.length / 8));
  return (
    <figure style={{ margin: 0 }}>
      <svg
        className="chart"
        viewBox={`0 0 ${width} ${height + 6}`}
        role="img"
        aria-label={`${label}: ${points.length} periods, maximum ${formatMinor(max, currency)} ${currency}`}
      >
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={f}
            className="grid-line"
            x1={padding.left}
            x2={width - padding.right}
            y1={padding.top + innerH * (1 - f)}
            y2={padding.top + innerH * (1 - f)}
          />
        ))}
        {points.map((point, i) => {
          const h = Math.round((point.value / max) * innerH);
          const x = padding.left + i * step + (step - barW) / 2;
          const y = padding.top + innerH - h;
          return (
            <g key={`${point.label}-${i}`}>
              <rect
                className="bar"
                x={x}
                y={y}
                width={barW}
                height={Math.max(h, point.value > 0 ? 2 : 0)}
                rx={1.5}
              >
                <title>{`${point.label}: ${formatMinor(point.value, currency)} ${currency}${point.caption ? ` — ${point.caption}` : ""}`}</title>
              </rect>
              {i % showEvery === 0 ? (
                <text className="axis-label" x={x + barW / 2} y={height + 8} textAnchor="middle">
                  {point.label}
                </text>
              ) : null}
            </g>
          );
        })}
        <line
          className="grid-line"
          x1={padding.left}
          x2={width - padding.right}
          y1={padding.top + innerH}
          y2={padding.top + innerH}
        />
      </svg>
      <figcaption className="visually-hidden">
        {points.map((p) => `${p.label}: ${formatMinor(p.value, currency)} ${currency}`).join("; ")}
      </figcaption>
    </figure>
  );
}

export function BarList({
  rows,
  currency,
}: {
  rows: Array<{ label: string; value: number; tone?: "amber" | "red" }>;
  currency: string;
}) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="bar-list">
      {rows.map((row) => (
        <div className="bar-row" key={row.label}>
          <span className="faint">{row.label}</span>
          <span className="bar-track">
            <span
              className={`bar-fill ${row.tone ?? ""}`}
              style={{ width: `${Math.max(row.value > 0 ? 2 : 0, (row.value / max) * 100)}%` }}
            />
          </span>
          <span className="bar-value">{formatMinor(row.value, currency)}</span>
        </div>
      ))}
    </div>
  );
}

export function KeyValue({ rows }: { rows: Array<{ k: string; v: ReactNode }> }) {
  return (
    <dl className="kv-grid">
      {rows.map((row) => (
        <div className="field" key={row.k}>
          <dt className="k">{row.k}</dt>
          <dd className="v" style={{ margin: 0 }}>{row.v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DateText({ value }: { value?: string | null }) {
  if (!value) return <span className="faint">—</span>;
  return <time dateTime={value}>{formatDate(value)}</time>;
}
