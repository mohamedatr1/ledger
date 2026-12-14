"use client";

import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function OrgSwitcher({
  orgs,
  currentOrgId,
}: {
  orgs: Array<{ id: string; name: string; role: string }>;
  currentOrgId: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(orgId: string) {
    if (orgId === currentOrgId) return;
    setPending(true);
    setError(null);
    try {
      await apiRequest("/api/v1/session/org", { method: "POST", body: { orgId } });
      window.location.assign("/");
    } catch (err) {
      setError(describeError(err)[0]);
      setPending(false);
    }
  }

  return (
    <div className="org-switcher">
      <label htmlFor="org-switcher">Organization</label>
      <select
        id="org-switcher"
        value={currentOrgId}
        disabled={pending}
        onChange={(event) => change(event.target.value)}
      >
        {orgs.map((org) => (
          <option key={org.id} value={org.id}>
            {org.name} ({org.role})
          </option>
        ))}
      </select>
      {error ? <span className="tiny" style={{ color: "var(--danger)" }} role="alert">{error}</span> : null}
    </div>
  );
}
