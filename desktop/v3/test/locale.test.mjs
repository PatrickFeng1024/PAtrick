import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { join } from "node:path";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import localePlugin, { localizeJSX } from "../locale.mjs";

const base = join(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "locale-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "ui.jsx"),
    `
 import {useState} from "react";
 import {renderToStaticMarkup} from "react-dom/server";
 const stages={draft:"草稿"};
 function Utilities({raw}){
 const [tab]=useState("偏好");
 return <section><h2>{tab}</h2>
 {["偏好","历史会话"].map(t=><button key={t} data-value={t}>{t}</button>)}
 {tab==="偏好"&&<span>语言</span>}
 <textarea value={raw} readOnly placeholder="输入工作内容和要求…" aria-label="工作要求"/>
 <select defaultValue="设置"><option value="设置">设置</option><option>发送</option></select>
 <pre>{raw}</pre><p title={raw}>{raw || "无项目"}</p>
 <button title={"设置 "+raw}>{stages.draft}</button>
 </section>
 }
 function App({language,raw}){
 const [state]=useState({settings:{language}});
 return <div><h1>今天想完成什么？</h1><Utilities raw={raw}/></div>
 }
 export const render=(language,raw)=>renderToStaticMarkup(<App language={language} raw={raw}/>);
 `,
  );
  const result = await build({
    absWorkingDir: base,
    entryPoints: [join(dir, "ui.jsx")],
    bundle: true,
    jsx: "automatic",
    platform: "node",
    format: "cjs",
    external: ["react", "react-dom/server"],
    plugins: [localePlugin()],
    write: false,
  });
  const mod = { exports: {} };
  new Function("module", "require", result.outputFiles[0].text)(mod, require);
  return mod.exports.render;
}

test("English static labels, accessible names, fallbacks and nested components", async (t) => {
  const render = await fixture(t);
  const html = render("en", "设置");
  for (const piece of [
    "What would you like to accomplish today?",
    "Preferences",
    "Chat history",
    "Language",
    'aria-label="Task request"',
    'placeholder="Describe the task and requirements…"',
    'title="Settings 设置"',
    "Draft",
  ])
    assert.ok(html.includes(piece), piece);
  assert.match(render("en", ""), /No project/);
  assert.match(render("zh", "设置"), /今天想完成什么？/);
  assert.equal(render(undefined, "设置"), render("zh", "设置"));
});
test("user values identical to labels, mode keys and implicit option values stay literal", async (t) => {
  const render = await fixture(t);
  const html = render("en", "发送");
  for (const piece of [
    'data-value="偏好"',
    'value="设置"',
    "<option>发送</option>",
    "<pre>发送</pre>",
    'title="发送"',
    ">发送</textarea>",
  ])
    assert.ok(html.includes(piece), piece);
  assert.match(
    render("en", "<script>设置</script>"),
    /&lt;script&gt;设置&lt;\/script&gt;/,
  );
});
test("translation never rewrites command payloads, comparisons or unrelated files", async () => {
  const source =
    'function WorkActions(){return <button value="发送" disabled={mode==="发送"} onClick={()=>call("发送",{action:"设置"})}>发送</button>}';
  const output = await localizeJSX(source, "ui.jsx");
  assert.ok(
    output.includes(
      'value="发送" disabled={mode==="发送"} onClick={()=>call("发送",{action:"设置"})}',
    ),
  );
  assert.ok(output.includes('"Send"'));
  assert.equal(await localizeJSX(source, "Other.jsx"), source);
});
const root = existsSync(join(base, "ui.jsx")) ? base : process.cwd();
test(
  "current desktop renderer bundles with locale plugin",
  { skip: !existsSync(join(root, "ui.jsx")) },
  async () => {
    const result = await build({
      absWorkingDir: root,
      entryPoints: ["ui.jsx"],
      platform: "browser",
      jsx: "automatic",
      bundle: true,
      minify: true,
      write: false,
      outdir: "dist",
      loader: { ".svg": "dataurl" },
      plugins: [localePlugin()],
    });
    const css = result.outputFiles.find((f) => f.path.endsWith("ui.css")).text;
    assert.match(css, /\.patrick-brand\{/);
    assert.doesNotMatch(css, /\.brand::?before\{/);
    const output = result.outputFiles.find((f) =>
      f.path.endsWith("ui.js"),
    ).text;
    for (const label of [
      "./patrick.png",
      "Orchestration",
      "Agents",
      "Learning",
      "Save settings",
      "My twin",
      "Feishu settings",
      "Skip and start working",
    ])
      assert.ok(output.includes(label), label);
    assert.ok(!output.includes("prettier/plugins"));
  },
);
