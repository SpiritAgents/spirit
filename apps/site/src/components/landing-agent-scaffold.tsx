import { Info } from "lucide-react";
import Link from "next/link";
import { LandingFeatureDemoBox } from "@/components/landing-feature-demo-box";
import { LandingMultiModelReviewDemo } from "@/components/landing-multi-model-review-demo";
import { protectBrandTokens } from "@/components/no-translate";
import { useI18n } from "@/i18n/provider";
import { LANDING_FEATURE_FRAME_CLASS, LANDING_FEATURE_GRID_CLASS } from "@/lib/site-layout";
import { DISPLAY_HEADING_RHYTHM, FONT_WEIGHT_MEDIUM } from "@/lib/typography";

const CJK_SENTENCE_END_RE = /[。！？]$/;

export function LandingAgentScaffold() {
  const { messages, localizedPath } = useI18n();
  const { subscriptionNote, subscriptionNoteLink } = messages.landing.agent;

  return (
    <section
      id="agent"
      className="relative scroll-mt-(--site-nav-height) overflow-hidden bg-background"
      aria-label={messages.landing.agent.sectionAria}
    >
      <div
        className={`${LANDING_FEATURE_FRAME_CLASS} mx-auto flex flex-col py-28 sm:py-32 lg:py-40`}
      >
        <div className={LANDING_FEATURE_GRID_CLASS}>
          <div className="flex h-full items-center">
            <div className="max-w-xl space-y-4">
              <h2
                className={`max-w-lg text-[2.2rem] ${DISPLAY_HEADING_RHYTHM} ${FONT_WEIGHT_MEDIUM} text-foreground sm:text-[2.9rem]`}
              >
                {messages.landing.agent.featureHeading[0]}
                <br />
                {messages.landing.agent.featureHeading[1]}
                <br />
                {messages.landing.agent.featureHeading[2]}
              </h2>
              <p className="max-w-md text-[1.05rem] leading-relaxed text-foreground/66 sm:text-[1.15rem]">
                {protectBrandTokens(messages.landing.agent.featureBody)}
              </p>
              <p className="flex items-start gap-1.5 pt-0.5 text-xs leading-normal text-foreground/48">
                <Info className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                <span>
                  {subscriptionNote}
                  {CJK_SENTENCE_END_RE.test(subscriptionNote) ? null : " "}
                  <Link
                    href={localizedPath("/docs/providers")}
                    className="whitespace-nowrap underline decoration-foreground/30 underline-offset-3 transition-colors duration-200 hover:text-foreground hover:decoration-foreground/60 focus-visible:rounded-xs focus-visible:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {subscriptionNoteLink}
                  </Link>
                </span>
              </p>
            </div>
          </div>

          <LandingFeatureDemoBox className="grid h-auto" innerClassName="h-auto">
            <LandingMultiModelReviewDemo />
          </LandingFeatureDemoBox>
        </div>
      </div>
    </section>
  );
}
