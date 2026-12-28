(() => {
  const environmentId = "11111111-1111-4111-8111-111111111111";
  const projectId = "sample-project";
  const running = !location.search.includes("idle");
  const both = location.search.includes("two-streams");
  const now = new Date(Date.now() - 60000).toISOString();
  const stamp = { createdAt:now, updatedAt:now };
  const user = { createdBy:"user", creationSource:"web" };
  const modelSelection = { instanceId:"codex", model:"gpt-5" };
  const environment = { environmentId, label:"Local", platform:{os:"linux",arch:"x64",machine:"server"}, serverVersion:window.replayVersion, orchestrationProtocolVersion:2, alwaysOn:true, capabilities:{repositoryIdentity:false} };
  const auth = {policy:"loopback-browser",bootstrapMethods:["desktop-bootstrap"], sessionMethods:["browser-session-cookie"], sessionCookieName:"t3_session"};
  const config = {environment,auth,cwd:"/sample",keybindingsConfigPath:"/sample/keys",keybindings:[],issues:[],providers:[],availableEditors:[],observability:{logsDirectoryPath:"/sample/logs",localTracingEnabled:false,otlpTracesEnabled:false,otlpMetricsEnabled:false,otlpLogsEnabled:false},sparseSettings:{}};
  const project = {id:projectId,title:"Sample project",workspaceRoot:"/sample",defaultModelSelection:null,scripts:[],deletedAt:null,...stamp};
  const key = id => environmentId+":"+id;
  const leaf = id => ({tabs:[key(id)],selected:key(id)});
  localStorage.setItem("t3code:hosted-chat-splits:v1", JSON.stringify({ tree:{axis:"x",ratio:0.5,first:leaf("inbox"),second:leaf("work")},active:key("work") }));
  const threads=Array.from({length:64},(_,i)=>{
    const id=["inbox","work"][i]||"task-"+i;
    const active=running && (i===1||i===(both?0:3));
    return {id,projectId,title:["Inbox","Active thread"][i]||"Review task "+i,providerInstanceId:"codex",modelSelection,runtimeMode:"full-access",interactionMode:"default",branch:null,worktreePath:null,activeProviderThreadId:null,lineage:{parentThreadId:null,relationshipToParent:null,rootThreadId:id},settledOverride:null,settledAt:null,lastVisitedAt:null,forkedFrom:null,...stamp,...user,
      updatedAt:new Date(Date.parse(now)-i*1000).toISOString(),archivedAt:null,deletedAt:null,latestRunId:"run-"+id,activeRunId:active?"run-"+id:null,status:active?"running":"completed",latestRunStartedAt:now,latestRunRequestedAt:now,latestRunCompletedAt:active?null:now,pendingRuntimeRequest:null,latestVisibleMessage:null,latestUserMessageAt:now,hasActionableProposedPlan:false,itemCount:3,visibleItemCount:3};
  });
  const shell = { schemaVersion:2,snapshotSequence:1,projects:[project],threads,archivedThreads:[] };
  const outbound = window.outbound = [];
  const bodyText="The deployment summary is ready. All systems are healthy.";
  const history = Array.from({length:24},(_,i)=>"### Deployment "+(i+1)+"\n\n- **Worker** ready, check `widget-"+i+"` passed.\n- **Service** ready, no errors in the last hour.\n\n").join("");
  function projection(thread) {
    const threadId=thread.id, runId=thread.latestRunId, streaming=!!thread.activeRunId;
    const common = {threadId,runId,nodeId:null,attachments:[],...stamp};
    const messages = [
      {...common,id:"prompt-"+threadId,role:"user",text:"Show the current deployment summary.",streaming:false,...user},
      {...common,id:"answer-"+threadId,role:"assistant",text:bodyText,streaming,createdBy:"agent",creationSource:"provider"}
    ];
    const run = {id:runId,threadId,ordinal:1,providerInstanceId:"codex",modelSelection,providerThreadId:null,userMessageId:messages[0].id,rootNodeId:null,activeAttemptId:null,status:thread.status,requestedAt:now,startedAt:now,completedAt:streaming?null:now,checkpointId:null,contextHandoffId:null};
    const base = {threadId,runId,nodeId:null,providerThreadId:null,providerTurnId:null,nativeItemRef:null,parentItemId:null,status:"completed",title:null,startedAt:now,completedAt:now,updatedAt:now};
    const turnItems = [
      {...base,id:"request-"+threadId,ordinal:1,type:"user_message",...user,inputIntent:"turn_start",messageId:messages[0].id,text:messages[0].text,attachments:[]},
      {...base,id:"report-"+threadId,ordinal:2,type:"dynamic_tool",title:"Report",toolName:"html_render",input:{},output:{htmlRender:{attachmentId:"report-"+threadId+".html",title:"Deployment",height:110}}},
      {...base,id:"reply-"+threadId,ordinal:3,type:"assistant_message",messageId:messages[1].id,text:bodyText,streaming,status:thread.status,completedAt:run.completedAt}
    ];
    const runs=[run];
    if (both || location.search.includes("working")) {
      // A normal workspace has completed turns before the active one.
      const olderItems=[],olderMessages=[],olderRuns=[];
      for(let i=0;i<24;i++){
        const previous=new Date(Date.parse(now)-(24-i)*60000).toISOString();
        const dates={createdAt:previous,updatedAt:previous,completedAt:previous,startedAt:previous};
        const suffix="-"+i, id=runId+suffix;
        const prompt=messages[0].id+suffix, answer=messages[1].id+suffix;
        const text=history.split("### Deployment ")[i+1];
        olderRuns.push({...run,...dates,id,requestedAt:previous,ordinal:i+1,status:"completed",userMessageId:prompt});
        olderMessages.push({...messages[0],...dates,id:prompt,runId:id},{...messages[1],...dates,id:answer,runId:id,text,streaming:false});
        olderItems.push({...turnItems[0],...dates,id:"request-"+id,runId:id,messageId:prompt,ordinal:i*2+1},
          {...turnItems[2],...dates,id:"reply-"+id,runId:id,messageId:answer,ordinal:i*2+2,status:"completed",streaming:false,text});
      }
      run.ordinal=25;
      for(const item of turnItems)item.ordinal+=olderItems.length;
      turnItems.unshift(...olderItems);messages.unshift(...olderMessages);runs.unshift(...olderRuns);
    }
    return {thread,runs,messages,turnItems,attempts:[],nodes:[],subagents:[],providerSessions:[],providerThreads:[],providerTurns:[],runtimeRequests:[],plans:[],checkpointScopes:[],checkpoints:[],contextHandoffs:[],contextTransfers:[],visibleTurnItems:turnItems.map((item,i)=>({position:i+1,visibility:"local",sourceThreadId:threadId,sourceItemId:item.id,item})),updatedAt:now};
  }
  // Pause just the provider deltas. Leave both active runs and their UI intact.
  const streams = new Set();
  window.pauseReplay = () => {
    for (const timer of streams) clearInterval(timer);
    streams.clear();
  };
  window.WebSocket = class extends EventTarget {
    static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;
    CONNECTING=0;OPEN=1;CLOSING=2;CLOSED=3;readyState=0;bufferedAmount=0;binaryType="blob";protocol="";extensions="";
    constructor(url){ super(); this.url=String(url);setTimeout(()=>{this.readyState=1;this.emit("open",new Event("open"))},5) }
    emit(name,event){this["on"+name]?.(event);this.dispatchEvent(event)}
    close(){this.readyState=3;this.emit("close",new CloseEvent("close",{code:1000,wasClean:true}))}
    send(raw){
      for (const message of [].concat(JSON.parse(typeof raw==="string"?raw:new TextDecoder().decode(raw)))) this.handle(message);
    }
    handle(request){
      if (request._tag==="Ping") return this.reply({_tag:"Pong"});
      if (request._tag!=="Request") return;
      const {id:requestId,tag,payload}=request;
      outbound.push([tag,payload?.threadId]);
      const event=value=>this.reply({_tag:"Chunk",requestId,values:value.kind==="snapshot"?[value,{kind:"synchronized"}]:[value]});
      const success=value=>this.reply({_tag:"Exit",requestId,exit:{_tag:"Success",value}});
      if(tag==="orchestration.dispatchCommand")return success({sequence:1});
      if(tag==="assets.createUrl")return success({relativeUrl:"/api/assets/sample/report-test.html",expiresAt:Date.now()+600000});
      if(tag==="subscribeServerConfig")return event({version:1,type:"compactSnapshot",config});
      if(tag==="server.probe")return success({serverTime:new Date().toISOString()});
      if(tag==="server.reportClientActivity")return success(null);
      if(tag==="server.getConfig")return success(config);
      if(tag==="server.subscribeConfig")return event({_tag:"snapshot",config});
      if(tag==="server.subscribeLifecycle")return event({_tag:"welcome",data:{cwd:"/sample",projectName:"Sample project"}});
      if(tag==="orchestration.subscribeShell")return event({kind:"snapshot",snapshot:shell});
      if(tag==="orchestration.subscribeThread"){
        const thread=threads.find(t=>t.id===payload.threadId);
        event({kind:"snapshot",snapshotSequence:1,projection:projection(thread)});
        if(thread.activeRunId && location.search.includes("stream")){
          let offset=bodyText.length, sequence=1;
          const timer=setInterval(()=>{
            if(this.readyState!==1)return clearInterval(timer);
            const chunk=both?"\n- Processing "+sequence+". Check `worker-"+sequence+"` passed.":" Processing "+sequence+".";
            event({kind:"text-delta",sequence:++sequence,target:"message",id:"answer-"+thread.id,mirrorItemId:"reply-"+thread.id,offset,chunk,occurredAt:new Date().toISOString()});
            offset+=chunk.length;
          },both?65:125);
          streams.add(timer);
        }
        return;
      }
      if(tag.includes("subscribe"))return;
      success({});
    }
    reply(value){setTimeout(()=>this.emit("message",new MessageEvent("message",{data:JSON.stringify(value)+"\n"})),5)}
  };
  const fetchOriginal=window.fetch.bind(window);
  const requests=window.requests=[];
  const questions=threads.slice(0,2).map((t,i)=>({id:"q"+String(i+1).padStart(32,"0"),thread_id:t.id,thread_key:key(t.id),thread_title:t.title,environment_id:environmentId,project:"sample/project",title:"Approve deployment?",status:"open",kind:"question",prompts:[{id:"review",prompt:"Proceed?",options:[{id:"yes",label:"Yes"},{id:"no",label:"No"}]}],created_at:now,updated_at:now}));
  window.fetch=async(input,options)=>{
    const url=new URL(input.url||input,location.href), p=url.pathname;
    if(!requests.includes(p))requests.push(p);
    if(p==="/.well-known/t3/environment")return Response.json(environment);
    if(p.startsWith("/api/auth/websocket-ticket"))return Response.json({ticket:"test",expiresAt:"2099-01-01T00:00:00.000Z"});
    if(p==="/t3-infinity-config.json")return Response.json({defaultWidgets:[{widgetId:"momento-dock",kind:"url",title:"Momento",url:location.origin+"/embed/pinned-feed",mode:"embed",placement:"bottom",expandedHeight:320}],attentionFeeds:[]});
    if(p.includes("report-"))return new Response("<!doctype html><style>body{font:15px system-ui;color:#8997aa}</style><h3>Deployment summary</h3><p>Three checks passed.</p>",{headers:{"Content-Type":"text/html"}});
    if(p==="/api/v1/projects")return Response.json({items:[{key:"sample/project",name:"Sample project"}]});
    if(p==="/api/v1/issues")return Response.json({items:threads.slice(0,2).map((t,i)=>({id:i?"mo-abc123":"mo-abc124",project:"sample/project",thread_key:key(t.id),title:"Check "+t.title,status:i?"in_progress":"waiting",progress:50,created_at:now,updated_at:now}))});
    if(p==="/api/auth/session")return Response.json({authenticated:true,auth,scopes:["orchestration:read","orchestration:operate"],sessionMethod:"browser-session-cookie",sessionId:"test",expiresAt:"2099-01-01T00:00:00Z"});
    if(p==="/api/v1/events/stream")return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(": open\n\n"))}}),{headers:{"content-type":"text/event-stream"}});
    if(p==="/api/observability/v1/traces")return new Response(null,{status:204});
    if(p==="/api/orchestration/shell")return Response.json(shell);
    if(p.startsWith("/api/orchestration/threads/"))return Response.json({snapshotSequence:1,projection:projection(threads.find(t=>t.id===p.split("/")[4]))});
    if(p==="/api/runtime-versions")return Response.json({});
    if(p.includes("/api/v1/") || url.origin!==location.origin)return Response.json({questions,items:questions,issues:[],projects:[],states:[],token:"test",expires_at:"2099-01-01T00:00:00Z"});
    return fetchOriginal(input,options);
  };
  window.EventSource=class extends EventTarget {readyState=1;close(){this.readyState=2}};
})();
