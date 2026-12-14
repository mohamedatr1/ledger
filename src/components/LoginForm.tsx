"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function LoginForm({ showDemoCredentialHint }: { showDemoCredentialHint: boolean }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setErrors([]);
    try {
      await apiRequest("/api/v1/auth/login", {
        method: "POST",
        body: { email, password },
      });
      router.push("/");
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
      setPending(false);
    }
  }

  return (
    <div className="login-card">
      <div className="eyebrow">Operations console</div>
      <h1>Sign in to Ledger</h1>
      <p className="sub">
        Reconciled books, controlled access, and an audit trail your finance team can defend.
      </p>
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert" style={{ marginBottom: 14 }}>
          <div>
            <div className="alert-title">Sign-in failed</div>
            <ul>
              {errors.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
      <form onSubmit={submit}>
        <div className="stack" style={{ gap: 14 }}>
          <div className="field">
            <label htmlFor="email">Work email</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••"
            />
          </div>
          <button className="btn btn-primary btn-lg" type="submit" disabled={pending} style={{ width: "100%" }}>
            {pending ? "Signing in…" : "Sign in"}
          </button>
        </div>
      </form>
      <div className="demo-creds">
        <strong>Demo workspace</strong> — owner <span className="mono">ada@northwind.test</span> ·
        password <span className="mono">ledger-demo-2026</span>
        <button
          type="button"
          className="btn-link"
          style={{ marginLeft: 6, fontSize: 11 }}
          onClick={() => {
            setEmail("ada@northwind.test");
            setPassword("ledger-demo-2026");
          }}
        >
          Fill credentials
        </button>
      </div>
      <p className="login-bottom">
        This is a demonstration environment. Do not enter real card numbers or bank credentials.
      </p>
    </div>
  );
}
