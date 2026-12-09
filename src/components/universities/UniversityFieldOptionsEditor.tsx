import { PayloadField } from "./PayloadFieldsEditor";

const INDIAN_STATES = "Andhra Pradesh|Arunachal Pradesh|Assam|Bihar|Chhattisgarh|Goa|Gujarat|Haryana|Himachal Pradesh|Jharkhand|Karnataka|Kerala|Madhya Pradesh|Maharashtra|Manipur|Meghalaya|Mizoram|Nagaland|Odisha|Punjab|Rajasthan|Sikkim|Tamil Nadu|Telangana|Tripura|Uttar Pradesh|Uttarakhand|West Bengal|Andaman and Nicobar Islands|Chandigarh|Dadra and Nagar Haveli and Daman and Diu|Delhi|Jammu and Kashmir|Ladakh|Lakshadweep|Puducherry".split("|");

type Props = {
  payloadFields: PayloadField[];
  values: Record<string, string[]>;
  onChange: (values: Record<string, string[]>) => void;
};

export function cleanUniversityFieldOptions(values: Record<string, string[]>) {
  return Object.fromEntries(Object.entries(values).map(([key, choices]) => [
    key, [...new Set(choices.map((choice) => choice.trim()).filter(Boolean))].slice(0, 1000),
  ]).filter(([, choices]) => (choices as string[]).length > 0));
}

export function UniversityFieldOptionsEditor({ payloadFields, values, onChange }: Props) {
  const keys = [...new Set([
    "state", "city", "course", "specialization",
    ...payloadFields.filter((field) => !field.sourceType || field.sourceType === "lead_data")
      .map((field) => field.sourceKey || field.fieldName),
    ...Object.keys(values),
  ])].filter((key) => key && !/^(name|email|mobile)$/i.test(key) && !/key|secret|token|password|authorization/i.test(key));

  return <section className="space-y-3">
    <div>
      <h3 className="font-medium text-foreground">Choices for CSV uploads</h3>
      <p className="text-sm text-muted-foreground">Paste one accepted value per line for this university. The team can select these when a CSV has only name, email and mobile.</p>
      <button type="button" className="mt-2 text-sm text-primary underline" onClick={() => onChange({ ...values, state: INDIAN_STATES })}>Use all Indian states as a starting list</button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      {keys.map((key) => <label key={key} className="text-sm font-medium text-foreground">
        {key}
        <textarea className="input-field mt-1 min-h-24 w-full" value={(values[key] || []).join("\n")}
          placeholder={`One ${key} value per line`}
          onChange={(event) => onChange({ ...values, [key]: event.target.value.split(/\r?\n/).slice(0, 1000) })} />
      </label>)}
    </div>
  </section>;
}
