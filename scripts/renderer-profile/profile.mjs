import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync, readFileSync, readdirSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";

const [assetDir, version, prefix, stage] = process.argv.slice(2);
const port = 8417;
const output = file => prefix + "-" + file;
const ticks = Number(execFileSync("getconf",["CLK_TCK"]));
function stat(path) {
  const line = readFileSync(path,"utf8");
  const fields = line.slice(line.lastIndexOf(")")+2).split(" ");
  return {name:line.slice(line.indexOf("(")+1,line.lastIndexOf(")")), ticks:Number(fields[11])+Number(fields[12])};
}
async function cpu(session) {
  const result = {};
  const {processInfo}=await session.send("SystemInfo.getProcessInfo");
  for (const {id:pid,type,cpuTime} of processInfo) {
    const dir="/proc/"+pid;
    try {
      if (type !== "renderer" && type !== "GPU") continue;
      const tasks={};
      result[pid] = {type:type==="GPU"?"gpu-process":type,cpuTime,time:performance.now(),...stat(dir+"/stat"),tasks};
      for(const tid of readdirSync(dir+"/task")) {
        try { tasks[tid]=stat(dir+"/task/"+tid+"/stat"); } catch {}
      }
    } catch(e) { console.error("PID",pid,e.message) }
  }
  assert.ok(Object.values(result).some(n=>n.type==="renderer"),"No renderer CPU sample");
  return result;
}
async function capture(browser, mode) {
  const name = mode + "-";
  const session=await browser.newBrowserCDPSession();
  const context = await browser.newContext({viewport:{width:1728,height:1117},deviceScaleFactor:2,colorScheme:"dark"});
  const page = await context.newPage();
  const errors=[];
  page.on("pageerror", e=>errors.push(e.message));
  page.on("console", e=>{ if(e.type()==="error")errors.push(e.text()) });
  page.on("response", r=>{if(r.status()>=400)errors.push(r.status()+" "+r.url())});
  await page.route("**/*", async route=>{
    const url = new URL(route.request().url());
    if (url.hostname!=="127.0.0.1") return route.fulfill({body:"{}","contentType":"application/json"});
    if (url.pathname.startsWith("/api/assets/")) return route.fulfill({body:"<h3>Deployment summary</h3><p>Three checks passed</p>",contentType:"text/html"});
    return route.continue();
  });
  const scripts = ["counters.js","replay.js"].map(f=>readFileSync(new URL(f,import.meta.url),"utf8"));
  await page.addInitScript({content:'window.replayVersion='+JSON.stringify(version)+';'+scripts[0]+'if(self===top){'+scripts[1]+'}'});
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval",{interval:1000});
  const base = "http://127.0.0.1:"+port;
  try {
    await page.goto(base+"/11111111-1111-4111-8111-111111111111/work?"+mode);
    await page.waitForFunction(stream=>{
      return document.querySelectorAll("[data-t3-thread-key]").length>=50 &&
        document.querySelectorAll(".t3-native-bottom-pill").length===2 &&
        document.querySelectorAll("[data-t3-split-chat] iframe").length>=2 &&
        (!stream||document.body.innerText.includes("Processing 3."));
    },mode.includes("stream"));
    const rule = {
      "two-streams-plain": "will-change:auto",
      "two-streams-layout": "contain:layout",
      "two-streams-items": "will-change:auto",
      "two-streams-visibility": "content-visibility:auto;contain-intrinsic-block-size:auto 1lh;overflow-clip-margin:var(--list-gutter)",
    }[mode];
    if (rule) await page.addStyleTag({content:
      ".messages-timeline-scroll .chat-markdown[data-streaming] > ul:last-child" +
      (mode.endsWith("visibility") ? " > li" : "") +
      "{" + rule + "}" + (mode.endsWith("items") ? ".chat-markdown[data-streaming] > ul > li{position:relative;z-index:0}" : "")
    });
    await wait(2500);
    const state = await page.evaluate(()=>{
      function describe(node) {
        const {x,y,width,height} = node.getBoundingClientRect();
        return {tag:node.localName,classes:node.getAttribute("class"),x,y,width,height,blur:getComputedStyle(node).backdropFilter};
      }
      return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visibility:document.visibilityState,
        panes:document.querySelectorAll("[data-t3-split-chat]").length,rows:document.querySelectorAll("[data-t3-thread-key]").length,
        pills:[...document.querySelectorAll(".t3-native-bottom-pill")].map(n=>n.innerText),
        frames:[...document.querySelectorAll("iframe")].map(describe),
        animations:document.getAnimations().map(a=>({name:a.animationName,element:describe(a.effect.target)})),
        backdrops:[...document.querySelectorAll("*")].filter(n=>getComputedStyle(n).backdropFilter!=="none").map(describe)};
    });
    assert.equal(state.width*state.dpr,3456);
    assert.equal(state.visibility,"visible");
    console.log(version,mode,state,errors.slice(0,3));
    await page.screenshot({path:output(name+"app.png")});
    if (mode==="two-streams") {
      const initial = await page.evaluate(() => {
        const lists = [...document.querySelectorAll(".messages-timeline-scroll .chat-markdown[data-streaming] > ul:last-child")];
        window.startItems = lists.map(list => [list, list.firstElementChild, list.querySelector("code")]);
        return lists.map(list => ({items:list.children.length, layer:getComputedStyle(list).willChange}));
      });
      console.log("Lists", stage, initial);
      assert.equal(initial.length, 2);
      if (stage==="after") assert.ok(initial.every(list => list.layer==="transform"));
    }
    // Also take a window without CDP sampling to quantify profiler overhead.
    const start=await cpu(session);
    await wait(5000);
    const end=await cpu(session);
    const mark=async active=>Promise.all(page.frames().map(async frame=>frame.evaluate(on=>window.measureCallbacks?.(on),active)));
    const trace=[];
    cdp.on("Tracing.dataCollected", ({value})=>trace.push(...value));
    const done = new Promise(resolve=>cdp.once("Tracing.tracingComplete",resolve));
    const metrics=async()=>Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(o=>[o.name,o.value]));
    await cdp.send("Tracing.start", {categories:"devtools.timeline,v8.execute,blink.user_timing,disabled-by-default-devtools.timeline.frame,disabled-by-default-devtools.timeline,toplevel,cc", options:"record-as-much-as-possible,enable-thread-time"});
    await cdp.send("Profiler.start");
    await mark(true);
    const beforeMetrics=await metrics();
    const before=await cpu(session);
    await wait(11000);
    const after=await cpu(session);
    const afterMetrics=await metrics();
    const counters=await mark(false);
    const {profile}=await cdp.send("Profiler.stop");
    await cdp.send("Tracing.end");
    await done;
    const identity = await page.evaluate(() => window.startItems?.map(([list,li,code]) => ({
      count:list.children.length, connected:list.isConnected, sameItem:list.firstElementChild===li,
      sameCode:!!code && list.querySelector("code")===code,
    })));
    let paused;
    if (identity) {
      await page.evaluate(() => window.pauseReplay());
      await wait(2500);
      const positions = () => page.evaluate(() => window.startItems.map(([list]) => {
        const viewport = list.closest(".messages-timeline-scroll");
        return {items:list.childElementCount, gap:viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop};
      }));
      const lists = await positions();
      const counts = await mark(true);
      const first = await cpu(session);
      await wait(11000);
      const last = await cpu(session);
      const finalCounts = await mark(false);
      paused = {lists,first,last,counts,finalCounts,finalLists:await positions()};
      await page.screenshot({path:output(name+"paused.png")});
      assert.deepEqual(paused.finalLists,lists);
    }
    const revision=execFileSync("git",["rev-parse",stage==="before"?"HEAD^":"HEAD"],{encoding:"utf8"}).trim();
    const data={stage,paused,identity,version,mode,revision,browser:browser.version(),errors,state,ticks,start,end,before,after,beforeMetrics,afterMetrics,counters,profile};
    writeFileSync(output(name+"profile.json"),JSON.stringify(data));
    writeFileSync(output(name+"trace.json.gz"),gzipSync(JSON.stringify({traceEvents:trace})));
    console.log("CPU",Object.entries(after).filter(([pid])=>before[pid]).map(([pid,d])=>[pid,d.type,100000*(d.ticks-before[pid].ticks)/ticks/(d.time-before[pid].time)]),"events",trace.length,"errors",errors.slice(0,3));
    if (identity) {
      console.log("Identity",stage,identity);
      assert.ok(identity.every(item => item.connected && item.count > 3));
      if (stage==="after") assert.ok(identity.every(item => item.sameItem && item.sameCode));
    }
    assert.ok(trace.length && profile.samples.length);
    assert.deepEqual(errors.slice(0,5),[]);
  } catch (error) {
    console.error(error.message,errors.slice(0,5),await page.evaluate(()=>[document.body.innerText.slice(-500),window.outbound?.slice(0,20),window.requests]));
    await page.screenshot({path:output(name+"error.png")});
    throw error;
  } finally { await session.detach(); await context.close() }
}
const keyFile=assetDir+"/test-key";
writeFileSync(keyFile,generateKeyPairSync("ml-dsa-44").privateKey.export({format:"der",type:"pkcs8"}).toString("base64"),{mode:0o600});
const server = spawn(process.execPath,["src/server.mjs"],{stdio:["ignore","pipe","inherit"],env:{...process.env,ASSET_DIR:assetDir,FRONTEND_HOST:"127.0.0.1",FRONTEND_PORT:"0",METRICS_PORT:"0",WEB_PORT:String(port),WEB_HOST:"127.0.0.1",SIGNING_KEY_FILE:keyFile}});
let browser;
try {
  await new Promise((resolve,reject)=>{
    server.once("exit",code=>reject(new Error("server exited "+code)));
    server.stdout.on("data",data=>{if(String(data).includes("web frontend listening"))resolve()});
  });
  browser=await chromium.launch({channel:"chrome",headless:true});
  for(const mode of stage==="after" ? ["two-streams","two-streams-plain","two-streams-layout","two-streams-items","two-streams-visibility"] : ["two-streams"]) {
    try { await capture(browser,mode) } catch(e){console.error(e);process.exitCode=1}
  }
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
