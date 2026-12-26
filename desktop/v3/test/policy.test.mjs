import test from "node:test";
import assert from "node:assert/strict";
import { trusted, capabilities } from "../policy.mjs";
test("only exact top frame of trusted window", () => {
  const f = { url: "file:///app" },
    w = { mainFrame: f };
  assert.ok(trusted(w, f, w, f.url));
  assert.ok(!trusted(w, { ...f }, w, f.url));
  assert.ok(!trusted({}, f, w, f.url));
  assert.ok(!trusted(w, f, w, "file:///other"));
  assert.equal(capabilities("linux", true, "basic_text").secure, false);
});
