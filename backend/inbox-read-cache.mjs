// Short-lived, bounded per-user read cache. Never caches mutations or delivery actions.
import {userRecords,canUpload,isAdmin} from './access.mjs';
const entries=new Map();
let bytes=0;
export async function inboxRecords(db,user,input){
  const {refresh_cache,...query}=input;
  if(query.table!=='inbound_leads'||(query.action||'select')!=='select'||!(!query.limit||query.limit<=500))
    return userRecords(db,user,query);
  if(!isAdmin(user)&&!await canUpload(db,user))return userRecords(db,user,query);
  const key=JSON.stringify([user.id,user.role,query]);
  const hit=entries.get(key);
  if(!refresh_cache&&hit?.until>Date.now())return hit.value;
  if(hit){bytes-=hit.bytes;entries.delete(key);}
  const value=await userRecords(db,user,query);
  const size=Buffer.byteLength(JSON.stringify(value));
  if(size<=2*1024*1024){
    while(entries.size>=40||bytes+size>10*1024*1024){
      const first=entries.keys().next().value;if(first===undefined)break;
      bytes-=entries.get(first).bytes;entries.delete(first);
    }
    entries.set(key,{value,bytes:size,until:Date.now()+20000});bytes+=size;
  }
  return value;
}
