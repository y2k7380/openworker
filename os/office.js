'use strict';
const el=id=>document.getElementById(id);
function element(tag,text){const e=document.createElement(tag);e.textContent=text;return e;}
let selected, generation=0, detailGeneration=0, displayedDetail;
const states={'task.queued':'Waiting','task.running':'Working','task.completed':'Completed','task.needs_review':'Needs review','tool.awaiting_approval':'Approval requested','tool.proposed':'Proposed','tool.approved':'Approved','tool.running':'Working','tool.executed':'Completed','tool.needs_review':'Needs review','session.ingested':'Indexed','wiki.updated':'Updated','download.moved':'Moved','download.restored':'Restored','node.observed':'Available'};
function portrait(key){
  const c=document.createElement('canvas');c.width=c.height=12;c.setAttribute('aria-hidden','true');
  const ctx=c.getContext('2d'), seed=[...key].reduce((n,s)=>n+s.charCodeAt(0),0),color=['#35634b','#a04f39','#396179','#76658a'][seed%4];
  const rows=['000111111000','001111111100','001222222100','002322232200','000222222000','000022220000','000444444000','004444444400','002444444200','000444444000','000110011000','001110011100'];
  const palette=['','#283931','#d9ad82','#302e30',color];
  rows.forEach((row,y)=>[...row].forEach((v,x)=>{if(v!=='0'){ctx.fillStyle=palette[v];ctx.fillRect(x,y,1,1);}}));
  return c;
}
async function details(id){
  const seq=++detailGeneration;
  const response=await fetch('/detail?id='+encodeURIComponent(id));
  if(!response.ok)throw Error('Task details unavailable');
  const text=await response.text();
  if(seq!==detailGeneration || selected?.id!==id)return;
  if(displayedDetail?.id===id && displayedDetail.text===text)return;
  const data=JSON.parse(text);
  displayedDetail={id,text};
  const pane=el('detail');pane.replaceChildren(element('h3','Instruction'),element('p',data.goal??'No text instruction recorded.'));
  const add=(title,content)=>pane.append(element('h3',title),element('pre',content));
  if(data.output)add('Result',data.output);
  if(data.remote)add('Remote result',data.remote.output??JSON.stringify(data.remote,null,2));
  for(const tool of data.tools){
    add(tool.kind,[tool.state??'Awaiting approval',tool.approval?.reason??''].join('\n'));
    if(!tool.claimed && tool.canApprove!==false){
      add('Review exact action',JSON.stringify(tool.proposal,null,2));
      const approve=element('button','Approve and run '+tool.kind);approve.type='button';
      approve.onclick=async()=>{
        approve.disabled=true;
        try{
          const res=await fetch('/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:tool.proposalId,digest:tool.approvalDigest})});
          if(!res.ok)throw Error();
          await refresh();
        }catch{approve.textContent='Execution needs review';}
      };
      pane.append(approve);
    }
    for(const a of tool.artifacts){const link=element('a',a.name);link.href=a.href;pane.append(link);}
  }
  if(data.wiki.length){
    pane.append(element('h3','Project Wiki'));
    for(const page of data.wiki){
      pane.append(element('strong',page.provider+' · revision '+page.revision.slice(0,10)+' · version '+page.version));
      const list=element('ol','');
      for(const fact of page.facts){
        const fields=[fact.kind.replaceAll('_',' '),fact.intent,fact.command,fact.subcommand,...(fact.files??[]),fact.tests&&fact.tests.count+' '+fact.tests.outcome].filter(Boolean);
        list.append(element('li',fields.join(' · ')+' (log line '+fact.source.line+', '+fact.source.sha256.slice(0,10)+')'));
      }
      pane.append(list);
      for(const item of page.inferences){
        const refs=(item.sources??[item.source]).map(s=>s.session?'log line '+s.line:s.path+' @ '+s.commit.slice(0,10));
        pane.append(element('p','Model inference · '+(item.summary??item.label)+' ('+refs.join(', ')+')'));
      }
      for(const doc of page.documents??[])pane.append(element('p',doc.topic+' · '+doc.source.path+' line '+doc.source.line));
    }
  }
  add('Activity',data.events.map(e=>[e.at,e.source,e.type,e.phase??'',e.decision??''].join(' ')).join('\n'));
}
async function refresh(){
  const seq=++generation,res=await fetch('/snapshot');
  if(!res.ok)throw Error('Snapshot unavailable');
  const {events,tasks,nodes}=await res.json();if(seq!==generation)return;
  const cards=new Map(), groups=new Map(tasks.map(t=>[t.id,t]));
  for(const e of events){
    const source=e.entityId && ['codex','claude'].includes(e.source)?e.source+' '+e.entityId.slice(0,8):e.source;
    const key=e.taskId+'/'+source;
    const last=cards.get(key);
    cards.set(key,{id:e.taskId,key,source,state:states[e.type]??e.phase??e.decision??last?.state??'Waiting'});
  }
  for(const t of tasks){const key=t.id+'/worker';if(cards.has(key))cards.get(key).state=states['task.'+t.status]??t.status;}
  const box=el('agents');box.replaceChildren();
  if(!cards.size)box.append(element('p','No recorded activity.'));
  for(const c of cards.values()){
    const b=document.createElement('button');b.type='button';b.setAttribute('aria-pressed',String(selected?.key===c.key));
    b.append(portrait(c.source),element('strong',c.source),element('small',c.id.slice(0,8)),element('span',c.state));b.lastChild.className='state';
    b.onclick=()=>{selected=c;for(const other of box.children)other.setAttribute('aria-pressed',String(other===b));details(c.id).catch(()=>{displayedDetail=undefined;el('detail').textContent='Task details unavailable.';});};box.append(b);
  }
  const usage=tasks.filter(t=>t.usage), metrics=el('metrics');
  const remoteUsage=nodes.filter(n=>Number.isSafeInteger(n.result.tokens));
  const tokens=usage.reduce((n,t)=>n+t.usage.inputTokens+t.usage.outputTokens,0)+remoteUsage.reduce((n,r)=>n+r.result.tokens,0);
  const priced=[...usage.map(t=>t.usage.estimatedUsd),...nodes.map(n=>n.result.estimatedUsd)].filter(Number.isFinite);
  const cost=priced.length?'Estimated model cost $'+priced.reduce((n,v)=>n+v,0).toFixed(6)+' ('+priced.length+' priced executions)':'Model cost unavailable';
  const inventory=new Map(nodes.map(n=>[n.result.node,n]));
  const summary=[
    groups.size+' tasks',inventory.size+' nodes',
    events.filter(e=>e.type==='approval.decision').length+' approval decisions',
    events.filter(e=>e.type.endsWith('.needs_review')).length+' review events',
    usage.length||remoteUsage.length?tokens+' recorded tokens':'Token usage unavailable',cost
  ];
  for(const n of inventory.values())summary.push(n.zone+' '+n.result.node.slice(0,8)+' · '+n.logicalCPU+' CPUs · GPU '+(n.gpu??'unreported'));
  metrics.replaceChildren(...summary.map(s=>element('span',s)));
  if(selected)await details(selected.id);
}
const feed=new EventSource('/events');
feed.onopen=()=>{el('connection').textContent='Connected';};
feed.onmessage=()=>refresh().catch(()=>{el('connection').textContent='Refresh failed';});
feed.onerror=()=>{el('connection').textContent='Reconnecting';};
