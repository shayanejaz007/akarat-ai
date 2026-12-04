// What a listing shows: the owner's number read the Jordanian way
// (lib/phone.js) and photos fetched at the size they are shown
// (lib/images.js). The apps follow the same rules (Phone.readable,
// ListingImage.sized).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readable } from "../../lib/phone.js";
import { sizedImg } from "../../lib/images.js";

test("an owner's number reads the Jordanian way, however it was typed", () => {
  assert.equal(readable("0 7 9526 1583"), "079 526 1583");
  assert.equal(readable("0795261583"), "079 526 1583");
  assert.equal(readable("+962 79 526 1583"), "079 526 1583");
  assert.equal(readable("00962795261583"), "079 526 1583");
  assert.equal(readable("795261583"), "079 526 1583");
  assert.equal(readable("06 5123456"), "06 512 3456");
  assert.equal(readable("+971501234567"), "+971 50 123 4567");
  assert.equal(readable("call me"), "call me");
  assert.equal(readable(""), "");
});

test("a photo in our storage is fetched resized; any other is left alone", () => {
  const ours = "https://abc123.supabase.co/storage/v1/object/public/listing-photos/p1/a.png";
  assert.equal(sizedImg(ours, 800), "https://abc123.supabase.co/storage/v1/render/image/public/listing-photos/p1/a.png?width=800&quality=75");
  assert.match(sizedImg(ours, 4000), /width=2500&quality=75$/);
  assert.equal(sizedImg("https://example.com/a.jpg", 800), "https://example.com/a.jpg");
  assert.equal(sizedImg(ours + "?token=x", 800), ours + "?token=x");
  assert.equal(sizedImg("", 800), "");
});

test("the page resizes photos by the same rule", () => {
  const page = readFileSync(new URL("../../Akarat.dc.html", import.meta.url), "utf8");
  const shared = /const SB_OBJECT = (\/.+\/);/.exec(readFileSync(new URL("../../lib/images.js", import.meta.url), "utf8"))![1];
  assert.ok(page.includes(`const SB_OBJECT = ${shared};`), "Akarat.dc.html's SB_OBJECT matches lib/images.js");
});
