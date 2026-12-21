import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Docs follow the same rule as the locale files: a colon, comma or period
// instead of an em or en dash. CHANGELOG.md is generated and left alone.
const markdownIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? markdownIn(`${dir}/${e.name}`)
      : e.name.endsWith(".md")
        ? [`${dir}/${e.name}`]
        : [],
  );
const files = ["README.md", "CONTRIBUTING.md", ...markdownIn("docs")];

describe("docs", () => {
  it.each(files)("%s uses no em or en dash", (file) => {
    expect(readFileSync(file, "utf8")).not.toMatch(/[—–]/);
  });
});
