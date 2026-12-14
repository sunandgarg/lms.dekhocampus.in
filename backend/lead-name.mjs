export function cleanLeadName(value) {
  const originalName = String(value ?? '').trim();
  const name = originalName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  return { name: name || 'Student', originalName };
}
