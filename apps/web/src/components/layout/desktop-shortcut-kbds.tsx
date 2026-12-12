import { Kbd, KbdGroup } from "@spiritagent/ui/kbd";
import {
  isMacDesktopPlatform,
  modAltLetterShortcutKbdKeys,
  modBracketShortcutKbdKeys,
  modCommaShortcutKbdKeys,
  modLetterShortcutKbdKeys,
  modShiftLetterShortcutKbdKeys,
} from "@/lib/desktop-shell";

export function ThreadSidebarShortcutKbd() {
  const keys = modLetterShortcutKbdKeys("B");

  return (
    <KbdGroup>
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
    <KbdGroup>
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

export function NewToolTabShortcutKbd() {
  const keys = modLetterShortcutKbdKeys("T");

  return (
    <KbdGroup>
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>T</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function WorkspaceToolsShortcutKbd() {
  const keys = modAltLetterShortcutKbdKeys("B");

  return (
    <KbdGroup>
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

export function WorkspaceToolsFullScreenShortcutKbd() {
  const keys = modShiftLetterShortcutKbdKeys("M");

  return (
    <KbdGroup>
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>Shift</Kbd>
          <span>+</span>
          <Kbd>M</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function SettingsShortcutKbd() {
  const keys = modCommaShortcutKbdKeys();

  return (
    <KbdGroup>
      {isMacDesktopPlatform() ? (
        keys.map((key) => <Kbd key={key}>{key}</Kbd>)
      ) : (
        <>
          <Kbd>Ctrl</Kbd>
          <span>+</span>
          <Kbd>,</Kbd>
        </>
      )}
    </KbdGroup>
  );
}

export function HistoryBackShortcutKbd() {
  const keys = modBracketShortcutKbdKeys("[");

  return (
    <KbdGroup>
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
    <KbdGroup>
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
