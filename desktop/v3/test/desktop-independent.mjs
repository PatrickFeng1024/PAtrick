import { _electron } from "playwright";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const appBin = process.env.APP_BIN;
assert.ok(appBin, "APP_BIN environment variable is required");

const rawHome = mkdtempSync(join(tmpdir(), "third-"));
const home = realpathSync(rawHome);

const logPass = (name) => console.log(`PASS: ${name}`);

async function launchInstance() {
  const app = await _electron.launch({
    executablePath: appBin,
    args: ["--use-mock-keychain", "--disable-background-networking"],
    env: {
      HOME: home,
      USERPROFILE: home,
      CFFIXED_USER_HOME: home,
      CODEX_HOME: join(home, ".codex"),
      PATRICK_CODEX_PATH: join(home, "no-codex"),
      PATRICK_AGY_PATH: join(home, "no-agy"),
      PATRICK_V3_HOME: home,
    },
    timeout: 40000,
  });
  // Entering Agents now checks public release channels automatically.
  await app.evaluate(() => {
    globalThis.fetch = async () => {
      throw Error("synthetic offline");
    };
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  return { app, page };
}

const tab = (page, name) =>
  page.locator(".tabs").getByRole("button", { name, exact: true });
const policyArea = (page) =>
  page.getByRole("textbox", { name: "编排", exact: true });

let currentApp = null;

try {
  // --- Session 1: Initial configuration, UI inspection, and multi-draft authoring ---
  const s1 = await launchInstance();
  currentApp = s1.app;
  const page1 = s1.page;

  await page1
    .getByRole("button", { name: "跳过，直接开工", exact: true })
    .last()
    .click();
  await page1.getByLabel("工作要求", { exact: true }).waitFor();
  logPass("Onboarding skipped cleanly");

  // 1. Automatic local probes must not grant either agent access.
  await page1.getByRole("button", { name: "设置", exact: true }).click();
  await tab(page1, "偏好").waitFor();
  const tabs = ["偏好", "编排", "智能体", "聊天", "学习"];
  assert.deepEqual(await page1.locator(".tabs button").allInnerTexts(), tabs);
  await tab(page1, "智能体").click();
  await page1.waitForFunction(async () => {
    const { quota } = await globalThis.patrick.snapshot({ compact: true });
    return ["Codex", "Antigravity"].every((name) =>
      Number.isFinite(quota[name]?.at),
    );
  });
  const versions = page1.locator(".channel-info").getByRole("status");
  await versions
    .filter({ hasText: /^(暂时无法检查|此渠道暂未公布版本)$/ })
    .nth(1)
    .waitFor();
  assert.equal(await versions.count(), 2);
  for (const name of ["Codex", "Antigravity"]) {
    const grant = page1.getByRole("checkbox", {
      name: "允许 " + name,
      exact: true,
    });
    assert.equal(await grant.isChecked(), false);
  }
  assert.equal(
    await page1.getByRole("button", { name: /^(刷新状态|检查版本)$/ }).count(),
    0,
  );
  assert.equal(
    await page1.getByRole("heading", { name: "智能体", exact: true }).count(),
    0,
  );
  logPass("Settings: five tabs and automatic agent status checks");

  await tab(page1, "学习").click();
  const learning = page1.getByRole("region", { name: "历史与学习" });
  await learning.waitFor();
  assert.equal(
    await learning.getByRole("checkbox", { checked: true }).count(),
    0,
  );
  assert.equal(
    await learning.getByRole("button", { name: "关闭学习面板" }).count(),
    0,
  );

  const policyText = "  QA-Policy-Line-1\n    Indented-Rule-2  ";
  await tab(page1, "编排").click();
  await policyArea(page1).fill(policyText);

  // Mobile chat config tab: click only, verify 飞书 text, do NOT enable credentials
  await tab(page1, "聊天").click();
  await page1.getByRole("region", { name: "飞书配置" }).waitFor();
  assert.ok(
    await page1
      .getByRole("button", { name: "连接飞书", exact: true })
      .isDisabled(),
  );
  logPass("Settings: 聊天 renders 飞书 without enabling credentials");

  // Save settings and verify via snapshot API
  await page1.getByRole("button", { name: "保存设置", exact: true }).click();
  // On Chat, the save button disappears once the local revision matches the persisted settings.
  await page1
    .getByRole("button", { name: "保存设置", exact: true })
    .waitFor({ state: "detached" });
  const savedSettings1 = await page1.evaluate(
    async () => (await globalThis.patrick.snapshot()).settings,
  );
  assert.equal(savedSettings1.policy, policyText);
  assert.deepEqual(savedSettings1.agents, []);
  logPass("Settings: Saved policy and verified settings snapshot");

  // Return to conversation view
  await page1.getByRole("button", { name: "← 返回对话" }).first().click();

  // 2. Check 分身 (记忆 and 判断标准)
  const cloneBtn = page1
    .getByRole("button", { name: "分身" })
    .or(page1.getByText("分身"))
    .first();
  await cloneBtn.click();
  await page1.getByText("记忆").first().waitFor({ state: "visible" });
  await page1.getByText("判断标准").first().waitFor({ state: "visible" });
  logPass("Avatar/Clone (分身): 记忆 and 判断标准 sections verified");

  const backBtnAfterClone = page1
    .getByRole("button", { name: "← 返回对话" })
    .first();
  if (await backBtnAfterClone.isVisible().catch(() => false)) {
    await backBtnAfterClone.click();
  }

  // 3. Check Learning Panel via button[title="学习任务"]
  const learnBtn = page1.locator('button[title="学习任务"]').first();
  await learnBtn.waitFor({ state: "visible" });
  await learnBtn.click();
  logPass("Learning panel: button[title=学习任务] interactive");

  const backBtnAfterLearn = page1
    .getByRole("button", { name: "← 返回对话" })
    .first();
  if (await backBtnAfterLearn.isVisible().catch(() => false)) {
    await backBtnAfterLearn.click();
  }

  // 4. Multiple standalone drafts with strict whitespace preservation (do NOT send work)
  const draftA =
    "DraftAlpha_Title\n  leading-two-spaces\n\n\tTabbedLine\nTrailingSpaces   ";
  const draftB = "DraftBeta_Title\n    four-space-indent\nLine2\n\n  EndLine ";

  const newStandaloneBtn = page1
    .locator('nav button[title="无项目对话"], button[title="无项目对话"]')
    .first();
  const reqBox1 = page1.getByLabel("工作要求").first();

  await newStandaloneBtn.click();
  await reqBox1.waitFor({ state: "visible" });
  await reqBox1.fill(draftA);
  assert.equal(
    await reqBox1.inputValue(),
    draftA,
    "Draft A immediate input mismatch",
  );

  await newStandaloneBtn.click();
  await reqBox1.waitFor({ state: "visible" });
  // Ensure fresh draft workspace or update second standalone entry
  await reqBox1.fill(draftB);
  assert.equal(
    await reqBox1.inputValue(),
    draftB,
    "Draft B immediate input mismatch",
  );

  // Switch between nav .work buttons before restart to ensure draft flush
  const workButtons1 = page1.locator("nav .work, nav button.work, .work");
  // Wait for the committed draft notification rather than the input event.
  await workButtons1.nth(1).waitFor({ state: "visible" });
  const countBefore = await workButtons1.count();
  assert.ok(
    countBefore >= 2,
    `Expected at least 2 work nav items, found ${countBefore}`,
  );

  const alphaNav1 = page1
    .locator("nav .work, .work")
    .filter({ hasText: "DraftAlpha_Title" })
    .first();
  await alphaNav1.click();
  await alphaNav1.and(page1.locator(".here")).waitFor();
  assert.equal(
    await reqBox1.inputValue(),
    draftA,
    "Draft A whitespace altered on pre-restart nav switch",
  );

  const betaNav1 = page1
    .locator("nav .work, .work")
    .filter({ hasText: "DraftBeta_Title" })
    .first();
  await betaNav1.click();
  await betaNav1.and(page1.locator(".here")).waitFor();
  assert.equal(
    await reqBox1.inputValue(),
    draftB,
    "Draft B whitespace altered on pre-restart nav switch",
  );
  logPass(
    "Multi-draft creation and pre-restart switching preserves exact whitespace",
  );

  await currentApp.close();
  currentApp = null;

  // --- Session 2: Cold restart persistence verification ---
  const s2 = await launchInstance();
  currentApp = s2.app;
  const page2 = s2.page;

  await page2.getByLabel("工作要求", { exact: true }).waitFor();

  // Verify settings persisted across cold restart
  const savedSettings2 = await page2.evaluate(
    async () => (await globalThis.patrick.snapshot()).settings,
  );
  assert.equal(savedSettings2.policy, policyText);
  assert.deepEqual(savedSettings2.agents, []);
  await page2.getByRole("button", { name: "设置", exact: true }).click();
  await tab(page2, "编排").click();
  assert.equal(
    await policyArea(page2).inputValue(),
    policyText,
    "Settings textarea did not preserve exact policy text",
  );
  logPass("Cold restart: Settings policy persisted accurately");

  await page2.getByRole("button", { name: "← 返回对话" }).first().click();

  // Verify standalone drafts and exact whitespace via nav .work buttons
  const reqBox2 = page2.getByLabel("工作要求").first();

  const alphaNav2 = page2
    .locator("nav .work, .work")
    .filter({ hasText: "DraftAlpha_Title" })
    .first();
  await alphaNav2.waitFor({ state: "visible" });
  await alphaNav2.click();
  await reqBox2.waitFor({ state: "visible" });
  assert.equal(
    await reqBox2.inputValue(),
    draftA,
    "Cold restart failure: Draft A exact whitespace was not preserved",
  );

  const betaNav2 = page2
    .locator("nav .work, .work")
    .filter({ hasText: "DraftBeta_Title" })
    .first();
  await betaNav2.waitFor({ state: "visible" });
  await betaNav2.click();
  assert.equal(
    await reqBox2.inputValue(),
    draftB,
    "Cold restart failure: Draft B exact whitespace was not preserved",
  );
  logPass(
    "Cold restart: Both standalone drafts preserved exact whitespace via nav .work selection",
  );

  await currentApp.close();
  currentApp = null;
  logPass("All independent E2E verification checks completed");
} catch (err) {
  console.error("FAIL:", err?.stack || err);
  process.exitCode = 1;
} finally {
  if (currentApp) {
    try {
      await currentApp.close();
    } catch {
      /* best effort only during test cleanup */
    }
  }
  try {
    if (home && home.startsWith(realpathSync(tmpdir()))) {
      rmSync(home, { recursive: true, force: true });
    }
  } catch {
    /* best effort only during test cleanup */
  }
}
