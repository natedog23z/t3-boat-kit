// Exercise the production parent generator with deterministic agent, child and host services.
// No GitHub, VM, real T3 profile, credentials or model calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const dir = fs.mkdtempSync(path.join(os.tmpdir(),"mission-loop-"));
process.env.HOME = dir;
const registry = new Map(), rows = new Map();
const value = function* (v) { return v; };
const option = v => v === undefined ? {} : {value:v};
const store = {
  entry: key => ({
    get get(){ return value(option(rows.get(key))); },
    *update(fn){ const v=fn(option(rows.get(key)));rows.set(key,v);return option(v); },
    *set(v){ rows.set(key,v); },
    get delete(){ rows.delete(key); return value(); },
  }),
  transaction: fn => fn,
  *entries(prefix){ return [...rows].filter(([k])=>k.startsWith(prefix)).map(([key,value])=>({key,value})); },
};
globalThis.Option = { isSome: o => "value" in o };
globalThis.Schema = new Proxy({}, {get: () => () => {}});
globalThis.Effect = {
  fn: fn => fn, gen: fn => fn(), succeed:value, *map(task,fn){return fn(yield* task);},
  *tryPromise(options){ return yield options.try(); }, *fail(err){throw err;},
};
const sha = n => String(n).padStart(40,"0");
const card = { repo:"example/app",project:"p",trunk:"main",missionId:"demo",briefSha:sha(0),briefPath:"brief.md",
  goal:"save and reopen",deadlineAt:"2099-01-01T00:00:00Z",maxWorkers:1,maxStages:3,maxWaves:4,
  maxVmCreates:12,maxVmMinutes:360,waveVmMinutes:90,waveVmCreates:3,vmSize:"small",
  acceptanceCriteria:[{id:"restore",text:"Reopen saved data",proof:"browser"}]};
const proof = { id:"restore",proof:"browser",status:"pass",action:"reopen",observed:"restored",evidence:"fixture" };
let scenario, key, tip, waves, reviews, decisions, calls, helpers;
globalThis.T3 = {
  store, title:value,tags:value, every:value, workflow(name,options,body){
    const w = {options,body}; registry.set(name,w); return w;
  },
  *step(name,_,eff){assert(!calls.has(name),"duplicate step "+name);calls.add(name);return yield* eff;},
  *ask(name){assert.equal(name,"confirm-control");return option({choice:"reject"});},
  *stop(reason){throw new Error(reason);},
  agent:{ *try(name,opts){
    if(name.startsWith("final-qa")){
      assert(!opts.thread);assert.equal(opts.model.options[0].value,"high");
      reviews++;
      const fail = (scenario==="repair" && reviews===1) || scenario==="fail";
      const headSha=scenario==="bad-head"?sha(8):tip;
      if(scenario==="moved")tip=sha(9);
      return {outcome:"done",value:{headSha,verdict:fail?"fail":"pass",browserQaRan:true,criteriaResults:[proof],
        missingRequirements:[],blockers:[],majors:[],followUps:[],summary:"verified"}};
    }
    if(!decisions++)assert.equal(opts.model.options[0].value,"persistent");
    else assert.equal(opts.thread,"same-thread");
    if(scenario==="pause" && decisions===1) {
      const s = JSON.parse(rows.get(key));s.paused=true;s.revision++;rows.set(key,JSON.stringify(s));
    }
    return {outcome:"done",thread:"same-thread",value:{action:waves<2||reviews?"wave":"final-qa",
      objective:"reopen",criterionIds:["restore"],reason:"check restoration"}};
  }},
  *wait(){const s=JSON.parse(rows.get(key));s.paused=false;s.revision++;rows.set(key,JSON.stringify(s));},
  *invoke(name,w,input){
    assert.equal(w,registry.get("mission-wave"));
    const s=JSON.parse(rows.get(key));
    assert.equal(s.brief,"brief");assert.equal(s.active.input.goal.trim(),"reopen");
    assert.equal(input.token,s.active.token);assert.equal(input.slot,++waves);
    if(scenario==="blocked")return {outcome:"stopped",reason:"qa-failed"};
    s.active.child="child-"+waves;
    const startSha=tip;tip=sha(waves);s.active.candidate=tip;s.active.cleaned=true;
    rows.set(key,JSON.stringify(s));
    return {outcome:"completed",value:{runId:s.active.child,itemId:s.active.input.itemId,repo:card.repo,trunk:"main",startSha,
      outcome:"landed",cleanupOk:scenario!=="dirty",qaPassed:true,candidateSha:tip,qaSha:scenario==="wrong"?sha(8):tip,
      publishedSha:tip,criteriaResults:[proof]}};
  }
};
async function finish(generator){
  let next=generator.next();
  while(!next.done) next=generator.next(await next.value);
  return next.value;
}
try {
  const source = fs.readFileSync(new URL("../../../workflows/run-swarm.ts",import.meta.url),"utf8");
  const file = path.join(dir,"mission.mts");
  fs.writeFileSync(file,source+'\nexport {missionBatch,admitVm,recordWave,missionKey,missionEnrollment,missionModels,applyControl,claimMission,reserveWave,missionPermit,loadMission}; export function mock(setup,live){ missionSetup=setup;missionTip=live; }');
  helpers=await import(pathToFileURL(file).href);
  fs.mkdirSync(path.dirname(helpers.missionEnrollment),{recursive:true});fs.writeFileSync(helpers.missionEnrollment,"");
  helpers.mock(async()=>scenario==="invalid"?{error:"Invalid card"}:({project:"p",brief:"brief",tip,policy:"ok",isolation:""}),async()=>({tip,policy:"ok"}));
  key=helpers.missionKey(card);
  const models=helpers.missionModels();
  for (const role of ["worker","workerEscalation"]) {
    assert.equal(models[role].model,"claude-opus-5-5");assert.equal(models[role].options[0].value,"high");
  }
  assert.equal(models.planner.model,"gemini-4-neon");
  assert.equal(models.qaUi.model,"gpt-6.3-astra");assert.deepEqual(models.qaUi,models.qaSystems);
  assert(models.plannerExplicit && models.qaExplicit);
  for (const [mode,outcome,count,qa] of [
    ["pass","complete",2,1],["repair","complete",3,2],["fail","incomplete",3,2],
    ["wrong","blocked",1,0],["dirty","blocked",1,0],["blocked","blocked",1,0],
    ["bad-head","blocked",2,1],["moved","blocked",2,1],["pause","complete",2,1],["invalid","invalid",0,0],
  ]){
    tip=sha(0);scenario=mode;waves=reviews=decisions=0;calls=new Set();rows.clear();
    const parent=registry.get("run-mission");
    const run=finish(parent.body(card,{id:"parent"}));
    if(mode==="invalid")await assert.rejects(run,/Invalid card/);
    else {
      const report=await run;
      assert.equal(report.outcome,outcome,mode);
      assert.equal(report.vmMinutesLeft,360-90*count);
      assert.equal(report.vmCreatesLeft,12-3*count);
      if(mode==="dirty")assert(!helpers.recordWave(JSON.parse(rows.get(key)),report.history[0]));
      await finish(parent.options.onEnd(card,{id:"parent"}));
      assert(![...rows.keys()].some(k=>k.startsWith("mission-owner/")));
    }
    assert.equal(waves,count);assert.equal(reviews,qa);
  }
  await assert.rejects(finish(registry.get("mission-control").body({
    repo:card.repo,missionId:card.missionId,requestId:"control",expectedRevision:1,action:"pause",
  })),/Control not approved/);
  rows.clear();
  const claim = (id,c=card)=>finish(helpers.claimMission(c,id,"ok",sha(0),"brief"));
  assert(await claim("a"));assert(await claim("a"));assert(!await claim("b"));
  assert(!await claim("b",{...card,missionId:"other"}));
  const state=JSON.parse(rows.get(key));
  const steer={action:"steer",requestId:"one",expectedRevision:1,text:"focus"};
  assert(helpers.applyControl(state,steer).accepted);
  assert.equal(helpers.applyControl(state,steer).revision,2);
  assert(!helpers.applyControl(state,{...steer,requestId:"two"}).accepted);
  assert(!helpers.applyControl(state,{...steer,text:"another objective"}).accepted);
  const paused={...state,paused:true,waitName:"pause-2",requests:[]};
  assert.equal(helpers.applyControl(paused,{...steer,expectedRevision:2}).waitName,"pause-2");
  assert.equal(helpers.applyControl(paused,{action:"resume",requestId:"resume",expectedRevision:3}).waitName,"pause-2");
  const decision={action:"wave",objective:"a",criterionIds:["restore"]};
  assert.equal(helpers.reserveWave(state,1,decision),null);
  const a=helpers.reserveWave(state,2,decision);
  assert.equal(helpers.reserveWave(state,2,decision).token,a.token);
  assert.equal(state.vmCreatesLeft,9);
  a.child="actual";rows.set(key,JSON.stringify(state));
  const permit=id=>finish(helpers.missionPermit({key},id));
  assert(!await permit("foreign"));assert(await permit("actual"));
  state.stopping=true;rows.set(key,JSON.stringify(state));assert(!await permit("actual"));
  const ctx={runId:"r",ledgerKey:"vms",deadline:Date.now()+120*60000,
    spec:{repo:card.repo,expectedSha:sha(0)},limits:{maxVmCreates:3,maxVmMinutes:120},onChange:()=>value()};
  assert((await finish(helpers.admitVm(ctx,"worker",40,true))).ok);
  Object.assign(rows.get("vms").leases[0],{state:"parked",activeSince:null,reservedMinutes:0});
  ctx.deadline=Date.now()+20*60000;
  assert.match((await finish(helpers.admitVm(ctx,"worker",40,false))).message,/Resume refused/);
  // Game Lab: the first two leases used 20.78 minutes of a 90-minute wave.
  const wave={...ctx,runId:"hc1",ledgerKey:"hc1",deadline:Date.now()+120*60000,
    limits:{maxVmCreates:3,maxVmMinutes:90}};
  const slots=["worker-0","worker-1"];
  const batch=(ids=slots,opts=wave)=>finish(helpers.missionBatch(opts,ids,true));
  assert.deepEqual((await batch()).grants,[30,30]);
  assert.deepEqual((await batch(slots,{...wave,reserveVerifier:true})).grants,[26,26]);
  const park=(i,used)=>Object.assign(rows.get("hc1").leases[i],
    {state:"parked",activeSince:null,reservedMinutes:0,activeMinutes:used});
  for(const [i,cap] of [50,40].entries()){
    assert.equal((await finish(helpers.admitVm(wave,slots[i],cap,true))).grant,cap);
    park(i,[16.20,4.58][i]);
  }
  assert.deepEqual((await batch()).grants,[50]);
  assert((await finish(helpers.admitVm(wave,slots[0],50,false))).ok);
  assert.match((await finish(helpers.admitVm(wave,slots[1],40,false))).message,/Resume refused/);
  park(0,24);
  assert.deepEqual((await batch(slots.slice(1))).grants,[40]);
  assert((await finish(helpers.admitVm(wave,slots[1],40,false))).ok);
  park(1,20);
  assert.match((await batch()).error,/needs 50 minutes, 46 available/);
  assert.match((await batch(slots.slice(1),{...wave,deadline:Date.now()+20*60000})).error,/before deadline/);
  rows.delete("mission-ttl/hc1/worker-1");
  assert.match((await batch(slots.slice(1))).error,/invalid lifetime/);
  console.log("Mission loop, receipts, controls, replay, model routing and ownership passed");
} finally { fs.rmSync(dir,{force:true,recursive:true}); }
