import { useCallback, useEffect, useState, type ReactNode } from "react";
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
import { useCarouselNavigation } from "@/hooks/useCarouselNavigation";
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

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isWhatsNewVisual(value: unknown): value is WhatsNewVisual | null {
  return (
    value === null ||
    value === "preflight" ||
    value === "mada" ||
    value === "safety"
  );
}

function isWhatsNewSlide(value: unknown): value is WhatsNewSlide {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    isNullableString(candidate.badge) &&
    isNullableString(candidate.badgeZh) &&
    typeof candidate.title === "string" &&
    typeof candidate.titleZh === "string" &&
    typeof candidate.description === "string" &&
    typeof candidate.descriptionZh === "string" &&
    isNullableString(candidate.image) &&
    isNullableString(candidate.alt) &&
    isNullableString(candidate.altZh) &&
    isWhatsNewVisual(candidate.visual) &&
    isStringArray(candidate.points) &&
    isStringArray(candidate.pointsZh)
  );
}

export function isWhatsNewManifest(value: unknown): value is WhatsNewManifest {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.version === "string" &&
    isNullableString(candidate.publishedAt) &&
    typeof candidate.title === "string" &&
    typeof candidate.titleZh === "string" &&
    typeof candidate.subtitle === "string" &&
    typeof candidate.subtitleZh === "string" &&
    Array.isArray(candidate.slides) &&
    candidate.slides.every(isWhatsNewSlide)
  );
}

const EMPTY_MANIFEST: WhatsNewManifest = {
  id: "",
  version: "",
  publishedAt: null,
  title: "",
  titleZh: "",
  subtitle: "",
  subtitleZh: "",
  slides: [],
};

const DEFAULT_MANIFEST: WhatsNewManifest = isWhatsNewManifest(bundledWhatsNew)
  ? bundledWhatsNew
  : EMPTY_MANIFEST;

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
          <Badge variant="outline">{t("selftest.madaScope.unknown")}</Badge>
          <Badge variant="secondary">
            {t("selftest.madaScope.applicable")}
          </Badge>
          <Badge variant="outline">
            {t("selftest.madaScope.notApplicable")}
          </Badge>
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
  const total = slides.length;
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const slideTitle = useCallback(
    (slide: WhatsNewSlide) => (isZh ? slide.titleZh : slide.title),
    [isZh],
  );

  const getAnnouncement = useCallback(
    (index: number) => {
      const slide = slides[index];
      if (!slide) return "";
      return t("whatsNew.slideAnnouncement", {
        current: index + 1,
        total,
        title: slideTitle(slide),
      });
    },
    [slideTitle, slides, t, total],
  );

  const {
    trackRef,
    prevRef,
    nextRef,
    activeIndex,
    statusText,
    isFirst,
    isLast,
    scrollToSlide,
    handleStep,
  } = useCarouselNavigation({
    open,
    resetKey: manifest.id,
    total,
    getAnnouncement,
  });

  useEffect(() => {
    if (!open) return;
    setFailedImages({});
  }, [open, manifest.id]);

  if (total === 0) return null;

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
              const imageUrl = slide.image;
              const showImage = Boolean(imageUrl && !failedImages[imageUrl]);
              const alt = (isZh ? slide.altZh : slide.alt) || title;
              const media =
                showImage && imageUrl ? (
                  <div className="whats-new-media-frame">
                    <img
                      className="whats-new-media"
                      src={imageUrl}
                      alt={alt}
                      loading="lazy"
                      decoding="async"
                      onError={() =>
                        setFailedImages((prev) => ({
                          ...prev,
                          [imageUrl]: true,
                        }))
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
                  <Button
                    key={slide.id}
                    type="button"
                    variant="plain"
                    size="plain"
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
                  </Button>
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
