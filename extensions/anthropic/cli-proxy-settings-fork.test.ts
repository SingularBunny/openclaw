import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { prepareClaudeCliModelProxy } from "./cli-proxy-settings-fork.js";

const URL_WITH_PASSWORD = "http://user:s3cret@10.0.0.5:8080";

describe("prepareClaudeCliModelProxy", () => {
  it("changes nothing without a model proxy rule", () => {
    const env = { HTTPS_PROXY: URL_WITH_PASSWORD };
    expect(prepareClaudeCliModelProxy(["--print"], env)).toMatchObject({ args: ["--print"], env });
  });

  it("puts the proxy into one private settings file that keeps other settings", () => {
    const prepared = prepareClaudeCliModelProxy(
      ["--print", "--settings", '{"disableAllHooks":true,"env":{"A":"1"}}', "--verbose"],
      { HTTPS_PROXY: URL_WITH_PASSWORD, OPENCLAW_CLI_MODEL_PROXY: "1" },
    );
    const file = prepared.args.at(-1)!;
    expect(prepared.args).toEqual(["--print", "--verbose", "--settings", file]);
    expect(prepared.args.join(" ")).not.toContain("s3cret");
    expect(prepared.env).toEqual({ HTTPS_PROXY: URL_WITH_PASSWORD });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      disableAllHooks: true,
      env: { A: "1", HTTPS_PROXY: URL_WITH_PASSWORD, NO_PROXY: "" },
    });
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
    prepared.dispose();
    expect(existsSync(path.dirname(file))).toBe(false);
  });

  it("hides a user setting for a direct model", () => {
    const prepared = prepareClaudeCliModelProxy([], { OPENCLAW_CLI_MODEL_PROXY: "1" });
    const settings = JSON.parse(readFileSync(prepared.args[1]!, "utf8")) as {
      env: Record<string, string>;
    };
    prepared.dispose();
    expect(settings.env.HTTPS_PROXY).toBe("");
    expect(settings.env.https_proxy).toBe("");
  });
});
