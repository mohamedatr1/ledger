"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Capability } from "@/lib/rbac";
import { Icon, type IconName } from "@/components/icons";
import { SignOutButton } from "@/components/SignOutButton";

interface NavItem {
  href: string;
  label: string;
  icon: IconName;
  capability?: Capability;
  badge?: number;
}

export function Sidebar({
  user,
  orgName,
  exceptionCount,
  capabilities,
}: {
  user: { name: string; email: string; role: string };
  orgName: string;
  exceptionCount: number;
  capabilities: Capability[];
}) {
  const pathname = usePathname();
  const allowed = new Set(capabilities);

  const groups: Array<{ label?: string; items: NavItem[] }> = [
    { items: [{ href: "/", label: "Overview", icon: "overview" }] },
    {
      label: "Receivables",
      items: [
        { href: "/customers", label: "Customers", icon: "customers", capability: "customers:read" },
        { href: "/accounts", label: "Accounts", icon: "payments", capability: "customers:read" },
        { href: "/invoices", label: "Invoices", icon: "invoices", capability: "invoices:read" },
      ],
    },
    {
      label: "Cash operations",
      items: [
        { href: "/payments", label: "Payments", icon: "payments", capability: "payments:read" },
        { href: "/imports", label: "Imports", icon: "imports", capability: "imports:read" },
        {
          href: "/reconciliation",
          label: "Reconciliation",
          icon: "reconciliation",
          capability: "reconciliation:read",
        },
      ],
    },
    {
      label: "Governance",
      items: [
        {
          href: "/exceptions",
          label: "Exceptions",
          icon: "exceptions",
          capability: "exceptions:read",
          badge: exceptionCount,
        },
        { href: "/reports", label: "Reports", icon: "reports", capability: "reports:read" },
        { href: "/audit", label: "Audit history", icon: "audit", capability: "audit:read" },
      ],
    },
    {
      label: "Administration",
      items: [
        { href: "/settings", label: "Settings", icon: "settings", capability: "org:read" },
        { href: "/organizations", label: "Organizations", icon: "organizations" },
      ],
    },
  ];

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <aside className="sidebar" aria-label="Primary navigation">
      <Link href="/" className="brand">
        <span className="brand-mark" aria-hidden="true">L</span>
        <span>
          <span className="brand-name">Ledger</span>
          <span className="brand-sub">Financial operations</span>
        </span>
      </Link>
      <nav className="nav">
        {groups.map((group, gi) => {
          const items = group.items.filter((item) => !item.capability || allowed.has(item.capability));
          if (items.length === 0) return null;
          return (
            <div className="nav-group" key={group.label ?? `group-${gi}`}>
              {group.label ? <div className="nav-label">{group.label}</div> : null}
              {items.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`nav-link ${isActive(item.href) ? "active" : ""}`}
                  aria-current={isActive(item.href) ? "page" : undefined}
                >
                  <Icon name={item.icon} />
                  <span>{item.label}</span>
                  {item.badge ? (
                    <span className="nav-attention" title="Open exceptions require review" aria-hidden="true" />
                  ) : null}
                </Link>
              ))}
            </div>
          );
        })}
      </nav>
      <div className="sidebar-foot">
        <div className="user-chip">
          <span className="avatar" aria-hidden="true">
            {user.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join("")}
          </span>
          <span>
            <span className="user-name" style={{ display: "block" }}>{user.name}</span>
            <span className="user-role">{user.role} · {orgName}</span>
          </span>
        </div>
        <SignOutButton />
      </div>
    </aside>
  );
}
