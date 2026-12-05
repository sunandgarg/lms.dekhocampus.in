const indiaDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
const indiaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
const rupee = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });

export function crmDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(+date) ? indiaDate.format(date) : '—';
}

export function todayInIndia() { return indiaDay.format(new Date()); }
export function formatFee(paise: number) { return rupee.format(paise / 100); }

export function exportCrmCsv(filename: string, rows: (string | number)[][]) {
  const csv = rows.map((row) => row.map((cell) => {
    // Prevent spreadsheet formulas in applicant names and other imported text.
    const value = typeof cell === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(cell) ? `'${cell}` : String(cell);
    return `"${value.replace(/"/g, '""')}"`;
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
