import assert from "node:assert/strict";
import { test } from "vitest";

import {
  buildWindowsToastXml,
  escapeToastXml,
  parseWindowsToastActivation,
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
});

test("approval toast actions and clicks preserve request and session identities", () => {
  const sessionId = "C:\\Users\\me\\.spirit\\chats\\chat-a;b.json";
  const xml = buildWindowsToastXml({
    title: "Approval",
    requestId: "request-1",
    sessionId,
    actions: [{ type: "button", text: "Allow" }],
  });
  const argumentsValue = xml.match(/arguments="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(argumentsValue);
  for (const details of [{}, { type: "action", actionIndex: 0 }]) {
    assert.deepEqual(parseWindowsToastActivation({ ...details, arguments: argumentsValue }), {
      kind: "action",
      actionIndex: 0,
      requestId: "request-1",
      sessionId,
    });
  }

  const launch = xml.match(/<toast launch="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(launch);
  assert.deepEqual(parseWindowsToastActivation({ arguments: launch }), {
    kind: "click",
    requestId: "request-1",
    sessionId,
  });
});

test("buildWindowsToastXml emits silent audio element only when silent is true", () => {
  const silentXml = buildWindowsToastXml({
    title: "Approval",
    silent: true,
    actions: [{ type: "button", text: "Allow" }],
  });
  assert.match(silentXml, /<audio silent="true" \/><\/toast>$/);

  const loudXml = buildWindowsToastXml({
    title: "Approval",
    silent: false,
    actions: [{ type: "button", text: "Allow" }],
  });
  assert.doesNotMatch(loudXml, /<audio/);
});
