/** F116: prepareOutgoingMediaFromReplyPayload must carry the agent's real file path as sourcePath. */
import { describe, expect, it } from "vitest";
import type { ReplyPayload } from "../auto-reply/reply-payload.js";
import { prepareOutgoingMediaFromReplyPayload } from "./managed-image-attachments.prepare.js";

function payload(p: Partial<ReplyPayload>): ReplyPayload {
  return p as ReplyPayload;
}

describe("prepareOutgoingMediaFromReplyPayload sourcePath (F116)", () => {
  it("carries the agent's filePath even when the url is a media:// reference", () => {
    const items = prepareOutgoingMediaFromReplyPayload(
      payload({
        mediaUrls: ["media://outgoing/originals/abc.jpg"],
        attachments: [
          {
            url: "media://outgoing/originals/abc.jpg",
            filePath: "/home/user/Documents/report.jpg",
            name: "report.jpg",
            mimeType: "image/jpeg",
          },
        ],
      }),
    );
    expect(items).toHaveLength(1);
    expect(items[0]?.sourcePath).toBe("/home/user/Documents/report.jpg");
    expect(items[0]?.url).toBe("media://outgoing/originals/abc.jpg");
  });

  it("prefers path over filePath when both are present (attachment matched by its path reference)", () => {
    const items = prepareOutgoingMediaFromReplyPayload(
      payload({
        mediaUrls: ["/home/user/pics/diagram.png"],
        attachments: [
          { path: "/home/user/pics/diagram.png", filePath: "/other/diagram.png" },
        ],
      }),
    );
    expect(items[0]?.sourcePath).toBe("/home/user/pics/diagram.png");
  });

  it("omits sourcePath for url-only attachments and for media:// / http paths", () => {
    const urlOnly = prepareOutgoingMediaFromReplyPayload(
      payload({
        mediaUrls: ["media://outgoing/originals/e.jpg"],
        attachments: [{ url: "media://outgoing/originals/e.jpg", name: "e.jpg" }],
      }),
    );
    expect(urlOnly[0]?.sourcePath).toBeUndefined();

    const mediaRefPath = prepareOutgoingMediaFromReplyPayload(
      payload({
        mediaUrls: ["media://inbound/f.jpg"],
        attachments: [{ url: "media://inbound/f.jpg", path: "media://inbound/f.jpg" }],
      }),
    );
    expect(mediaRefPath[0]?.sourcePath).toBeUndefined();

    const httpPath = prepareOutgoingMediaFromReplyPayload(
      payload({
        mediaUrls: ["https://example.com/g.jpg"],
        attachments: [{ url: "https://example.com/g.jpg", path: "https://example.com/g.jpg" }],
      }),
    );
    expect(httpPath[0]?.sourcePath).toBeUndefined();
  });
});
