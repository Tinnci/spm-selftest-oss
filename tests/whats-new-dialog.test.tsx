import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App";
import {
  CURRENT_ANNOUNCEMENT_ID,
  WhatsNewDialog,
  isWhatsNewManifest,
} from "../src/components/whats-new-dialog";
import { setLanguage } from "../src/i18n";
import { readPreferences } from "../src/preferences";

vi.mock("../src/api/transport", () => ({
  desktop: () => false,
  call: vi.fn(),
  formatErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
  formatErrorWithStack: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
  truncateLogText: (text: string) => text,
  desktopOnly: () => {
    throw new Error("desktop only");
  },
}));

vi.mock("../src/api/shell", () => ({
  SOURCE_REPOSITORY: "https://github.com/Tinnci/spm-selftest-oss",
  openRepository: vi.fn(() => Promise.resolve()),
  appVersion: () => Promise.resolve("0.1.69"),
  revealPath: vi.fn(),
  copyText: vi.fn(),
  appendAppLog: vi.fn(() => Promise.resolve()),
  markSmokeReady: vi.fn(() => Promise.resolve()),
  exportDiagnosticBundle: vi.fn(() => Promise.resolve(null)),
  getCrashMarker: vi.fn(() => Promise.resolve(null)),
  dismissCrashMarker: vi.fn(() => Promise.resolve()),
  runShellAction: vi.fn(
    (_scope: string, action: () => Promise<unknown>) => void action(),
  ),
}));

vi.mock("../src/api/self_test", () => ({
  selfTestEnv: () =>
    Promise.resolve({
      adb_found: false,
      adb_path: "",
      adb_version: "",
      devices: [],
      error: null,
    }),
  selfTestList: () => Promise.resolve([]),
  selfTestGet: vi.fn(),
  selfTestRun: vi.fn(),
  selfTestUpdateMeta: vi.fn(),
  selfTestDelete: vi.fn(),
  selfTestDiff: vi.fn(),
  selfTestExportFile: vi.fn(),
  selfTestStorage: () => Promise.resolve("/tmp/self-tests"),
  selfTestRename: vi.fn(),
  CURRENT_CHECK_RULES_VERSION: 2,
  selfTestRecheck: vi.fn(),
  selfTestPreviewRecheck: vi.fn(),
  selfTestPreviewRecheckOutdated: vi.fn(),
  selfTestRecheckOutdated: vi.fn(),
  selfTestAdbRestart: vi.fn(),
  selfTestWaitDevice: vi.fn(),
}));

afterEach(cleanup);

beforeEach(async () => {
  window.localStorage.removeItem("spm.selftest.preferences.v1");
  await setLanguage("en");
});

describe("WhatsNewDialog", () => {
  it("renders accessible carousel semantics, navigates slides, announces changes, and redirects disabled focus", async () => {
    const onOpenChange = vi.fn();
    render(
      <WhatsNewDialog open onOpenChange={onOpenChange} version="v0.1.69" />,
    );
    const user = userEvent.setup();

    const carousel = await screen.findByRole("region", {
      name: "Feature highlights",
    });
    expect(carousel.getAttribute("aria-roledescription")).toBe("carousel");

    const slides = within(carousel).getAllByRole("group");
    const slideItems = slides.filter(
      (el) => el.getAttribute("aria-roledescription") === "slide",
    );
    expect(slideItems).toHaveLength(3);
    expect(slideItems[0].getAttribute("aria-label")).toBe("1 of 3");
    expect(slideItems[2].getAttribute("aria-label")).toBe("3 of 3");

    const status = within(carousel).getByRole("status");
    expect(status.textContent).toBe("");

    const markers = within(
      within(carousel).getByRole("navigation", {
        name: "Choose a highlight slide",
      }),
    ).getAllByRole("button");
    expect(markers[0].getAttribute("aria-current")).toBe("true");

    const prevBtn = within(carousel).getByRole("button", {
      name: "Previous slide",
    }) as HTMLButtonElement;
    const nextBtn = within(carousel).getByRole("button", {
      name: "Next slide",
    }) as HTMLButtonElement;
    expect(prevBtn.disabled).toBe(true);

    await user.click(nextBtn);
    expect(markers[1].getAttribute("aria-current")).toBe("true");
    expect(status.textContent).toContain("Slide 2 of 3");
    expect(prevBtn.disabled).toBe(false);

    await user.click(nextBtn);
    expect(markers[2].getAttribute("aria-current")).toBe("true");
    expect(nextBtn.disabled).toBe(true);
    expect(document.activeElement).toBe(prevBtn);

    await user.click(markers[0]);
    expect(markers[0].getAttribute("aria-current")).toBe("true");
    expect(prevBtn.disabled).toBe(true);
    expect(status.textContent).toContain("Slide 1 of 3");

    await user.click(markers[2]);
    await user.click(screen.getByRole("button", { name: "Got it" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("skips auto-open for fresh installs, opens via header trigger, and auto-opens once for upgraded users", async () => {
    const first = render(<App />);
    const user = userEvent.setup();
    const trigger = await screen.findByRole("button", {
      name: "What's new (unread updates)",
    });
    expect(screen.queryByRole("dialog", { name: "What's new" })).toBeNull();

    await user.click(trigger);
    await screen.findByRole("dialog", { name: "What's new" });
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(readPreferences().lastSeenAnnouncement).toBe(
      CURRENT_ANNOUNCEMENT_ID,
    );
    expect(screen.getByRole("button", { name: "What's new" })).toBeTruthy();
    first.unmount();

    window.localStorage.setItem(
      "spm.selftest.preferences.v1",
      JSON.stringify({ guideDismissed: true, lastSeenAnnouncement: "" }),
    );
    const second = render(<App />);
    await screen.findByRole("dialog", { name: "What's new" });
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(readPreferences().lastSeenAnnouncement).toBe(
      CURRENT_ANNOUNCEMENT_ID,
    );
    second.unmount();

    render(<App />);
    await screen.findByRole("button", { name: "What's new" });
    expect(screen.queryByRole("dialog", { name: "What's new" })).toBeNull();
  });

  it("renders bundled slide images and falls back to the built-in preview on load error", async () => {
    render(
      <WhatsNewDialog
        open
        onOpenChange={() => {}}
        manifest={{
          id: "v0.2.0",
          version: "v0.2.0",
          publishedAt: "2026-12-20",
          title: "What's new",
          titleZh: "新功能速览",
          subtitle: "Release highlights",
          subtitleZh: "版本亮点",
          slides: [
            {
              id: "demo",
              badge: "Feature",
              badgeZh: "新功能",
              title: "Release media preview",
              titleZh: "版本媒体预览",
              description: "Loads bundled release image with offline fallback.",
              descriptionZh: "支持离线回退。",
              image: "https://example.com/demo.gif",
              alt: "Demo preview animation",
              altZh: "演示动画",
              visual: "preflight",
              points: ["Works offline when images fail."],
              pointsZh: ["图片失败时自动回退。"],
            },
          ],
        }}
      />,
    );

    const img = await screen.findByRole("img", {
      name: "Demo preview animation",
    });
    expect(img.getAttribute("src")).toBe("https://example.com/demo.gif");

    fireEvent.error(img);
    expect(
      screen.queryByRole("img", { name: "Demo preview animation" }),
    ).toBeNull();
    expect(screen.getByText("DEMO-user.pac")).toBeTruthy();
  });

  it("validates manifest shape and shares image failure state by URL", async () => {
    expect(isWhatsNewManifest(null)).toBe(false);
    expect(isWhatsNewManifest({ id: "bad", slides: "nope" })).toBe(false);
    const manifest = {
      id: "v0.3.0",
      version: "v0.3.0",
      publishedAt: null,
      title: "What's new",
      titleZh: "新功能速览",
      subtitle: "Highlights",
      subtitleZh: "亮点",
      slides: [
        {
          id: "first",
          badge: null,
          badgeZh: null,
          title: "First slide",
          titleZh: "第一页",
          description: "First",
          descriptionZh: "第一",
          image: "https://example.com/shared.gif",
          alt: "Shared first",
          altZh: "共享一",
          visual: "preflight" as const,
          points: [],
          pointsZh: [],
        },
        {
          id: "second",
          badge: null,
          badgeZh: null,
          title: "Second slide",
          titleZh: "第二页",
          description: "Second",
          descriptionZh: "第二",
          image: "https://example.com/shared.gif",
          alt: "Shared second",
          altZh: "共享二",
          visual: "safety" as const,
          points: [],
          pointsZh: [],
        },
      ],
    };
    expect(isWhatsNewManifest(manifest)).toBe(true);
    render(<WhatsNewDialog open onOpenChange={() => {}} manifest={manifest} />);
    const firstImg = await screen.findByRole("img", { name: "Shared first" });
    fireEvent.error(firstImg);
    expect(screen.queryByRole("img", { name: "Shared first" })).toBeNull();
    expect(screen.queryByRole("img", { name: "Shared second" })).toBeNull();
  });
});
