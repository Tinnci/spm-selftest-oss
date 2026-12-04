import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const externalPackages = [
  "react",
  "react-dom",
  "react/jsx-runtime",
  "i18next",
  "react-i18next",
  "@base-ui/react",
  "lucide-react",
  "@tauri-apps/api",
  "@tauri-apps/plugin-clipboard-manager",
  "@tauri-apps/plugin-opener",
];

function isExternal(id: string): boolean {
  return externalPackages.some((pkg) => id === pkg || id.startsWith(`${pkg}/`));
}

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../../src", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    lib: {
      entry: {
        index: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
        api: fileURLToPath(new URL("./src/api.ts", import.meta.url)),
        locales: fileURLToPath(new URL("./src/locales.ts", import.meta.url)),
      },
      formats: ["es"],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rolldownOptions: {
      external: isExternal,
      onwarn(warning, defaultHandler) {
        if (
          warning.code === "MODULE_LEVEL_DIRECTIVE" &&
          warning.message.includes("use client")
        ) {
          return;
        }
        defaultHandler(warning);
      },
    },
  },
});
