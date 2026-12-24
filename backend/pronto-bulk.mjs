export async function runProntoBulk(input, send) {
 if(!Array.isArray(input.rows)||!input.rows.length||input.rows.length>100)throw Object.assign(new Error('Paste 1 to 100 students per batch'),{status:400});
 if(!Array.isArray(input.university_ids)||!input.university_ids.length||input.university_ids.length>10||input.university_ids.some(id=>typeof id!=='string'||!/^[0-9a-f-]{36}$/i.test(id)))throw Object.assign(new Error('Choose 1 to 10 universities'),{status:400});
 const seen=new Set(),rows=[];
 for(let index=0;index<input.rows.length;index++){
  const row=input.rows[index];
  try{
   if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('Invalid student row');
   const key=String(row.email||'').trim().toLowerCase()+'|'+String(row.mobile||'').replace(/\D/g,'').slice(-10);
   if(seen.has(key)){rows.push({index,error:'Repeated email and mobile in this batch; not submitted again.'});continue;}
   seen.add(key);
   // Reuse the single-student permissions, defaults, ownership and delivery checks.
   const result=await send({action:'send',name:row.name,email:row.email,mobile:row.mobile,university_ids:input.university_ids,campaign:input.campaign});
   rows.push({index,result});
  }catch(error){rows.push({index,error:error.status&&error.status<500?error.message:'Could not queue this row. Check its existing results before trying again.'});}
 }
 return {rows};
}
