import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildWindowsToastXml,
  escapeToastXml,
  parseWindowsToastActivation,
  resolveNotificationActionIndex,
  shouldUseWindowsToastXml,
} from "../../src/lib/windows-toast-xml.ts";

test("escapeToastXml escapes reserved characters", () => {
  assert.equal(escapeToastXml(`a&b<c>d"e`), "a&amp;b&lt;c&gt;d&quot;e");
});

test("buildWindowsToastXml uses background COM action arguments", () => {
  const xml = buildWindowsToastXml({
    title: "[Session] Pending",
    body: "line one\nline two",
    tag: "spirit-approval",
    actions: [
      { type: "button", text: "Allow" },
      { type: "button", text: "Deny" },
    ],
  });
  assert.match(xml, /<toast launch="type=click" activationType="background"/);
  assert.match(xml, /<action content="Allow"/);
  assert.match(xml, /arguments="type=action&amp;action=0" activationType="background"/);
  assert.match(xml, /<action content="Deny"/);
  assert.match(xml, /arguments="type=action&amp;action=1" activationType="background"/);
  assert.doesNotMatch(xml, /spirit:\/\/notification-approval/);
  assert.doesNotMatch(xml, /activationType="protocol"/);
});

test("shouldUseWindowsToastXml when actions present", () => {
  assert.equal(
    shouldUseWindowsToastXml({ title: "t", actions: [{ type: "button", text: "OK" }] }),
    true,
  );
  assert.equal(shouldUseWindowsToastXml({ title: "t" }), false);
});

test("parseWindowsToastActivation reads action index from activation details", () => {
  assert.deepEqual(parseWindowsToastActivation({ type: "action", actionIndex: 0 }), {
    kind: "action",
    actionIndex: 0,
  });
});

test("parseWindowsToastActivation reads action index from arguments", () => {
  assert.deepEqual(
    parseWindowsToastActivation({
      type: "click",
      arguments: "type=action&actionIndex=1",
    }),
    { kind: "action", actionIndex: 1 },
  );
});

test("parseWindowsToastActivation reads native action argument", () => {
  assert.deepEqual(
    parseWindowsToastActivation({
      arguments: "type=action&action=0",
    }),
    { kind: "action", actionIndex: 0 },
  );
});

test("resolveNotificationActionIndex prefers event.actionIndex", () => {
  assert.equal(resolveNotificationActionIndex({ actionIndex: 0 }, 1), 0);
  assert.equal(resolveNotificationActionIndex({}, 1), 1);
});

test("approval toast actions retain their request identity across both activation paths", () => {
  const requestId = "shown-request";
  const xml = buildWindowsToastXml({
    title: "Approval",
    requestId,
    actions: [{ type: "button", text: "Allow" }],
  });
  assert.match(xml, /action=0&amp;requestId=shown-request/);
  for (const details of [{}, { type: "action", actionIndex: 0 }]) {
    assert.deepEqual(
      parseWindowsToastActivation({
        ...details,
        arguments: `type=action&action=0&requestId=${requestId}`,
      }),
      { kind: "action", actionIndex: 0, requestId },
    );
  }
});

test("approval toast actions carry the owning session path", () => {
  const sessionPath = "C:\\Users\\me\\.spirit\\chats\\chat-a;b.json";
  const xml = buildWindowsToastXml({
    title: "Approval",
    requestId: "request-1",
    sessionPath,
    actions: [{ type: "button", text: "Allow" }],
  });
  const argumentsValue = xml.match(/arguments="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(argumentsValue);
  assert.deepEqual(parseWindowsToastActivation({ arguments: argumentsValue }), {
    kind: "action",
    actionIndex: 0,
    requestId: "request-1",
    sessionPath,
  });
});

test("approval toast body clicks carry the owning session path", () => {
  const sessionPath = "C:\\Users\\me\\.spirit\\chats\\chat-a;b.json";
  const xml = buildWindowsToastXml({
    title: "Approval",
    requestId: "request-1",
    sessionPath,
    actions: [{ type: "button", text: "Allow" }],
  });
  const launch = xml.match(/<toast launch="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(launch);
  assert.deepEqual(parseWindowsToastActivation({ arguments: launch }), {
    kind: "click",
    requestId: "request-1",
    sessionPath,
  });
});
