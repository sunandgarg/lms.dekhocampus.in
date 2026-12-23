export type RetryResult = {label:string;reason:string;tone:'success'|'failed'|'duplicate'|'review'|'skipped'|'running'};
export function campaignRetryResult(body:{results?:Array<{status?:string;reason?:string;skipped?:boolean}>}):RetryResult {
  const row=body.results?.[0];
  if(!row||row.skipped)return {label:'Skipped',tone:'skipped',reason:row?.reason||'No retry sent. This delivery may have changed or is already processing. Refresh results.'};
  const status=String(row.status||'').toLowerCase();
  if(status==='success')return {label:'Success',tone:'success',reason:row.reason||'University accepted the lead.'};
  if(status==='duplicate')return {label:'Duplicate',tone:'duplicate',reason:row.reason||'Already registered at this university.'};
  if(['fail','failed'].includes(status))return {label:'Failed',tone:'failed',reason:row.reason||'University rejected the lead.'};
  return {label:'Needs review',tone:'review',reason:row.reason||row.status||'No confirmed partner result. Check history before retrying.'};
}
