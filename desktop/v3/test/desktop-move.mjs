import { _electron } from "playwright";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  realpathSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const base = realpathSync(mkdtempSync(join(tmpdir(), "patrick-move-")));
const [a, b, c] = ["A", "B", "C"].map((x) => {
  const p = join(base, x);
  mkdirSync(p, { mode: 0o700 });
  return p;
});
writeFileSync(join(c, "untouched"), "local");
const launch = () =>
  _electron.launch({
    ...(process.env.APP_BIN
      ? { executablePath: process.env.APP_BIN }
      : { args: ["."] }),
    env: { ...process.env, PATRICK_V3_HOME: a },
    timeout: 30000,
  });
let app = await launch();
try {
  const page = await app.firstWindow({ timeout: 15000 });
  page.setDefaultTimeout(12000);
  await page.getByRole("button", { name: "跳过，直接开工" }).last().click();
  await page.getByLabel("工作要求").fill("remember this");
  await page
    .locator("nav .work")
    .filter({ hasText: "remember this" })
    .waitFor();
  assert.equal(
    await page.evaluate(
      async () => (await globalThis.patrick.snapshot()).works[0]?.goal,
    ),
    "remember this",
  );
  const move = async (to) => {
    await app.evaluate(({ dialog }, dest) => {
      dialog.showOpenDialog = async () => ({ filePaths: [dest] });
      dialog.showMessageBox = async () => ({ response: 1 });
    }, to);
    return page.evaluate(async () =>
      globalThis.patrick.moveWorkspace({
        rev: (await globalThis.patrick.snapshot()).settings.rev,
      }),
    );
  };
  await assert.rejects(move(c), /DESTINATION_NOT_EMPTY/);
  assert.equal(
    await page.evaluate(async () => (await globalThis.patrick.snapshot()).dir),
    a,
  );
  assert.ok(await move(b));
  assert.ok(existsSync(join(a, "events.db")));
  assert.ok(existsSync(join(c, "untouched")));
  await app.close();
  app = await launch();
  const restored = await app.firstWindow({ timeout: 15000 });
  await restored.locator("nav .work").first().click();
  assert.equal(
    await restored.getByLabel("工作要求").inputValue(),
    "remember this",
  );
  assert.equal(
    await restored.evaluate(
      async () => (await globalThis.patrick.snapshot()).dir,
    ),
    b,
  );
  console.log(
    "move rejects merge, retains original and reopens the verified target",
  );
} finally {
  await app.close();
  rmSync(base, { recursive: true, force: true });
}
