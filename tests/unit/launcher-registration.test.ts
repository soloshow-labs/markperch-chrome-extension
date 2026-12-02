import { it, expect } from "vitest";
import { createLauncherRegistration } from "../../src/application/launcher-registration";
function fixture() {
  let origins = ["https://*/*"],
    current: chrome.scripting.RegisteredContentScript | undefined;
  let creates = 0,
    updates = 0,
    removes = 0,
    fail = false;
  const permissions = {
    async getAll() {
      return { origins: [...origins] };
    },
  };
  const scripts = {
    async getRegisteredContentScripts() {
      return current ? [current] : [];
    },
    async registerContentScripts(
      values: chrome.scripting.RegisteredContentScript[],
    ) {
      if (current) throw Error("Duplicate script ID 'markperch-launcher'");
      if (fail) {
        fail = false;
        throw Error("transient failure");
      }
      creates++;
      current = values[0];
    },
    async updateContentScripts(
      values: chrome.scripting.RegisteredContentScript[],
    ) {
      updates++;
      current = values[0];
    },
    async unregisterContentScripts() {
      removes++;
      current = undefined;
    },
  };
  return {
    register: createLauncherRegistration(
      permissions as typeof chrome.permissions,
      scripts as typeof chrome.scripting,
    ),
    setOrigins(value: string[]) {
      origins = value;
    },
    failNext() {
      fail = true;
    },
    state: () => ({ creates, updates, removes, current }),
  };
}
it("serializes simultaneous startup/install/permission registration without duplicate IDs", async () => {
  const h = fixture();
  await Promise.all([h.register(), h.register(), h.register()]);
  expect(h.state().creates).toBe(1);
  expect(h.state().updates).toBe(2);
  expect(h.state().current?.id).toBe("markperch-launcher");
});
it("reconciles the latest permission state and removes registration after revocation", async () => {
  const h = fixture();
  await h.register();
  h.setOrigins(["https://example.test/*"]);
  await h.register();
  expect(h.state().current?.matches).toEqual(["https://example.test/*"]);
  h.setOrigins([]);
  await Promise.all([h.register(), h.register()]);
  expect(h.state().removes).toBe(1);
  expect(h.state().current).toBeUndefined();
});
it("a failed registration does not poison later attempts", async () => {
  const h = fixture();
  h.failNext();
  const attempts = await Promise.allSettled([h.register(), h.register()]);
  expect(attempts.map((a) => a.status)).toEqual(["rejected", "fulfilled"]);
  expect(h.state().creates).toBe(1);
});

it("respects requireGlobalHost and isEnabled options without injecting into narrow AI provider origins", async () => {
  let origins = ["https://api.openai.com/*"];
  let enabled = true;
  let current: chrome.scripting.RegisteredContentScript | undefined;
  const register = createLauncherRegistration(
    {
      async getAll() {
        return { origins: [...origins] };
      },
    } as typeof chrome.permissions,
    {
      async getRegisteredContentScripts() {
        return current ? [current] : [];
      },
      async registerContentScripts(values) {
        current = values[0];
      },
      async updateContentScripts(values) {
        current = values[0];
      },
      async unregisterContentScripts() {
        current = undefined;
      },
    } as typeof chrome.scripting,
    { isEnabled: async () => enabled, requireGlobalHost: true },
  );

  // Narrow AI provider origin alone must never register the floating launcher.
  await register();
  expect(current).toBeUndefined();

  // Granting global host patterns registers only global patterns.
  origins = ["https://api.openai.com/*", "https://*/*", "http://*/*"];
  await register();
  expect(current?.matches).toEqual(["https://*/*", "http://*/*"]);

  // Disabling floating launcher unregisters even while global permissions remain.
  enabled = false;
  await register();
  expect(current).toBeUndefined();
});
