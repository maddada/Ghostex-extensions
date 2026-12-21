import assert from "node:assert/strict";
import test from "node:test";
import { validatePanelDocument } from "./validate-panel.mjs";

function check(submit, ...permissions) {
  const messageCoordinator = { project: "app", draft: "Review this", submit };
  const items = [{ title: "Review", action: { messageCoordinator } }];
  return validatePanelDocument({ schema: 1, blocks: [{ type: "rows", id: "r", items }] }, { permissions: new Set(permissions) });
}

test("a send requires a grant and supports a draft fallback", () => {
  assert.deepEqual(check(true, "coordinators.message"), []);
  assert.deepEqual(check(true, "sessions.open"), []);
  assert.deepEqual(check(false, "sessions.open"), []);
  assert.match(check(true, "sessions.message").join(), /coordinators.message/);
  assert.match(check(false, "coordinators.message").join(), /sessions.open/);
  assert.match(check("true", "coordinators.message", "sessions.open").join(), /boolean/);
});
