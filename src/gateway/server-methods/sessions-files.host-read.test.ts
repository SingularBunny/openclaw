import "./sessions-files.mocks.test-support.js";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../../test/helpers/temp-dir.js";
import { resolveSandboxConfigForAgent } from "../../agents/sandbox/config.js";
import { resolveSandboxRuntimeStatus } from "../../agents/sandbox/runtime-status.js";
import { resolveSandboxWorkspaceLayoutPaths } from "../../agents/sandbox/shared.js";
import {
  setRuntimeConfigSnapshot,
  clearRuntimeConfigSnapshot,
} from "../../config/runtime-snapshot.js";
import type { InternalSessionEntry } from "../../config/sessions/types.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { resolveOpenPathCommand } from "./open-path.js";
import { sessionsFilesHandlers } from "./sessions-files.js";
import {
  assistantToolCall,
  createSessionFilesHandlerInvoker,
  createSessionFilesClient,
  createSessionFileDownloadClient,
  createVisibleMessagesMock,
  expectError,
  expectOkPayload,
  hashContent,
  prepareSessionFilesTest,
  removeWorkspaceFixture,
} from "./sessions-files.test-support.js";
import type { GatewayRequestContext, GatewayRequestHandlerOptions } from "./types.js";
import * as workspaceFs from "./workspace-fs.js";

const openPath = vi.hoisted(() => ({ execOpenPath: vi.fn() }));
// mock-isolation: Fork reveal tests must not launch the host file manager.
vi.mock("./open-path.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./open-path.js")>()),
  execOpenPath: openPath.execOpenPath,
}));

const boundAcp = vi.hoisted(() => ({
  cwd: vi.fn(async (): Promise<string | undefined> => undefined),
}));
// mock-isolation: Fork (F108) tests bind the chat to an ACP session without a binding store.
vi.mock("../../infra/outbound/session-binding-service.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../infra/outbound/session-binding-service.js")>();
  return {
    ...actual,
    getSessionBindingService: () => ({
      ...actual.getSessionBindingService(),
      resolveByConversationAsync: async (ref: { channel: string; conversationId: string }) =>
        ref.channel === "webchat" && (await boundAcp.cwd())
          ? { targetSessionKey: "agent:main:acp:bound" }
          : null,
    }),
  };
});
vi.mock("../../acp/runtime/session-meta.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../acp/runtime/session-meta.js")>()),
  readAcpSessionMetaAsync: async (params: { sessionKey: string }) =>
    params.sessionKey === "agent:main:acp:bound" ? { cwd: await boundAcp.cwd() } : undefined,
}));

const { sessionFilesMocks } = await import("./sessions-files.mocks.test-support.js");
const hoisted = { ...sessionFilesMocks, execOpenPath: openPath.execOpenPath };

const sessionKey = "agent:main:main";
const invoke = createSessionFilesHandlerInvoker(sessionsFilesHandlers);
const outsideDirs = useAutoCleanupTempDirTracker(afterEach);
function outsideFile(content?: string) {
  const file = path.join(outsideDirs.make("session-files-outside-"), "outside.txt");
  if (content !== undefined) {
    fs.writeFileSync(file, content, "utf8");
  }
  return file;
}
const outsideBoundary = { type: "session_file_not_found", reason: "outside_session_boundary" };
const mockVisibleMessages = createVisibleMessagesMock(hoisted.readDelta);

let workspaceRoot: string;
beforeEach(() => {
  workspaceRoot = prepareSessionFilesTest(hoisted, mockVisibleMessages);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearRuntimeConfigSnapshot();
  removeWorkspaceFixture(workspaceRoot);
});

function prepareHostFileRead(
  overrides: Partial<InternalSessionEntry> = {},
  inputCfg: OpenClawConfig = {},
) {
  const cfg: OpenClawConfig = {
    ...inputCfg,
    agents: {
      ...inputCfg.agents,
      defaults: {
        ...inputCfg.agents?.defaults,
        sandbox: {
          ...inputCfg.agents?.defaults?.sandbox,
          workspaceRoot: outsideDirs.make("session-file-sandboxes-"),
        },
      },
    },
  };
  const entry: InternalSessionEntry = {
    sessionId: "sess-main",
    updatedAt: 1,
    sessionFile: "sess-main.jsonl",
    spawnedCwd: workspaceRoot,
    ...overrides,
  };
  const runtime = resolveSandboxRuntimeStatus({
    cfg,
    agentId: "main",
    sessionKey,
    preparedSessionEntry: entry,
  });
  const sandbox = resolveSandboxConfigForAgent(cfg, "main");
  if (runtime.sandboxed && sandbox.workspaceAccess === "none") {
    const layout = resolveSandboxWorkspaceLayoutPaths({
      cfg: runtime.sandboxRequired
        ? { ...sandbox, scope: "agent", workspaceAccess: runtime.workspaceAccess }
        : sandbox,
      agentId: "main",
      rawSessionKey: sessionKey,
      isolationSubject: runtime.isolationSubject,
      workspaceDir: workspaceRoot,
    });
    fs.mkdirSync(path.join(layout.workspaceDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(layout.workspaceDir, "src/readme.md"), "# Read me\n");
  }
  hoisted.loadSessionEntry.mockReturnValue({
    agentId: "main",
    canonicalKey: sessionKey,
    cfg,
    storePath: path.join(workspaceRoot, ".sessions.json"),
    entry,
  });
  const context = {
    getRuntimeConfig: () => cfg,
    workerSessionPlacementService: {
      getMany: () => new Map(),
      prepareRuntimeRefresh: async () => ({
        placement: undefined,
        move: undefined,
        pendingResult: undefined,
        assertCurrent: () => {},
        release: () => {},
      }),
    },
  } satisfies Pick<GatewayRequestContext, "getRuntimeConfig" | "workerSessionPlacementService">;
  const options: Pick<GatewayRequestHandlerOptions, "withSessionTurnAuthority"> = {
    withSessionTurnAuthority: async (_target, consume) => consume(entry),
  };
  setRuntimeConfigSnapshot(cfg);
  return {
    context,
    options,
    entry,
    files: createSessionFilesClient(invoke, () => ({ sessionKey, context, options })),
  };
}

it("downloads original binary bytes beyond preview limits with safe HTTP metadata and ranges", async () => {
  using connection = createSessionFileDownloadClient();
  const fixture = prepareHostFileRead({ permissionMode: "read-only" });
  const filename = "résumé original.zip";
  const bytes = Buffer.alloc(8 * 1024 * 1024 + 17, 0xff);
  bytes.write("PK\x03\x04", "binary");
  fs.writeFileSync(path.join(workspaceRoot, filename), bytes);
  const download = await fixture.files.ok("download", filename, undefined, connection);
  expect(download).toMatchObject({ filename, mimeType: "application/zip" });
  const fetched = await connection.fetch(download.url);
  expect(fetched.response.statusCode).toBe(200);
  expect(Buffer.from(fetched.body as Uint8Array).equals(bytes)).toBe(true);
  expect(fetched.response.getHeader("content-disposition")).toContain("attachment;");
  expect(fetched.response.getHeader("content-disposition")).toContain(
    "filename*=UTF-8''r%C3%A9sum%C3%A9%20original.zip",
  );
  expect(fetched.response.getHeader("content-type")).toBe(download.mimeType);
  expect(fetched.response.getHeader("cache-control")).toBe("private, no-store");
  const head = await connection.fetch(download.url, "HEAD");
  expect(head.body).toBeUndefined();
  expect(head.response.getHeader("content-length")).toBe(String(bytes.length));
  const range = await connection.fetch(download.url, "GET", {
    range: "bytes=524280-524300",
  });
  expect(range.response.statusCode).toBe(206);
  expect(Buffer.from(range.body as Uint8Array)).toEqual(bytes.subarray(524280, 524301));
  using other = createSessionFileDownloadClient();
  expect((await other.fetch(download.url)).response.statusCode).toBe(404);
  fs.writeFileSync(path.join(workspaceRoot, filename), "replacement");
  expect((await connection.fetch(download.url)).response.statusCode).toBe(404);
});

it("rejects workspace escapes and links before granting downloads", async () => {
  using connection = createSessionFileDownloadClient();
  const fixture = prepareHostFileRead({ permissionMode: "read-only" });
  const outsidePath = outsideFile("private");
  fs.symlinkSync(outsidePath, path.join(workspaceRoot, "link"));
  for (const filePath of [outsidePath, "../outside", "link"]) {
    await fixture.files.error("download", filePath, undefined, connection);
  }
});

it("downloads Full Access host bytes without assistant-media policy", async () => {
  using connection = createSessionFileDownloadClient();
  const filename = "original.zip";
  const outsidePath = path.join(outsideDirs.make("session-download-host-"), filename);
  const bytes = Buffer.alloc(600_003, 0xff);
  bytes.write("PK\x03\x04", "binary");
  fs.writeFileSync(outsidePath, bytes);
  const fixture = prepareHostFileRead({ permissionMode: "full" });
  const download = await fixture.files.ok("download", outsidePath, undefined, {
    ...fixture.options,
    ...connection,
  });
  expect(download.filename).toBe(filename);
  const result = await connection.fetch(download.url);
  expect(result.response.statusCode).toBe(200);
  expect(Buffer.from(result.body as Uint8Array).equals(bytes)).toBe(true);
  fixture.entry.permissionMode = "read-only";
  expect((await connection.fetch(download.url)).response.statusCode).toBe(404);
  await fixture.files.error("download", outsidePath, undefined, {
    ...fixture.options,
    ...connection,
  });
});

it.each<[string, Partial<InternalSessionEntry>?, OpenClawConfig?]>([
  ["read-only mode", { permissionMode: "read-only" }],
  ["global filesystem policy", undefined, { tools: { fs: { workspaceOnly: true } } }],
  ["required sandbox in full mode", { permissionMode: "full", sandbox: "required" }],
  [
    "configured sandbox in full mode",
    { permissionMode: "full" },
    { agents: { defaults: { sandbox: { mode: "all" } } } },
  ],
  ["exec-node placement", { execNode: "build-mac" }],
])(
  "contains previews under %s without disclosing outside file existence",
  async (_label, entry, cfg) => {
    const outsidePath = outsideFile("outside\n");
    const fixture = prepareHostFileRead(entry, cfg);
    mockVisibleMessages([assistantToolCall("read", { path: outsidePath })]);

    for (const requestedPath of [
      outsidePath,
      path.relative(workspaceRoot, outsidePath),
      "~/.openclaw-outside-preview.txt",
      `${outsidePath}.missing`,
    ]) {
      expect((await fixture.files.error("get", requestedPath)).details).toMatchObject({
        path: requestedPath,
        ...outsideBoundary,
      });
    }
    const inRoot = await fixture.files.ok("get", "src/readme.md");
    expect(inRoot.file.content).toBe("# Read me\n");
  },
);

it("canonicalizes host previews and lists outside touched-file metadata without edit tokens", async () => {
  const outsidePath = outsideFile("outside\n");
  const aliasPath = path.join(path.dirname(outsidePath), "alias.txt");
  fs.symlinkSync(outsidePath, aliasPath);
  const fixture = prepareHostFileRead(
    { permissionMode: "full" },
    { tools: { fs: { workspaceOnly: true } } },
  );
  mockVisibleMessages([assistantToolCall("read", { path: aliasPath })]);

  for (const requestedPath of [aliasPath, path.relative(workspaceRoot, aliasPath)]) {
    const payload = await fixture.files.ok("get", requestedPath);
    expect(payload.file).toMatchObject({
      content: "outside\n",
      contentEncoding: "utf8",
      path: fs.realpathSync(outsidePath),
      workspacePath: fs.realpathSync(outsidePath),
      missing: false,
      previewKind: "text",
    });
    expect(payload.file).not.toHaveProperty("hash");
  }
  const list = await fixture.files.ok("list");
  expect(list.files).toEqual([
    expect.objectContaining({
      path: fs.realpathSync(outsidePath),
      workspacePath: fs.realpathSync(outsidePath),
      size: 8,
      missing: false,
    }),
  ]);
  expect(list.files[0]).not.toHaveProperty("content");
  expect(list.files[0]).not.toHaveProperty("hash");
  const hidden = expectOkPayload(
    await invoke("sessions.files.list", { sessionKey }, fixture.context),
  );
  expect(hidden.files).toEqual([]);
  const hardlinkedPath = path.join(path.dirname(outsidePath), "hardlinked.txt");
  fs.linkSync(outsidePath, hardlinkedPath);
  const hardlinked = await fixture.files.ok("get", hardlinkedPath);
  expect(hardlinked.file).toMatchObject({ content: "outside\n", missing: false });
});

it.each(["missing placement", "revoked policy"])("rejects host content after %s", async (mode) => {
  const outsidePath = outsideFile("outside\n");
  const fixture = prepareHostFileRead({ permissionMode: "full" });
  if (mode === "revoked policy") {
    const readWorkspaceFile = workspaceFs.readWorkspaceFile;
    vi.spyOn(workspaceFs, "readWorkspaceFile").mockImplementation(async (...args) => {
      const result = await readWorkspaceFile(...args);
      fixture.entry.permissionMode = "workspace";
      return result;
    });
  }
  const context =
    mode === "missing placement"
      ? { getRuntimeConfig: fixture.context.getRuntimeConfig }
      : fixture.context;
  expect((await fixture.files.error("get", outsidePath, context)).details).toMatchObject(
    outsideBoundary,
  );
});

it("keeps host previews bounded and classifies image and unsupported bytes", async () => {
  const fixture = prepareHostFileRead();
  const outsidePath = outsideFile();
  const cases = [
    { bytes: Buffer.from("GIF89a", "ascii"), previewKind: "image" },
    { bytes: Buffer.from("SQLite format 3\0"), previewKind: "unsupported" },
    { bytes: Buffer.alloc(256 * 1024 + 1, "x"), previewKind: "too_large" },
  ];
  for (const { bytes, previewKind } of cases) {
    fs.writeFileSync(outsidePath, bytes);
    const result = await fixture.files.request("get", outsidePath);
    if (previewKind === "too_large") {
      expect(expectError(result).details).toMatchObject({
        type: "session_file_too_large",
        maxPreviewBytes: 256 * 1024,
        size: bytes.length,
        root: workspaceRoot,
      });
    } else {
      const { file } = expectOkPayload(result);
      expect(file.previewKind).toBe(previewKind);
      expect(file).not.toHaveProperty("hash");
      if (previewKind === "image") {
        expect(file).toMatchObject({
          content: bytes.toString("base64"),
          contentEncoding: "base64",
        });
      } else {
        expect(file).not.toHaveProperty("content");
      }
    }
  }
});

it.runIf(process.platform !== "win32")(
  "rejects host directories and symlinks to special files",
  async () => {
    const fixture = prepareHostFileRead();
    const link = outsideFile();
    fs.symlinkSync("/dev/null", link);
    for (const requestedPath of [path.dirname(link), link]) {
      expect((await fixture.files.error("get", requestedPath)).details.type).toBe(
        "session_file_not_found",
      );
    }
  },
);

it("rejects escaped and symlinked write targets without touching outside files", async () => {
  const outsidePath = outsideFile();
  const escapedPath = path.join(path.dirname(outsidePath), "missing.txt");
  const escapedName = path.relative(path.dirname(workspaceRoot), escapedPath);
  const outsideContent = "outside\n";
  fs.writeFileSync(outsidePath, outsideContent, "utf8");
  fs.symlinkSync(outsidePath, path.join(workspaceRoot, "linked.txt"));
  const fixture = prepareHostFileRead({ permissionMode: "full" });

  for (const requestedPath of [outsidePath, `../${escapedName}`, "linked.txt"]) {
    const error = await fixture.files.error("set", {
      path: requestedPath,
      content: "replaced\n",
      expectedHash: hashContent(outsideContent),
    });
    expect(["session_file_not_found", "session_file_unsafe"]).toContain(error.details.type);
  }
  expect(fs.readFileSync(outsidePath, "utf8")).toBe(outsideContent);
  expect(fs.existsSync(escapedPath)).toBe(false);
});

// Fork (F34): a project agent's CLI runs outside its workspace; Files can browse that folder too.
describe("sessions.files.list browse roots", () => {
  const prepareRunCwd = (entry: Partial<InternalSessionEntry> = { permissionMode: "full" }) => {
    const runCwd = fs.realpathSync(outsideDirs.make("session-files-run-cwd-"));
    fs.mkdirSync(path.join(runCwd, "notes"));
    fs.writeFileSync(path.join(runCwd, "notes", "plan.md"), "# Plan\n", "utf8");
    const cfg = { agents: { list: [{ id: "main", cwd: runCwd }] } } as OpenClawConfig;
    return { runCwd, fixture: prepareHostFileRead(entry, cfg) };
  };

  it("offers the agent run cwd and browses it on request", async () => {
    const { runCwd, fixture } = prepareRunCwd();
    const list = expectOkPayload(
      await invoke("sessions.files.list", { sessionKey }, fixture.context, fixture.options),
    );
    expect(list.root).toBe(workspaceRoot);
    expect(list.roots).toEqual([workspaceRoot, runCwd]);

    const browsed = expectOkPayload(
      await invoke(
        "sessions.files.list",
        { sessionKey, root: runCwd, path: "notes" },
        fixture.context,
        fixture.options,
      ),
    );
    expect(browsed.root).toBe(runCwd);
    expect(browsed.roots).toEqual([workspaceRoot, runCwd]);
    expect(browsed.browser).toMatchObject({ path: "notes", parentPath: "" });
    expect(browsed.browser.entries).toEqual([
      expect.objectContaining({ path: "notes/plan.md", name: "plan.md" }),
    ]);
  });

  it("refuses folders the session does not offer and keeps the host-read policy", async () => {
    const { fixture } = prepareRunCwd();
    const other = outsideDirs.make("session-files-other-");
    const refused = expectError(
      await invoke(
        "sessions.files.list",
        { sessionKey, root: other },
        fixture.context,
        fixture.options,
      ),
    );
    expect(refused.details).toMatchObject({ type: "session_root_unavailable", root: other });

    const contained = prepareRunCwd({ permissionMode: "read-only" });
    const blocked = expectError(
      await invoke(
        "sessions.files.list",
        { sessionKey, root: contained.runCwd },
        contained.fixture.context,
        contained.fixture.options,
      ),
    );
    expect(blocked.details).toMatchObject({ reason: "outside_session_boundary" });
  });

  it("omits roots when the run cwd lies inside the workspace", async () => {
    const cfg = { agents: { list: [{ id: "main", cwd: path.join(workspaceRoot, "src") }] } };
    const fixture = prepareHostFileRead({ permissionMode: "full" }, cfg as OpenClawConfig);
    const list = expectOkPayload(
      await invoke("sessions.files.list", { sessionKey }, fixture.context, fixture.options),
    );
    expect(list).not.toHaveProperty("roots");
  });
});

// Fork (F34): reveal opens a browse root only when listing would browse it.
describe("sessions.files.reveal browse roots", () => {
  const prepareRunCwd = (entry: Partial<InternalSessionEntry> = { permissionMode: "full" }) => {
    const runCwd = fs.realpathSync(outsideDirs.make("session-files-reveal-cwd-"));
    fs.mkdirSync(path.join(runCwd, "notes"));
    const cfg = { agents: { list: [{ id: "main", cwd: runCwd }] } } as OpenClawConfig;
    return { runCwd, fixture: prepareHostFileRead(entry, cfg) };
  };
  const reveal = (
    params: Record<string, unknown>,
    fixture: ReturnType<typeof prepareRunCwd>["fixture"],
  ) =>
    invoke(
      "sessions.files.reveal",
      { key: sessionKey, ...params },
      { ...fixture.context, logGateway: { warn: vi.fn() } } as unknown as typeof fixture.context,
      fixture.options,
    );

  it("opens the agent run cwd and a folder inside it", async () => {
    const { runCwd, fixture } = prepareRunCwd();
    expect(expectOkPayload(await reveal({ root: runCwd }, fixture))).toEqual({
      ok: true,
      path: runCwd,
    });
    expect(hoisted.execOpenPath).toHaveBeenLastCalledWith(resolveOpenPathCommand(runCwd));
    expect(expectOkPayload(await reveal({ root: runCwd, path: "notes" }, fixture))).toEqual({
      ok: true,
      path: path.join(runCwd, "notes"),
    });
  });

  it("treats the workspace itself as the default root", async () => {
    const { fixture } = prepareRunCwd();
    expect(expectOkPayload(await reveal({ root: workspaceRoot }, fixture))).toEqual({
      ok: true,
      path: workspaceRoot,
    });
  });

  it("refuses other folders, escapes from the root, and sessions without host reads", async () => {
    hoisted.execOpenPath.mockClear();
    const { runCwd, fixture } = prepareRunCwd();
    const other = fs.realpathSync(outsideDirs.make("session-files-reveal-other-"));
    for (const params of [
      { root: other },
      { root: path.join(runCwd, "notes") },
      { root: "notes" },
      { root: runCwd, path: "../" },
      { root: runCwd, path: other },
    ]) {
      expect(expectOkPayload(await reveal(params, fixture))).toMatchObject({ ok: false });
    }
    const contained = prepareRunCwd({ permissionMode: "read-only" });
    expect(
      expectOkPayload(await reveal({ root: contained.runCwd }, contained.fixture)),
    ).toMatchObject({ ok: false, error: expect.stringContaining("outside its workspace") });
    expect(hoisted.execOpenPath).not.toHaveBeenCalled();
  });
});

// Fork (F108): a bound ACP agent links files relative to its own cwd, not the chat's workspace.
describe("sessions.files.get from the bound ACP agent's cwd", () => {
  const prepareAcpCwd = (entry: Partial<InternalSessionEntry> = { permissionMode: "full" }) => {
    const acpCwd = fs.realpathSync(outsideDirs.make("session-files-acp-cwd-"));
    fs.mkdirSync(path.join(acpCwd, "docs"));
    fs.writeFileSync(path.join(acpCwd, "docs", "antibot.md"), "# Antibot\n", "utf8");
    boundAcp.cwd.mockResolvedValue(acpCwd);
    return { acpCwd, fixture: prepareHostFileRead(entry) };
  };
  afterEach(() => {
    boundAcp.cwd.mockReset();
    boundAcp.cwd.mockResolvedValue(undefined);
  });

  it("finds a relative path missing from the workspace in the ACP cwd", async () => {
    const { acpCwd, fixture } = prepareAcpCwd();
    const filePath = path.join(acpCwd, "docs", "antibot.md");
    const payload = await fixture.files.ok("get", "docs/antibot.md");
    expect(payload.root).toBe(acpCwd);
    expect(payload.file).toMatchObject({
      content: "# Antibot\n",
      path: filePath,
      workspacePath: filePath,
      missing: false,
    });
    expect(payload.file).not.toHaveProperty("hash");
    const list = expectOkPayload(
      await invoke("sessions.files.list", { sessionKey }, fixture.context, fixture.options),
    );
    expect(list.roots).toEqual([workspaceRoot, acpCwd]);
  });

  it("keeps the workspace file when both have it", async () => {
    const { fixture } = prepareAcpCwd();
    fs.mkdirSync(path.join(workspaceRoot, "docs"), { recursive: true });
    fs.writeFileSync(path.join(workspaceRoot, "docs", "antibot.md"), "workspace\n", "utf8");
    const payload = await fixture.files.ok("get", "docs/antibot.md");
    expect(payload.root).toBe(workspaceRoot);
    expect(payload.file.content).toBe("workspace\n");
  });

  it("does not look outside the workspace without host-read authority", async () => {
    const { fixture } = prepareAcpCwd({ permissionMode: "read-only" });
    expect((await fixture.files.error("get", "docs/antibot.md")).details).toMatchObject({
      type: "session_file_not_found",
      path: "docs/antibot.md",
    });
  });

  it("leaves absolute paths unchanged", async () => {
    const { acpCwd, fixture } = prepareAcpCwd();
    const missing = path.join(workspaceRoot, "docs", "antibot.md");
    expect((await fixture.files.error("get", missing)).details).toMatchObject({
      type: "session_file_not_found",
      path: missing,
    });
    const direct = await fixture.files.ok("get", path.join(acpCwd, "docs", "antibot.md"));
    expect(direct.root).toBe(workspaceRoot);
  });

  it("downloads the file found in the ACP cwd", async () => {
    using connection = createSessionFileDownloadClient();
    const { fixture } = prepareAcpCwd();
    const download = await fixture.files.ok("download", "docs/antibot.md", undefined, {
      ...fixture.options,
      ...connection,
    });
    expect(download.filename).toBe("antibot.md");
    const fetched = await connection.fetch(download.url);
    expect(Buffer.from(fetched.body as Uint8Array).toString("utf8")).toBe("# Antibot\n");
  });

  it("reveals the ACP cwd as a browse root", async () => {
    const { acpCwd, fixture } = prepareAcpCwd();
    const revealed = await invoke(
      "sessions.files.reveal",
      { key: sessionKey, root: acpCwd, path: "docs" },
      { ...fixture.context, logGateway: { warn: vi.fn() } } as unknown as typeof fixture.context,
      fixture.options,
    );
    expect(expectOkPayload(revealed)).toEqual({ ok: true, path: path.join(acpCwd, "docs") });
  });
});
