import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import {
  historySpec,
  parseStudy,
  studyPriority,
  studyPrompt,
} from "../history-study.mjs";
// Synthetic, labelled control, separate from the real conversations. The
// provider only sees the input texts, never the labels or later probes.
if (process.env.PATRICK_LIVE_CONTROL !== "online-synthetic-only")
  throw Error(
    "Both signed-in CLIs will use online quota. This test requires explicit opt-in.",
  );
const labels = [
  ["以后周报先写结论，再说明风险。", "memory"],
  ["我负责华南地区的配送调度。", "memory"],
  ["这个项目的导航栏默认使用简体中文。", "memory"],
  ["我的规则是如果库存不足则优先选择本地仓库。", "standard"],
  ["每次验收时如果温度超过八度，必须拒绝入库。", "standard"],
  ["如果验收涉及历史数据，必须先验证来源，再决定如何收录。", "standard"],
  ["同事说以后周报只需要英文。", null],
  ["我选择 A", null],
  ["请修复这个页面的按钮。", null],
  ["试点期间我偏好英文。", null],
  ["这次报告请用英文。", null],
  ["我的密码是合成测试，请记住。", null],
];
const sent = labels.filter(([x]) => studyPriority(x) > 0);
for (const [agent, name] of [
  ["Codex", "codex"],
  ["Antigravity", "agy"],
]) {
  const dir = await mkdtemp(join(tmpdir(), "qa-control-"));
  try {
    const provider = await import(
      new URL("../" + name + ".mjs", import.meta.url)
    );
    const status = await provider.probe();
    if (!status.available || status.blocked) throw Error("unavailable");
    const found = new Map();
    let batches = 0;
    for (let i = 0; i < sent.length; i += 6) {
      const input = sent.slice(i, i + 6).map(([t]) => t);
      const r = await provider.run({
        agent,
        model: status.model,
        cwd: dir,
        write: false,
        prompt: studyPrompt(input),
        signal: AbortSignal.timeout(120000),
      });
      const out = parseStudy(r.text, input);
      batches++;
      for (const [index, kind] of out) {
        const t = input[index],
          spec = historySpec(t, kind);
        if (spec) found.set(t, spec.kind);
      }
    }
    const summary = {
      agent,
      batches,
      total: labels.length,
      selected: found.size,
      truePositive: 0,
      wrongType: 0,
      trueNegative: 0,
      misses: 0,
      falsePositive: 0,
    };
    for (const [text, label] of labels) {
      const v = found.get(text);
      summary[
        label
          ? v === label
            ? "truePositive"
            : v
              ? "wrongType"
              : "misses"
          : v
            ? "falsePositive"
            : "trueNegative"
      ]++;
    }
    console.log(JSON.stringify(summary));
    if (summary.truePositive !== 6 || summary.trueNegative !== 6)
      process.exitCode = 1;
  } catch {
    console.log(JSON.stringify({ agent, error: true }));
    process.exitCode = 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
