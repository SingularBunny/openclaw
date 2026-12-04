import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ManagedImageRecord } from "./managed-image-record-store.types.js";
import { resolveManagedOutgoingRevealFolder } from "./managed-outgoing-reveal-fork.js";

// Fork (F111): the "open file location" of an agent-sent file should open the folder where the
// agent saved it, not the Gateway's outgoing media store. The store is only a fallback.
function record(sourcePath?: string): ManagedImageRecord {
  return {
    attachmentId: "a",
    sessionKey: "s",
    messageId: null,
    createdAt: "2026-12-04T00:00:00.000Z",
    alt: "doc",
    original: {
      mediaRoot: "/state/media",
      mediaId: "id.pdf",
      mediaSubdir: "outgoing/originals",
      contentType: "application/pdf",
      width: null,
      height: null,
      sizeBytes: null,
      filename: "doc.pdf",
      ...(sourcePath ? { sourcePath } : {}),
    },
  };
}

const storePath = "/state/media/outgoing/originals/id.pdf";

describe("managed outgoing reveal folder", () => {
  it("opens the agent's source folder when the source file still exists", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "zm-reveal-src-"));
    const source = path.join(dir, "doc.pdf");
    await writeFile(source, "x");
    expect(await resolveManagedOutgoingRevealFolder(record(source), storePath)).toBe(dir);
  });

  it("falls back to the store folder when the record has no source path", async () => {
    expect(await resolveManagedOutgoingRevealFolder(record(), storePath)).toBe(
      path.dirname(storePath),
    );
  });

  it("falls back to the store folder when the agent's source file is gone", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "zm-reveal-gone-"));
    const missing = path.join(dir, "deleted.pdf");
    expect(await resolveManagedOutgoingRevealFolder(record(missing), storePath)).toBe(
      path.dirname(storePath),
    );
  });
});
