import Link from "next/link";

export default function NotFound() {
  return (
    <div className="page narrow" style={{ paddingTop: 80 }}>
      <div className="eyebrow">404</div>
      <h1 className="page-title">That record does not exist</h1>
      <p className="page-desc">
        The record may belong to another organization, may have been removed from this workspace, or
        the link may be incorrect. No financial data was changed.
      </p>
      <div className="form-actions">
        <Link className="btn btn-primary" href="/">Return to overview</Link>
        <Link className="btn" href="/reconciliation">Open reconciliation</Link>
      </div>
    </div>
  );
}
