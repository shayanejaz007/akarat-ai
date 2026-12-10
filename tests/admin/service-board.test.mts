import assert from "node:assert/strict";
import { test } from "node:test";
import { SERVICE_OPEN, SERVICE_STATUS, SERVICE_STATUSES, serviceCanMove } from "../../app/admin/_lib/labels.ts";

test("the board has a labelled column for every status the database allows", () => {
  assert.deepEqual(SERVICE_STATUSES, ["pending", "under_review", "accepted", "in_progress", "completed", "rejected", "cancelled"]);
  for (const s of SERVICE_STATUSES) assert.ok(SERVICE_STATUS[s], s);
  for (const s of SERVICE_OPEN) assert.ok(SERVICE_STATUSES.includes(s), s);
});

test("an admin can move a request between any two columns except cancelled", () => {
  const open = SERVICE_STATUSES.filter(s => s !== "cancelled");
  for (const from of open) for (const to of open) assert.equal(serviceCanMove(from, to), from !== to, `${from} → ${to}`);
});

test("only the customer cancels, and a cancelled request stays where it is", () => {
  for (const s of SERVICE_STATUSES) {
    assert.equal(serviceCanMove(s, "cancelled"), false, `${s} → cancelled`);
    assert.equal(serviceCanMove("cancelled", s), false, `cancelled → ${s}`);
  }
  assert.equal(serviceCanMove("pending", "archived"), false);
});
