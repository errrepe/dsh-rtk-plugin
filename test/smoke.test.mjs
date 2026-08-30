/**
 * Smoke tests for dsh-rtk-plugin: module shape and config defaults.
 * No harness mount required — these verify the published surface.
 * @module dsh-rtk-plugin/test/smoke
 */
import test from "node:test";
import assert from "node:assert/strict";
import { name, inject, Config, apply } from "../index.js";

test("exports a cordis plugin shape", () => {
  assert.equal(name, "rtk-tool");
  assert.ok(Array.isArray(inject), "inject must be an array");
  for (const service of ["tools", "shell", "shellEnv"]) {
    assert.ok(inject.includes(service), `inject must declare ${service}`);
  }
  assert.equal(typeof apply, "function");
});

test("Config defaults rtkPath to PATH resolution", () => {
  const resolved = Config({});
  assert.equal(resolved.rtkPath, "rtk");
});

test("Config keeps an explicit rtkPath", () => {
  const resolved = Config({ rtkPath: "/opt/homebrew/bin/rtk" });
  assert.equal(resolved.rtkPath, "/opt/homebrew/bin/rtk");
});
