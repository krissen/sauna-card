import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

/** The package example after a heading: the yaml block that names its file. */
function yamlBlockAfter(md: string, heading: string): string {
  const start = md.indexOf(heading);
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  const match = /```yaml\n(# packages\/[\s\S]*?)```/.exec(md.slice(start));
  if (!match) throw new Error(`no yaml block after ${heading}`);
  return match[1];
}

describe("docs examples", () => {
  it("keeps docs/examples/sauna_costs.yaml identical to the guide's package", () => {
    // The downloadable file and the code block in docs/sauna-costs.md are two
    // copies of the same example: drift between them would break the promise
    // that the guide's YAML is what a reader can download and test.
    const md = read("../docs/sauna-costs.md");
    const file = read("../docs/examples/sauna_costs.yaml");
    expect(yamlBlockAfter(md, "## 6.").trimEnd()).toBe(file.trimEnd());
  });

  it("keeps docs/examples/sauna_counters.yaml identical to the guide's set", () => {
    // The downloadable file and the code block in docs/own-counters.md are two
    // copies of the same example: drift between them would break the promise
    // that the guide's YAML is what a reader can download and test.
    const md = read("../docs/own-counters.md");
    const file = read("../docs/examples/sauna_counters.yaml");
    expect(yamlBlockAfter(md, "## 6.").trimEnd()).toBe(file.trimEnd());
  });
});
