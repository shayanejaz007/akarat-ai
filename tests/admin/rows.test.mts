import { test } from "node:test";
import assert from "node:assert/strict";
import { allRows } from "../../lib/rows.ts";

// allRows (lib/rows.ts): PostgREST returns at most 1,000 rows a request, and
// there are 1,182 cities; a plain select silently dropped 182 of them.

const table = Array.from({ length: 1182 }, (_, i) => ({ id: `city-${i}` }));
const fake = (calls: [number, number][]) => async (from: number, to: number) => {
  calls.push([from, to]);
  return { data: table.slice(from, Math.min(to + 1, from + 1000)), error: null };
};

test("pages until a short page: every city, none twice", async () => {
  const calls: [number, number][] = [];
  const rows = await allRows(fake(calls));
  assert.equal(rows.length, 1182);
  assert.equal(new Set(rows.map(r => r.id)).size, 1182);
  assert.deepEqual(calls, [[0, 999], [1000, 1999]]);
});

test("one request when everything fits", async () => {
  const calls: [number, number][] = [];
  const rows = await allRows(async (from, to) => {
    calls.push([from, to]);
    return { data: table.slice(0, 452), error: null };
  });
  assert.equal(rows.length, 452);
  assert.equal(calls.length, 1);
});

test("an error is thrown, not taken for an empty table", async () => {
  await assert.rejects(allRows(async () => ({ data: null, error: { message: "permission denied" } })), /permission denied/);
});
