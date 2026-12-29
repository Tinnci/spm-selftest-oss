import { noInvalidApplyPlugin } from "stylelint-plugin-tailwindcss";

export default {
  plugins: [noInvalidApplyPlugin],
  rules: {
    "block-no-empty": true,
    "declaration-block-no-duplicate-properties": [
      true,
      { ignore: ["consecutive-duplicates-with-different-values"] },
    ],
    "no-empty-source": true,
    "at-rule-no-unknown": [
      true,
      {
        ignoreAtRules: [
          "theme",
          "source",
          "utility",
          "variant",
          "custom-variant",
          "apply",
          "reference",
          "config",
          "plugin",
          "tailwind",
        ],
      },
    ],
    "function-no-unknown": [
      true,
      {
        ignoreFunctions: ["theme", "--value", "--spacing", "--alpha"],
      },
    ],
    "tailwindcss/no-invalid-apply": true,
  },
  overrides: [
    {
      files: ["src/styles/base.css"],
      rules: {
        "tailwindcss/no-invalid-apply": null,
      },
    },
  ],
};
