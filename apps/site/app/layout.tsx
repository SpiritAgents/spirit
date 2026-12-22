import type { Metadata } from "next";
import type { ReactNode } from "react";
import { product } from "@spiritagent/product";

export const metadata: Metadata = {
  title: product.name,
  icons: {
    icon: [
      {
        url: "/app-icon-light.png",
        type: "image/png",
        sizes: "64x64",
        media: "(prefers-color-scheme: light)",
      },
      {
        url: "/app-icon-dark.png",
        type: "image/png",
        sizes: "64x64",
        media: "(prefers-color-scheme: dark)",
      },
    ],
  },
};

/** Root layout passes through; locale layout owns `<html lang>`. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return children;
}
