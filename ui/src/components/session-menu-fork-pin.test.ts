import { expect, it, vi } from "vitest";
import { menuItemLabels, mountMenu } from "../test-helpers/session-menu.ts";
import type { SessionMenuAction } from "./session-menu-solid.tsx";

// Fork: a forked chat sits under its source in the tree, yet its menu offers Pin.
it.each([
  [{ isChild: true, pinnable: true }, true],
  [{ isChild: true }, false],
  [{ isChild: true, pinnable: false }, false],
])("menu of a child row %j offers Pin: %s", async (session, offered) => {
  const onAction = vi.fn<(action: SessionMenuAction) => void>();
  const menu = await mountMenu({ session, onAction, onClose: vi.fn() });
  expect(menuItemLabels(menu).includes("Pin session")).toBe(offered);
});
