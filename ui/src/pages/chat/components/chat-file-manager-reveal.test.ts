import { describe, expect, it, vi } from "vitest";
import type { ChatPageHost } from "../chat-state-host.ts";
import { fileManagerRevealer, fileManagerRevealTarget } from "./chat-file-manager-reveal.ts";
import type { SidebarContent } from "./chat-sidebar-content-types.ts";

const ROOTS = ["/home/u/project", "/home/u/run-cwd"];
const SESSION_KEY = "agent:main:main";

describe("fileManagerRevealTarget", () => {
  it("keeps a relative path in the workspace", () => {
    expect(fileManagerRevealTarget(ROOTS, "docs/a.md")).toEqual({ root: null, path: "docs/a.md" });
  });

  it("maps an absolute path inside the workspace to a relative one", () => {
    expect(fileManagerRevealTarget(ROOTS, "/home/u/project/docs/a.md")).toEqual({
      root: null,
      path: "docs/a.md",
    });
  });

  it("reveals a file of another browse root from that root (F96)", () => {
    expect(fileManagerRevealTarget(ROOTS, "/home/u/run-cwd/notes/a.md")).toEqual({
      root: "/home/u/run-cwd",
      path: "notes/a.md",
    });
  });

  it("prefers the absolute path: a root-relative path of a browse root is not a workspace path", () => {
    expect(fileManagerRevealTarget(ROOTS, "notes/a.md", "/home/u/run-cwd/notes/a.md")).toEqual({
      root: "/home/u/run-cwd",
      path: "notes/a.md",
    });
  });

  it("offers nothing outside the session's folders and waits for unknown folders", () => {
    expect(fileManagerRevealTarget(ROOTS, "/tmp/a.md")).toBeNull();
    expect(fileManagerRevealTarget(null, "/home/u/project/a.md")).toBe("unknown");
    expect(fileManagerRevealTarget(null, "docs/a.md")).toEqual({ root: null, path: "docs/a.md" });
  });
});

function createHost(options: { roots?: string[] | null; scopes?: string[] } = {}) {
  const request = vi.fn(async (_method: string, _params: unknown) => ({ ok: true }));
  const listFiles = vi.fn(async () => ({ root: ROOTS[0], roots: ROOTS }));
  const workspace = {
    sessionKey: SESSION_KEY,
    agentId: "main",
    connectionEpoch: 1,
    roots: options.roots === undefined ? ROOTS : options.roots,
  };
  const host = {
    client: { request },
    connected: true,
    connectionEpoch: 1,
    sessionKey: SESSION_KEY,
    hello: {
      features: { methods: ["sessions.files.reveal"] },
      auth: { role: "operator", scopes: options.scopes ?? ["operator.admin"] },
    },
    sessions: { listFiles },
    sessionWorkspaceState: workspace,
    chatError: null as string | null,
    lastError: null as string | null,
  };
  return { host: host as unknown as ChatPageHost & typeof host, request, listFiles };
}

function fileContent(path: string, absolutePath?: string): SidebarContent {
  return { kind: "file", path, absolutePath, name: "a.md", content: "" } as SidebarContent;
}

async function flush() {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe("fileManagerRevealer", () => {
  it("reveals a browse root file with its root and root-relative path (F96)", async () => {
    const { host, request } = createHost();
    const reveal = fileManagerRevealer(
      host,
      fileContent("/home/u/run-cwd/notes/a.md", "/home/u/run-cwd/notes/a.md"),
    );
    expect(reveal).toBeTypeOf("function");
    reveal?.("/home/u/run-cwd/notes/a.md");
    await flush();
    expect(request).toHaveBeenCalledWith("sessions.files.reveal", {
      key: SESSION_KEY,
      agentId: "main",
      path: "notes/a.md",
      root: "/home/u/run-cwd",
    });
  });

  it("reveals a workspace file without a root", async () => {
    const { host, request } = createHost();
    fileManagerRevealer(host, fileContent("docs/a.md", "/home/u/project/docs/a.md"))?.("docs/a.md");
    await flush();
    expect(request).toHaveBeenCalledWith("sessions.files.reveal", {
      key: SESSION_KEY,
      agentId: "main",
      path: "docs/a.md",
    });
  });

  it("offers the card of a file it cannot preview (Markdown content with a file)", async () => {
    const { host, request } = createHost();
    const content = {
      kind: "markdown",
      content: "",
      fileDownload: { path: "/home/u/run-cwd/b.bin", name: "b.bin", download: async () => null },
      file: { path: "/home/u/run-cwd/b.bin", absolutePath: "/home/u/run-cwd/b.bin" },
    } as unknown as SidebarContent;
    fileManagerRevealer(host, content)?.("/home/u/run-cwd/b.bin");
    await flush();
    expect(request).toHaveBeenCalledWith(
      "sessions.files.reveal",
      expect.objectContaining({ root: "/home/u/run-cwd", path: "b.bin" }),
    );
  });

  it("lists the session's folders first when they are not known yet", async () => {
    const { host, request, listFiles } = createHost({ roots: null });
    const reveal = fileManagerRevealer(host, fileContent("/home/u/run-cwd/a.md"));
    expect(reveal).toBeTypeOf("function");
    reveal?.("/home/u/run-cwd/a.md");
    await flush();
    expect(listFiles).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      "sessions.files.reveal",
      expect.objectContaining({ root: "/home/u/run-cwd", path: "a.md" }),
    );
  });

  it("offers nothing outside the session's folders, to a non-admin, or for plain Markdown", () => {
    expect(fileManagerRevealer(createHost().host, fileContent("/tmp/a.md"))).toBeNull();
    expect(
      fileManagerRevealer(createHost({ scopes: ["operator.read"] }).host, fileContent("a.md")),
    ).toBeNull();
    expect(
      fileManagerRevealer(createHost().host, {
        kind: "markdown",
        content: "# x",
      } as SidebarContent),
    ).toBeNull();
  });
});
