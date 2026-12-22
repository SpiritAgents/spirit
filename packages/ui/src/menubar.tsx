import { MenuTrigger } from "@ui-sdk/react/menu";
import { Menubar as SdkMenubar } from "@ui-sdk/react/menubar";
import type { ComponentProps } from "react";

import { DESKTOP_OUTLINE_BORDER } from "./chrome.js";
import { cn } from "./cn.js";
import { useDirection } from "./direction.js";
import { MenuSurface, type MenuSurfaceProps } from "./menu-parts.js";

export { Menu as MenubarMenu } from "@ui-sdk/react/menu";

export function Menubar({
  className,
  ...props
}: Omit<ComponentProps<typeof SdkMenubar>, "className"> & { className?: string }) {
  return (
    <SdkMenubar
      dir={useDirection()}
      modal={false}
      className={cn(
        "flex h-8 items-center gap-0.5 rounded-lg p-[3px]",
        DESKTOP_OUTLINE_BORDER,
        className,
      )}
      {...props}
    />
  );
}

export function MenubarTrigger({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuTrigger>, "className"> & { className?: string }) {
  return (
    <MenuTrigger
      className={cn(
        "flex cursor-pointer items-center rounded-sm px-1.5 py-[2px] text-sm outline-none select-none",
        "hover:bg-canvas-hover focus:bg-canvas-hover focus-visible:ring-2 focus-visible:ring-ring/50 data-open:bg-canvas-hover",
        className,
      )}
      {...props}
    />
  );
}

export function MenubarContent(props: MenuSurfaceProps) {
  return <MenuSurface kind="menubar" alignOffset={-4} sideOffset={8} {...props} />;
}

export {
  MenuAction as MenubarItem,
  MenuDivider as MenubarSeparator,
  MenuKeyHint as MenubarShortcut,
} from "./menu-parts.js";
