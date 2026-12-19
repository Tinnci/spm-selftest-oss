import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Archive,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FolderCheck,
  Lock,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import bundledWhatsNew from "@/generated/whats-new.json";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type WhatsNewVisual = "preflight" | "mada" | "safety";

export type WhatsNewSlide = {
  id: string;
  badge: string | null;
  badgeZh: string | null;
  title: string;
  titleZh: string;
  description: string;
  descriptionZh: string;
  image: string | null;
  alt: string | null;
  altZh: string | null;
  visual: WhatsNewVisual | null;
  points: string[];
  pointsZh: string[];
};

export type WhatsNewManifest = {
  id: string;
  version: string;
  publishedAt: string | null;
  title: string;
  titleZh: string;
  subtitle: string;
  subtitleZh: string;
  slides: WhatsNewSlide[];
};

const DEFAULT_MANIFEST = bundledWhatsNew as WhatsNewManifest;

export const CURRENT_ANNOUNCEMENT_ID = DEFAULT_MANIFEST.id;

function renderFallbackVisual(
  visual: WhatsNewVisual | null,
  t: (key: string) => string,
): ReactNode {
  if (visual === "preflight") {
    return (
      <div className="whats-new-preview" aria-hidden="true">
        <div className="whats-new-preview-row">
          <CheckCircle2 size={15} className="whats-new-icon-ok" />
          <span className="whats-new-mono">DEMO-user.pac</span>
          <Badge variant="outline" className="ml-auto">
            {t("whatsNew.preview.ready")}
          </Badge>
        </div>
        <div className="whats-new-preview-row is-active">
          <FolderCheck size={15} className="whats-new-icon-primary" />
          <span className="whats-new-mono">target_files.zip</span>
          <Badge variant="secondary" className="ml-auto">
            {t("whatsNew.preview.parsed")}
          </Badge>
        </div>
        <div className="whats-new-preview-row">
          <CheckCircle2 size={15} className="whats-new-icon-ok" />
          <span className="whats-new-mono">symbols.zip</span>
          <Badge variant="outline" className="ml-auto">
            {t("whatsNew.preview.ready")}
          </Badge>
        </div>
      </div>
    );
  }
  if (visual === "mada") {
    return (
      <div className="whats-new-preview" aria-hidden="true">
        <div className="whats-new-chip-grid">
          <span className="whats-new-state-chip">
            {t("selftest.madaScope.unknown")}
          </span>
          <span className="whats-new-state-chip is-selected">
            {t("selftest.madaScope.applicable")}
          </span>
          <span className="whats-new-state-chip">
            {t("selftest.madaScope.notApplicable")}
          </span>
        </div>
        <div className="whats-new-preview-row">
          <ShieldCheck size={15} className="whats-new-icon-primary" />
          <span className="whats-new-mono">hw:model|device</span>
          <Badge variant="outline" className="ml-auto">
            {t("whatsNew.preview.synced")}
          </Badge>
        </div>
      </div>
    );
  }
  if (visual === "safety") {
    return (
      <div className="whats-new-preview" aria-hidden="true">
        <div className="whats-new-tile-grid">
          <div className="whats-new-tile">
            <Cpu size={16} className="whats-new-icon-primary" />
            <span>{t("whatsNew.preview.baseline")}</span>
          </div>
          <div className="whats-new-tile">
            <Lock size={16} className="whats-new-icon-ok" />
            <span>{t("whatsNew.preview.dlp")}</span>
          </div>
          <div className="whats-new-tile">
            <Archive size={16} className="whats-new-icon-primary" />
            <span>{t("whatsNew.preview.backup")}</span>
          </div>
        </div>
      </div>
    );
  }
  return null;
}

function scrollOffsetForSlide(track: HTMLElement, index: number): number {
  const slide = track.children.item(index) as HTMLElement | null;
  if (!slide) return 0;
  return slide.offsetLeft - track.offsetLeft;
}

function nearestSlideIndex(track: HTMLElement): number {
  const count = track.children.length;
  if (count <= 1) return 0;
  const current = track.scrollLeft;
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i += 1) {
    const distance = Math.abs(scrollOffsetForSlide(track, i) - current);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function WhatsNewDialog({
  open,
  onOpenChange,
  version,
  manifest = DEFAULT_MANIFEST,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  version?: string;
  manifest?: WhatsNewManifest;
}) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language === "zh-CN";
  const slides = manifest.slides;
  const trackRef = useRef<HTMLDivElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const rafRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const pendingTargetRef = useRef<number | null>(null);
  const requestedFromLeftRef = useRef<number | null>(null);
  const settledIndexRef = useRef(0);
  const activeIndexRef = useRef(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [statusText, setStatusText] = useState("");
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const total = slides.length;

  const slideTitle = useCallback(
    (slide: WhatsNewSlide) => (isZh ? slide.titleZh : slide.title),
    [isZh],
  );

  const setActive = useCallback((nextIndex: number) => {
    if (activeIndexRef.current === nextIndex) return;
    activeIndexRef.current = nextIndex;
    setActiveIndex(nextIndex);
  }, []);

  const redirectDisabledFocus = useCallback(
    (settled: number) => {
      const active = document.activeElement;
      if (settled === 0 && active === prevRef.current) {
        nextRef.current?.focus();
      } else if (settled === total - 1 && active === nextRef.current) {
        prevRef.current?.focus();
      }
    },
    [total],
  );

  const scrollToSlide = useCallback(
    (index: number) => {
      if (total === 0) return;
      const clamped = Math.max(0, Math.min(total - 1, index));
      const track = trackRef.current;
      if (!track) return;
      const targetLeft = scrollOffsetForSlide(track, clamped);
      pendingTargetRef.current = clamped;
      requestedFromLeftRef.current =
        Math.abs(targetLeft - track.scrollLeft) > 1 ? track.scrollLeft : null;
      setActive(clamped);

      const reduceMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reduceMotion ? "auto" : "smooth";

      if (typeof track.scrollTo === "function") {
        track.scrollTo({ left: targetLeft, behavior });
      } else {
        track.scrollLeft = targetLeft;
      }

      if (
        Math.abs(targetLeft - track.scrollLeft) <= 1 ||
        typeof track.scrollTo !== "function"
      ) {
        const previous = settledIndexRef.current;
        pendingTargetRef.current = null;
        requestedFromLeftRef.current = null;
        settledIndexRef.current = clamped;
        redirectDisabledFocus(clamped);
        if (previous !== clamped) {
          setStatusText(
            t("whatsNew.slideAnnouncement", {
              current: clamped + 1,
              total,
              title: slideTitle(slides[clamped]),
            }),
          );
        }
      }
    },
    [redirectDisabledFocus, setActive, slideTitle, slides, t, total],
  );

  useEffect(() => {
    if (!open) return;
    pendingTargetRef.current = null;
    requestedFromLeftRef.current = null;
    settledIndexRef.current = 0;
    activeIndexRef.current = 0;
    setActiveIndex(0);
    setStatusText("");
    setFailedImages({});
    const frame = window.requestAnimationFrame(() => {
      const track = trackRef.current;
      if (track) track.scrollLeft = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, manifest.id]);

  useEffect(() => {
    if (!open || total === 0) return;
    const track = trackRef.current;
    if (!track) return;

    const handleSettled = () => {
      const requestedFrom = requestedFromLeftRef.current;
      if (
        requestedFrom !== null &&
        Math.abs(track.scrollLeft - requestedFrom) <= 1
      ) {
        return;
      }
      const nextSettled = nearestSlideIndex(track);
      const pending = pendingTargetRef.current;
      if (pending !== null && nextSettled !== pending) return;
      pendingTargetRef.current = null;
      requestedFromLeftRef.current = null;
      setActive(nextSettled);
      redirectDisabledFocus(nextSettled);
      if (settledIndexRef.current !== nextSettled) {
        settledIndexRef.current = nextSettled;
        setStatusText(
          t("whatsNew.slideAnnouncement", {
            current: nextSettled + 1,
            total,
            title: slideTitle(slides[nextSettled]),
          }),
        );
      }
    };

    const supportsScrollEnd = "onscrollend" in window;
    const onScroll = () => {
      if (pendingTargetRef.current === null && rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          setActive(nearestSlideIndex(track));
        });
      }
      if (!supportsScrollEnd) {
        if (settleTimerRef.current !== null) {
          window.clearTimeout(settleTimerRef.current);
        }
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          handleSettled();
        }, 120);
      }
    };

    track.addEventListener("scroll", onScroll, { passive: true });
    if (supportsScrollEnd) {
      track.addEventListener("scrollend", handleSettled);
    }
    return () => {
      track.removeEventListener("scroll", onScroll);
      if (supportsScrollEnd) {
        track.removeEventListener("scrollend", handleSettled);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    };
  }, [open, redirectDisabledFocus, setActive, slideTitle, slides, t, total]);

  if (total === 0) return null;

  const handleStep = (delta: -1 | 1) => {
    const base = pendingTargetRef.current ?? activeIndexRef.current;
    scrollToSlide(base + delta);
  };

  const isFirst = activeIndex === 0;
  const isLast = activeIndex === total - 1;
  const displayVersion = version?.trim() || manifest.version;
  const dialogTitle =
    (isZh ? manifest.titleZh : manifest.title) || t("whatsNew.title");
  const dialogSubtitle =
    (isZh ? manifest.subtitleZh : manifest.subtitle) || t("whatsNew.subtitle");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" className="whats-new-dialog">
        <DialogHeader className="whats-new-header">
          <div className="whats-new-heading-row">
            <span className="whats-new-mark" aria-hidden="true">
              <Sparkles size={16} />
            </span>
            <DialogTitle>{dialogTitle}</DialogTitle>
            <Badge variant="secondary" className="whats-new-version-pill">
              {displayVersion}
            </Badge>
          </div>
          <DialogDescription>{dialogSubtitle}</DialogDescription>
        </DialogHeader>

        <section
          className="whats-new-carousel"
          aria-roledescription="carousel"
          aria-label={t("whatsNew.carouselLabel")}
        >
          {total > 1 ? (
            <div className="whats-new-controls">
              <Button
                ref={prevRef}
                type="button"
                variant="outline"
                size="icon-sm"
                className="whats-new-nav-btn"
                aria-label={t("whatsNew.prev")}
                disabled={isFirst}
                onClick={() => handleStep(-1)}
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <Button
                ref={nextRef}
                type="button"
                variant="outline"
                size="icon-sm"
                className="whats-new-nav-btn"
                aria-label={t("whatsNew.nextSlide")}
                disabled={isLast}
                onClick={() => handleStep(1)}
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>
          ) : null}

          <div
            ref={trackRef}
            className="whats-new-track"
            tabIndex={0}
            role="group"
            aria-label={t("whatsNew.slidesLabel")}
          >
            {slides.map((slide, index) => {
              const title = slideTitle(slide);
              const badge = isZh ? slide.badgeZh : slide.badge;
              const description = isZh
                ? slide.descriptionZh
                : slide.description;
              const points = isZh ? slide.pointsZh : slide.points;
              const showImage = Boolean(slide.image && !failedImages[slide.id]);
              const alt = (isZh ? slide.altZh : slide.alt) || title;
              const media = showImage ? (
                <div className="whats-new-media-frame">
                  <img
                    className="whats-new-media"
                    src={slide.image ?? undefined}
                    alt={alt}
                    loading="lazy"
                    decoding="async"
                    onError={() =>
                      setFailedImages((prev) => ({ ...prev, [slide.id]: true }))
                    }
                  />
                </div>
              ) : (
                renderFallbackVisual(slide.visual, t)
              );

              return (
                <div
                  key={slide.id}
                  role="group"
                  aria-roledescription="slide"
                  aria-label={t("whatsNew.slidePosition", {
                    current: index + 1,
                    total,
                  })}
                  className="whats-new-slide"
                >
                  <div className="whats-new-slide-card">
                    {media}
                    <div className="whats-new-slide-copy">
                      {badge ? (
                        <Badge variant="outline" className="w-fit">
                          {badge}
                        </Badge>
                      ) : null}
                      <h3>{title}</h3>
                      <p>{description}</p>
                      {points.length > 0 ? (
                        <ul>
                          {points.map((point) => (
                            <li key={point}>{point}</li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <p className="visually-hidden" role="status" aria-live="polite">
            {statusText}
          </p>

          {total > 1 ? (
            <nav
              className="whats-new-markers"
              aria-label={t("whatsNew.chooseSlide")}
            >
              {slides.map((slide, index) => {
                const current = activeIndex === index;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    className="whats-new-marker"
                    aria-current={current ? "true" : undefined}
                    aria-label={t("whatsNew.goToSlide", {
                      current: index + 1,
                      total,
                      title: slideTitle(slide),
                    })}
                    onClick={() => scrollToSlide(index)}
                  >
                    <span className="whats-new-marker-dot" aria-hidden="true" />
                  </button>
                );
              })}
            </nav>
          ) : null}
        </section>

        <DialogFooter className="whats-new-footer">
          <span className="whats-new-counter" aria-hidden="true">
            {activeIndex + 1} / {total}
          </span>
          <div className="whats-new-footer-actions">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t("whatsNew.skip")}
            </Button>
            {isLast ? (
              <Button type="button" onClick={() => onOpenChange(false)}>
                {t("whatsNew.done")}
              </Button>
            ) : (
              <Button type="button" onClick={() => handleStep(1)}>
                {t("whatsNew.next")}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
