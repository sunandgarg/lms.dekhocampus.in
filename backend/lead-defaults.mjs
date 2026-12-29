// Defaults fill gaps; mapped CSV values win across supported spelling/case aliases.
function equivalentField(field) {
  const key=String(field).toLowerCase().replace(/[^a-z0-9]/g,'');
  if(['specialization','specialisation','specializationname'].includes(key))return 'specialization';
  if(['program','fieldprogram','programname'].includes(key))return 'program';
  return key;
}
export function applyLeadDefaults(lead, defaults={}) {
  const result={...lead};
  for(const [key,value] of Object.entries(defaults)) {
    if(equivalentField(key)==='email'||value==null||!String(value).trim())continue;
    const supplied=Object.entries(result).some(([field,current])=>equivalentField(field)===equivalentField(key)&&current!=null&&String(current).trim()!=='');
    if(!supplied)result[key]=value;
  }
  return result;
}
