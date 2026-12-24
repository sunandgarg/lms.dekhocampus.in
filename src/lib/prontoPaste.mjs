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

export function parseProntoTable(text) {
 const lines=String(text||'').replace(/\r/g,'').trim().split('\n').filter(line=>line.trim());
 const headers=lines[0]?.split('\t').map(value=>value.trim().toLowerCase());
 if(headers?.length===3&&headers.some(v=>/^(name|full.?name|student.?name)$/.test(v))&&headers.some(v=>/^(email|email.?address|email.?id)$/.test(v))&&headers.some(v=>/^(mobile|phone|mobile.?number|phone.?number)$/.test(v)))lines.shift();
 if(!lines.length||lines.length>100)throw new Error('Paste 1 to 100 student rows, with Name, Email and Mobile columns.');
 const seen=new Set();
 return lines.map((line,index)=>{
  try{const contact=parseProntoPaste(line),key=contact.email+'|'+contact.mobile;
   if(seen.has(key))return {row:index+1,...contact,error:'Repeated email and mobile; this row will not be sent twice.'};
   seen.add(key);return {row:index+1,...contact};
  }catch(error){return {row:index+1,name:'',email:'',mobile:'',error:error.message,raw:line};}
 });
}
