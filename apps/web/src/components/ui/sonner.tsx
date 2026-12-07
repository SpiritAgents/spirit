import { useAppearance } from "@/hooks/useAppearance";
import { Toaster as UiToaster } from "@spiritagent/ui/sonner";
import type { ToasterProps } from "sonner";

export function Toaster(props: ToasterProps) {
  const { appearance = "system" } = useAppearance();
  return <UiToaster theme={appearance} {...props} />;
}
