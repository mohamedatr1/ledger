export default function Loading() {
  return (
    <div className="page" aria-busy="true" aria-live="polite">
      <div className="skeleton" style={{ width: 120, height: 10, marginBottom: 12 }} />
      <div className="skeleton" style={{ width: 340, height: 34, marginBottom: 22 }} />
      <div className="stat-grid">
        {[0, 1, 2, 3].map((i) => (
          <div className="stat" key={i}>
            <div className="skeleton" style={{ width: 90, height: 9 }} />
            <div className="skeleton" style={{ width: 150, height: 26, marginTop: 12 }} />
            <div className="skeleton" style={{ width: 110, height: 9, marginTop: 10 }} />
          </div>
        ))}
      </div>
      <div className="panel" style={{ padding: 18 }}>
        <div className="skeleton" style={{ width: "100%", height: 160 }} />
      </div>
      <span className="visually-hidden">Loading</span>
    </div>
  );
}
