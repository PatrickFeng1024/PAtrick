// Exercise the real SDK inside the packaged ASAR, blocking discovery before DNS.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright";

assert.ok(process.env.APP_BIN && process.platform === "darwin");
const dir = mkdtempSync(join(tmpdir(), "patrick-mobile-offline-"));
let app;
try {
  app = await _electron.launch({
    executablePath: process.env.APP_BIN,
    args: [
      "--use-mock-keychain",
      "--disable-background-networking",
      "--no-first-run",
    ],
    env: {
      HOME: dir,
      CFFIXED_USER_HOME: dir,
      USERPROFILE: dir,
      CODEX_HOME: join(dir, ".codex"),
      PATRICK_CODEX_PATH: join(dir, "no-codex"),
      PATRICK_AGY_PATH: join(dir, "no-agy"),
      PATRICK_V3_HOME: dir,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12500);
  await app.evaluate(({ session }) => {
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["https://*/*", "wss://*/*", "http://*/*"] },
      (_r, cb) => cb({ cancel: true }),
    );
    const stop = () => {
      throw Error("synthetic offline");
    };
    globalThis.__discoveryAttempts = [];
    process.getBuiltinModule("node:https").request = (o) => {
      globalThis.__discoveryAttempts.push([o.hostname, o.path, o.method]);
      stop();
    };
    process.getBuiltinModule("node:http").request = stop;
    process.getBuiltinModule("node:tls").connect = stop;
    globalThis.fetch = stop;
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("跳过，直接开工").last().click();
  await button("设置").click();
  await button("聊天").click();
  await page.getByRole("region", { name: "飞书配置" }).waitFor();
  const initial = await page.evaluate(
    async () => (await globalThis.patrick.snapshot()).mobile,
  );
  assert.equal(initial.configured, false);
  assert.equal(initial.stage, "idle");
  assert.equal(await button("连接飞书").isDisabled(), true);
  await button("启用系统凭据库").click();
  const sentinel = "synthetic-value-for-offline-sdk-check";
  await page.getByLabel("App ID").fill("cli_0123456789abcdef");
  await page.getByLabel("App Secret").fill(sentinel);
  await button("连接飞书").click();
  await page
    .getByText("长连接失败，请核对自建应用凭据和长连接配置。", { exact: true })
    .waitFor();
  const state = await page.evaluate(() => globalThis.patrick.snapshot());
  assert.equal(state.mobile.stage, "pairing");
  assert.equal(state.mobile.link, "failed");
  assert.ok(!JSON.stringify(state).includes(sentinel));
  assert.ok(!(await page.content()).includes(sentinel));
  assert.deepEqual(await app.evaluate(() => globalThis.__discoveryAttempts), [
    ["open.feishu.cn", "/callback/ws/endpoint", "POST"],
  ]);
  await button("取消配对").click();
  await button("连接飞书").waitFor();
  assert.equal(await page.getByLabel("App Secret").inputValue(), "");
  const end = await page.evaluate(
    async () => (await globalThis.patrick.snapshot()).mobile,
  );
  assert.equal(end.configured, false);
  assert.equal(end.stage, "idle");
  console.log(
    "PASS offline SDK discovery, credential handling, failed pairing and cancellation",
  );
} finally {
  if (app) await app.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 6 });
}
