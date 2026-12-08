// Owner-controlled standing permissions. Model output cannot create grants.
export const AUTO_KINDS=Object.freeze(['terminal.probe','blender.frame','resolve.inspect']);
export function decideApproval(proposal,grants,revoked=[],now=Date.now()){
  if(!proposal?.action||!AUTO_KINDS.includes(proposal.action.kind))return {decision:'manual',reason:'External interaction or project mutation requires specific approval'};
  if(proposal.action.kind==='blender.frame'&&!/^[0-9a-f]{64}$/.test(proposal.inputHash||''))return {decision:'manual',reason:'Missing input hash'};
  if(!Array.isArray(grants)||!Array.isArray(revoked))return {decision:'manual',reason:'Invalid policy records'};
  const grant=grants.find(g=>g&&typeof g.id==='string'&&!revoked.includes(g.id)&&g.kind===proposal.action.kind&&g.workspace===proposal.workspace&&Number.isFinite(Date.parse(g.expiresAt))&&Date.parse(g.expiresAt)>now&&Number.isFinite(Date.parse(g.createdAt))&&Date.parse(g.createdAt)<=now&&Date.parse(g.expiresAt)-Date.parse(g.createdAt)<=120*60000);
  return grant?{decision:'auto',grantId:grant.id,reason:'Active owner grant for exact action kind and workspace'}:{decision:'manual',reason:'No active owner grant'};
}
