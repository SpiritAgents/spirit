"use client";

import { LandingCta } from "@/components/landing-cta";
import { Hero } from "@/components/hero";
import { LandingAgentScaffold } from "@/components/landing-agent-scaffold";
import { LandingConnectorsScaffold } from "@/components/landing-connectors-scaffold";
import { SiteFooter } from "@/components/site-footer";
import { SiteNav } from "@/components/site-nav";
import { MAIN_CONTENT_ID } from "@/lib/site-layout";

export function HomePage() {
  return (
    <>
      <SiteNav />
      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="relative z-10 outline-none">
        <Hero />
        <LandingAgentScaffold />
        <LandingConnectorsScaffold />
        <LandingCta />
      </main>
      <SiteFooter />
    </>
  );
}
