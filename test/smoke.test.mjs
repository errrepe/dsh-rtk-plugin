/**
 * Smoke tests for dsh-rtk-plugin: module shape and config defaults.
 * No harness mount required — these verify the published surface.
 * @module dsh-rtk-plugin/test/smoke
 */
import test from "node:test";
import assert from "node:assert/strict";
import { name, inject, Config, apply, guardReason } from "../index.js";

test("exports a cordis plugin shape", () => {
  assert.equal(name, "rtk-tool");
  assert.ok(Array.isArray(inject), "inject must be an array");
  for (const service of ["tools", "shell", "shellEnv", "systemPrompt"]) {
    assert.ok(inject.includes(service), `inject must declare ${service}`);
  }
  assert.equal(typeof apply, "function");
});

test("Config defaults rtkPath to PATH resolution", () => {
  const resolved = Config({});
  assert.equal(resolved.rtkPath, "rtk");
  assert.equal(resolved.guardBash, true);
});

test("Config keeps an explicit rtkPath", () => {
  const resolved = Config({ rtkPath: "/opt/homebrew/bin/rtk" });
  assert.equal(resolved.rtkPath, "/opt/homebrew/bin/rtk");
});

test("guardReason denies wrappable single bash commands", () => {
  assert.ok(guardReason("grep foo")?.includes("rtk"), "grep -> rtk");
  assert.ok(guardReason("rg pattern")?.includes("rtk"), "rg -> rtk");
  assert.ok(guardReason("ls -la")?.includes("rtk"), "ls -> rtk");
  assert.ok(guardReason("git status")?.includes("rtk"), "git -> rtk");
  assert.ok(guardReason("cat file.txt")?.includes("read"), "cat -> read");
  assert.equal(guardReason("grep foo | wc -l"), undefined, "pipe -> allow");
  assert.equal(guardReason("grep foo # no-rtk"), undefined, "bypass -> allow");
  assert.equal(guardReason("grep foo # raw"), undefined, "bypass raw -> allow");
  assert.equal(guardReason("echo hi"), undefined, "non-wrappable -> allow");
  // env-prefixed grep must still route
  assert.ok(guardReason("FOO=1 grep foo")?.includes("rtk"));
});
