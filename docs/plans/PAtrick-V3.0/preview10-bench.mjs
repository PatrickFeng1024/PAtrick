// Local CPU microbenchmarks. No account, filesystem reads of user data, IPC or network.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { conversation } from "../../../desktop/v3/transcript.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
let checksum = 0;
function bench(title, oldPath, nextPath, iterations) {
  assert.deepEqual(oldPath(), nextPath(), title);
  const pairs = [[], []];
  const fns = [oldPath, nextPath];
  for (let i = 0; i < 15; i++) {
    for (const k of i % 2 ? [0, 1] : [1, 0]) {
      const t = performance.now();
      for (let j = 0; j < iterations; j++) checksum += fns[k]().length;
      if (i >= 4) pairs[k].push((performance.now() - t) / iterations);
    }
  }
  const [before, after] = pairs.map(a => a.sort((x,y)=>x-y)[5]);
  return {title, iterations, beforeUs:+(before*1e3).toFixed(3), afterUs:+(after*1e3).toFixed(3), ratio:+(before/after).toFixed(2)};
}
const goal = "  先给我两个选择。\n保留原文  ";
const materials = Array.from({length:8},(_,i)=>({id:i,text:"项目资料。".repeat(150)}));
const blocks = text => JSON.stringify([{type:'text',text}]);
const results = [];
// Isolate the redundant wrapping and reconstruction. Neither path includes agent time.
results.push(bench("R1 · 还原本人正文", () => {
  const packed = JSON.stringify({ownerText:goal,context:materials,scope:[],request:"plan"},null,2);
  const hash = digest(packed);
  assert.equal(hash.length,64);
  return blocks(JSON.parse(packed).ownerText);
},()=>blocks(goal),250));
const records = new Map(Array.from({length:10000},(_,i)=>[i,{key:(i%50?"event:":"work:")+i,seq:i,value:{i}}]));
const scan = ()=>Array.from(records.values()).filter(r=>r.key.startsWith("work:")).sort((a,b)=>b.seq-a.seq).map(r=>r.value);
const cached = scan();
results.push(bench("R2 · 同水位重复工作查询",scan,()=>cached.slice(),120));
const messages=Array.from({length:160},(_,i)=>({by:"Codex",text:"检索说明 "+i+"\n"+"行内代码与表格。".repeat(100)}));
const render=()=>conversation(messages).map(m=>m.body);
const rows=render();
results.push(bench("R3 · 流式更新时已提交文本",render,()=>rows.slice(),35));
assert.ok(checksum > 0);
console.log(JSON.stringify({node:process.version,platform:process.platform,arch:process.arch,rounds:11,results},null,2));
