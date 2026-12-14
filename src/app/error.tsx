"use client";

import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="page narrow" style={{ paddingTop: 80 }}>
      <div className="eyebrow">Unexpected error</div>
      <h1 className="page-title">This view could not be completed</h1>
      <p className="page-desc">
        The request was not applied. Financial operations are transactional, so no partial change
        should have been written. The error reference below helps trace the failure.
      </p>
      <div className="alert alert-error" style={{ marginTop: 18 }}>
        <div>
          <div className="alert-title">{error.message || "Unhandled application error"}</div>
          {error.digest ? <div className="tiny mono">digest: {error.digest}</div> : null}
        </div>
      </div>
      <div className="form-actions">
        <button className="btn btn-primary" onClick={reset}>Try again</button>
        <Link className="btn" href="/">Return to overview</Link>
      </div>
    </div>
  );
}
