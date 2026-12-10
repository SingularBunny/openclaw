import { describe, expect, it } from "vitest";
import {
  buildChatUploadMaxMbPatch,
  CHAT_UPLOAD_MAX_MB_ENV,
  readChatUploadMaxMb,
} from "./chat-upload-limit-settings.ts";

describe("chat upload size limit patch (F113)", () => {
  it("sets the limit in whole MB as a string env var", () => {
    expect(buildChatUploadMaxMbPatch(200)).toEqual({
      env: { vars: { [CHAT_UPLOAD_MAX_MB_ENV]: "200" } },
    });
  });

  it("clears the limit (null, so only free disk space bounds an upload) for 0, negatives and null", () => {
    for (const mb of [0, -5, null]) {
      expect(buildChatUploadMaxMbPatch(mb)).toEqual({
        env: { vars: { [CHAT_UPLOAD_MAX_MB_ENV]: null } },
      });
    }
  });

  it("floors a fractional MB to a whole number", () => {
    expect(buildChatUploadMaxMbPatch(12.9)).toEqual({
      env: { vars: { [CHAT_UPLOAD_MAX_MB_ENV]: "12" } },
    });
  });

  it("reads the current limit from a string env value", () => {
    expect(readChatUploadMaxMb("200")).toBe(200);
    expect(readChatUploadMaxMb(" 50 ")).toBe(50);
  });

  it("reads no limit (null) for unset, empty, zero or a redacted/non-string value", () => {
    for (const raw of [undefined, null, "", "0", "-5", "abc", 42]) {
      expect(readChatUploadMaxMb(raw)).toBeNull();
    }
  });
});
