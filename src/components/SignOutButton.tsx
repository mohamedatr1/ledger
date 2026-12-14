"use client";

import { useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function SignOutButton() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signOut() {
    setPending(true);
    try {
      await apiRequest("/api/v1/auth/logout", { method: "POST", body: {} });
      window.location.assign("/login");
    } catch (err) {
      setError(describeError(err)[0]);
      setPending(false);
    }
  }
  return (
    <div>
      <button type="button" className="btn btn-signout" onClick={signOut} disabled={pending}>
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {error ? <span className="tiny" style={{ color: "#f0b9ae" }}>{error}</span> : null}
    </div>
  );
}
