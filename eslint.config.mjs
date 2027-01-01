import next from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

export default [
  { ignores: ["backend/", ".next/", "node_modules/", "test-results/", "playwright-report/", "next-env.d.ts"] },
  ...next,
  ...typescript,
  { files: ["*.config.*"], rules: { "import/no-anonymous-default-export": "off" } },
  {
    files: ["app/**", "components/**", "lib/**"],
    rules: {
      // Text from covers, books and genres is never shown as HTML or written to the console.
      "react/no-danger": "error",
      "no-console": "error",
    },
  },
  { files: ["e2e/**"], rules: { "@typescript-eslint/no-explicit-any": "off", "react-hooks/rules-of-hooks": "off" } },
];
