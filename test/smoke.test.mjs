/**
 * Smoke tests for dsh-rtk-plugin: module shape and config defaults.
 * No harness mount required — these verify the published surface.
 * @module dsh-rtk-plugin/test/smoke
 */
import test from "node:test";
import assert from "node:assert/strict";
import { name, inject, Config, apply, guardReason, RTK_NS, BRIDGE_PREFIX, buildPromptText } from "../index.js";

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
  assert.equal(resolved.enabled, true);
});

test("Config keeps an explicit rtkPath", () => {
  const resolved = Config({ rtkPath: "/opt/homebrew/bin/rtk" });
  assert.equal(resolved.rtkPath, "/opt/homebrew/bin/rtk");
});

test("Config respects enabled false", () => {
  const resolved = Config({ enabled: false });
  assert.equal(resolved.enabled, false);
});

test("Config exposes RTK namespace and bridge prefix", () => {
  assert.equal(String(RTK_NS), "rtk");
  assert.equal(BRIDGE_PREFIX, "/api/dsh-rtk");
});

test("buildPromptText is empty when disabled", () => {
  assert.equal(buildPromptText({ enabled: false, guardBash: true, rtkPath: "rtk" }), "");
});

test("buildPromptText mentions rtk and guard when enabled", () => {
  const text = buildPromptText({ enabled: true, guardBash: true, rtkPath: "rtk" });
  assert.ok(text.includes("rtk"), "prompt mentions rtk");
  assert.ok(text.includes("guard") || text.includes("denied"), "prompt mentions guard");
  assert.ok(text.includes("# no-rtk") || text.includes("no-rtk"), "prompt mentions bypass");
});

test("buildPromptText mentions opt-in when guard off", () => {
  const text = buildPromptText({ enabled: true, guardBash: false, rtkPath: "rtk" });
  assert.ok(text.includes("opt-in") || text.includes("Guard is off") || text.includes("guard"), "prompt mentions guard off");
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
