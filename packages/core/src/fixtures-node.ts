import { readFileSync } from "node:fs";
import type { Fixture } from "./fixtures.js";

const FIXTURES_DIR = new URL("../../../fixtures/", import.meta.url);

export function readFixture(name: string): Fixture {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES_DIR), "utf8")) as Fixture;
}
