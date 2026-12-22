type Proposal = {
  line:number; action:'hire'|'update'|'reactivate'; approvalKey:string; blocked?:string;
};

export function retainedDecisions(previous:Proposal[], next:Proposal[], approved:number[]) {
  const keys=new Map(previous.map(p=>[p.line,p.approvalKey]));
  return next.filter(p=>!p.blocked && p.approvalKey && keys.get(p.line)===p.approvalKey &&
    approved.includes(p.line)).map(p=>p.line);
}

export function validBatch(proposals:Proposal[]) {
  const rows=proposals.filter(p=>!p.blocked && !!p.approvalKey);
  const count=(action:Proposal['action'])=>rows.filter(r=>r.action===action).length;
  return {
    decisions:rows.map(({line,action})=>({line,action})),
    label:count('hire')+(count('hire')===1?' alta, ':' altas, ')+count('update')+
      (count('update')===1?' modificación y ':' modificaciones y ')+count('reactivate')+
      (count('reactivate')===1?' reactivación':' reactivaciones'),
    pending:proposals.length-rows.length,
  };
}
