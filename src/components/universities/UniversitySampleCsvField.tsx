import { useRef, useState } from "react";
import { Download, Upload, X } from "lucide-react";

interface Props {
  content: string;
  onChange: (content: string) => void;
  universityName: string;
}

export function UniversitySampleCsvField({ content, onChange, universityName }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");

  const upload = async (file?: File) => {
    if (!file) return;
    if (!/\.csv$/i.test(file.name) || file.size > 2 * 1024 * 1024) {
      setError("Choose a .csv file smaller than 2 MB.");
      return;
    }
    try {
      const text = await file.text();
      if (!text.trim()) throw new Error("The CSV file is empty.");
      onChange(text);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read the CSV file.");
    }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(universityName || "university").replace(/[^a-z0-9_-]/gi, "_")}_sample.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return <section className="rounded-xl border border-primary/20 bg-primary/5 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="font-medium text-foreground">Lead upload sample CSV</h3>
        <p className="mt-1 text-sm text-muted-foreground">Upload the university’s template. Your team can download it on the Lead Push page.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="inline-flex items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm font-medium hover:bg-muted" onClick={() => inputRef.current?.click()}>
          <Upload className="h-4 w-4" /> {content ? "Replace CSV" : "Upload sample CSV"}
        </button>
        {content && <button type="button" className="inline-flex items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm font-medium hover:bg-muted" onClick={download}>
          <Download className="h-4 w-4" /> Download
        </button>}
        {content && <button type="button" className="inline-flex items-center gap-1 rounded-lg px-2 py-2 text-sm text-destructive hover:bg-destructive/10" onClick={() => { onChange(""); setError(""); }}>
          <X className="h-4 w-4" /> Remove
        </button>}
      </div>
    </div>
    <input ref={inputRef} type="file" accept=".csv,text/csv" className="hidden" aria-label="Upload lead sample CSV" onChange={(event) => {
      void upload(event.target.files?.[0]);
      event.target.value = "";
    }} />
    {content && <p role="status" className="mt-2 text-xs font-medium text-emerald-700">Sample CSV ready · {(new Blob([content]).size / 1024).toFixed(1)} KB</p>}
    {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
  </section>;
}
