// "Use my location" fills a form's street line from Google's answer for the
// point (lib/geo.js streetOf): the street, its number and the area, never a
// plus code, and never the town or country the dropdowns already hold.
import { test } from "node:test";
import assert from "node:assert/strict";
import { streetOf, nearestArea } from "../../lib/geo.js";
import * as MARKET from "../../data/market.js";

const part = (long_name: string, ...types: string[]) => ({ long_name, types });

test("the street, its number and the area", () => {
  const results = [
    { formatted_address: "8G3Q+2V Amman, Jordan", address_components: [part("8G3Q+2V", "plus_code")] },
    {
      formatted_address: "Wasfi Al-Tal St 23, Amman, Jordan",
      address_components: [
        part("23", "street_number"),
        part("Wasfi Al-Tal Street", "route"),
        part("Khalda", "neighborhood", "political"),
        part("Amman", "locality", "political"),
        part("Jordan", "country", "political"),
      ],
    },
  ];
  assert.equal(streetOf(results), "Wasfi Al-Tal Street 23, Khalda");
});

test("Arabic joins with the Arabic comma", () => {
  const results = [{ formatted_address: "x", address_components: [part("شارع وصفي التل", "route"), part("خلدا", "neighborhood")] }];
  assert.equal(streetOf(results, "ar"), "شارع وصفي التل، خلدا");
});

test("a named building leads, without saying the area twice", () => {
  const results = [{
    formatted_address: "x",
    address_components: [part("Taj Mall", "premise"), part("Abdoun", "neighborhood"), part("Abdoun", "sublocality")],
  }];
  assert.equal(streetOf(results), "Taj Mall, Abdoun");
});

test("nothing finer than a town is no street", () => {
  assert.equal(streetOf([{ formatted_address: "Amman, Jordan", address_components: [part("Amman", "locality")] }]), "");
  assert.equal(streetOf([]), "");
  assert.equal(streetOf(undefined), "");
});

test("a point in Amman names an Amman neighbourhood", () => {
  const near = nearestArea(MARKET, { lat: 31.9993, lng: 35.8337 });
  assert.equal(near.city_id, "amman");
  assert.ok(near.neighborhood_id, "a neighbourhood within 6 km");
});
