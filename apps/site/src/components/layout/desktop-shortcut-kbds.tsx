import { Kbd, KbdGroup } from "@spiritagent/ui/kbd";
import {
  isMacDesktopPlatform,
  modAltLetterShortcutKbdKeys,
  modBracketShortcutKbdKeys,
  modLetterShortcutKbdKeys,
} from "@/lib/desktop-shell";

export function ThreadSidebarShortcutKbd() {
  const keys = modLetterShortcutKbdKeys("B");

  return (
    <KbdGroup dir="ltr">
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>B</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function NewThreadShortcutKbd() {
  const keys = modLetterShortcutKbdKeys("N");

  return (
    <KbdGroup dir="ltr">
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>N</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function WorkspaceToolsShortcutKbd() {
  const keys = modAltLetterShortcutKbdKeys("B");

  return (
    <KbdGroup dir="ltr">
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>Alt</Kbd>
          <span>+</span>
          <Kbd>B</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function HistoryBackShortcutKbd() {
  const keys = modBracketShortcutKbdKeys("[");

  return (
    <KbdGroup dir="ltr">
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>[</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function HistoryForwardShortcutKbd() {
  const keys = modBracketShortcutKbdKeys("]");

  return (
    <KbdGroup dir="ltr">
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>]</Kbd>
        </>
      )}
    </KbdGroup>
  );
}
