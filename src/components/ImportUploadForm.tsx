"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiRequest, describeError } from "@/lib/client";

export function ImportUploadForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  // A file can be selected before React hydrates (automation and very fast
  // users). The DOM keeps the selection but no change event is delivered to
  // the handler, so adopt any existing selection after mount.
  useEffect(() => {
    const selected = inputRef.current?.files?.[0];
    if (selected) setFile(selected);
  }, []);

  async function submit() {
    if (!file) {
      setErrors(["Choose a CSV file to upload"]);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setErrors(["File exceeds the 5 MB limit"]);
      return;
    }
    setPending(true);
    setErrors([]);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const result = await apiRequest<{ importId: string; needsMapping: boolean }>("/api/v1/imports", {
        method: "POST",
        formData,
      });
      router.push(`/imports/${result.importId}`);
      router.refresh();
    } catch (err) {
      setErrors(describeError(err));
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {errors.length > 0 ? (
        <div className="alert alert-error" role="alert" style={{ marginBottom: 12 }}>
          <div>
            <div className="alert-title">Upload rejected</div>
            <ul>{errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          </div>
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="statement-file">Bank statement CSV</label>
        <input
          id="statement-file"
          ref={inputRef}
          type="file"
          accept=".csv,.tsv,.txt,text/csv"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          required
        />
        <span className="hint">
          UTF-8 CSV up to 5 MB and 5,000 data rows. A header row is detected automatically; columns are mapped
          on the next screen before anything is imported.
        </span>
      </div>
      {file ? (
        <div className="alert alert-info" style={{ marginTop: 12 }}>
          <div>
            <strong>{file.name}</strong> · {(file.size / 1024).toFixed(1)} KB. The file is parsed and validated in a
            preview; no financial records are created until you confirm.
          </div>
        </div>
      ) : null}
      <div className="form-actions">
        <button className="btn btn-primary" type="submit" disabled={pending || !file}>
          {pending ? "Uploading…" : "Upload and parse"}
        </button>
      </div>
    </form>
  );
}
