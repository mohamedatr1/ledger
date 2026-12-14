"use client";

import { useState } from "react";
import { CopyButton } from "@/components/PrintButton";

export function SecretValue({ value }: { value: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="row" style={{ gap: 8, minWidth: 0, flexWrap: "wrap" }}>
      <span className="mono tiny" style={{ wordBreak: "break-all", maxWidth: "100%" }}>
        {visible ? value : "•".repeat(Math.min(32, Math.max(16, value.length)))}
      </span>
      <button type="button" className="btn btn-sm" onClick={() => setVisible((v) => !v)}>
        {visible ? "Hide" : "Reveal"}
      </button>
      <CopyButton value={value} label="Copy" />
    </span>
  );
}
