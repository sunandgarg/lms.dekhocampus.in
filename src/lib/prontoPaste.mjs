export function parseProntoPaste(text) {
  const rows = String(text || '').replace(/\r/g, '').trim().split('\n');
  if (rows.length !== 1) throw new Error('Paste one student row at a time, without the header.');
  const cells = rows[0].split('\t').map(cell => cell.trim().replace(/^"(.*)"$/, '$1').trim());
  if (cells.length !== 3 || cells.some(cell => !cell)) throw new Error('Copy the three cells containing name, email and mobile from one Excel row.');
  const emails = cells.filter(cell => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cell));
  const phones = cells.filter(cell => /^\+?[\d\s()-]+$/.test(cell.replace(/^'/, '')) && /^(?:91)?\d{10}$/.test(cell.replace(/\D/g, '')));
  if (emails.length !== 1 || phones.length !== 1) throw new Error('Could not identify one email and one 10-digit mobile. Check the copied cells.');
  const name = cells.find(cell => cell !== emails[0] && cell !== phones[0]);
  if (!name || !/\p{L}/u.test(name)) throw new Error('Check the student name in the copied row.');
  return { name, email: emails[0].toLowerCase(), mobile: phones[0].replace(/\D/g, '').slice(-10) };
}
