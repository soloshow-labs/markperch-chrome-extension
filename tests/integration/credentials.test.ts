import { it, expect } from "vitest";
import { CredentialDatabase, Vault } from "../../src/credentials/vault";
import { createWriteCoordinator } from "../../src/bookmarks/write-coordinator";
import type { ConfigInput } from "../../src/providers/config";
const input: ConfigInput = {
  capability: "embedding",
  provider: "OpenAI",
  endpoint: "https://one.example/v1",
  model: "test",
  expectedRevision: 0,
  secret: "synthetic-secret-never-real",
};
it("persists a non-exportable key and decrypts after reopen without public disclosure", async () => {
  const db = new CredentialDatabase(`vault-${crypto.randomUUID()}`);
  const serial = createWriteCoordinator();
  let vault = new Vault(db, serial);
  try {
    await vault.save(input);
    const record = (await db.credentials.get("embedding"))!;
    const key = (await db.keys.get("local-v1"))!.key;
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
    expect(new TextDecoder().decode(record.ciphertext)).not.toContain(
      input.secret,
    );
    expect(JSON.stringify(await vault.list())).not.toContain(input.secret);
    db.close();
    await db.open();
    vault = new Vault(db, serial);
    expect(await vault.secret((await vault.config("embedding"))!)).toBe(
      input.secret,
    );
    await vault.save({ ...input, expectedRevision: 1 });
    expect((await db.credentials.get("embedding"))!.iv).not.toEqual(record.iv);
  } finally {
    db.close();
  }
});
it("binds secrets to capability and endpoint; changing endpoints clears the old key", async () => {
  const db = new CredentialDatabase(`vault-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  try {
    await vault.save(input);
    const old = (await vault.config("embedding"))!;
    await vault.save({
      ...input,
      secret: undefined,
      endpoint: "https://two.example/v1",
      expectedRevision: 1,
    });
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")
        ?.hasCredential,
    ).toBe(false);
    await expect(vault.secret(old)).rejects.toMatchObject({
      code: "credentials",
    });
    await vault.save({ ...input, expectedRevision: 2 });
    const record = (await db.credentials.get("embedding"))!;
    await vault.save({ ...input, capability: "text", secret: undefined });
    await db.credentials.put({ ...record, capability: "text" });
    await expect(
      vault.secret((await vault.config("text"))!),
    ).rejects.toMatchObject({ code: "credentials" });
  } finally {
    db.close();
  }
});
it("does not replace lost encryption material or fall back to plaintext", async () => {
  const db = new CredentialDatabase(`vault-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  try {
    await vault.save(input);
    const ciphertext = (await db.credentials.get("embedding"))!.ciphertext;
    await db.keys.delete("local-v1");
    await expect(
      vault.secret((await vault.config("embedding"))!),
    ).rejects.toMatchObject({ code: "credentials" });
    await expect(
      vault.save({ ...input, expectedRevision: 1 }),
    ).rejects.toMatchObject({ code: "credentials" });
    expect((await db.credentials.get("embedding"))!.ciphertext).toEqual(
      ciphertext,
    );
    await vault.save({
      ...input,
      secret: undefined,
      clear: true,
      expectedRevision: 1,
    });
    await vault.save({ ...input, expectedRevision: 2 });
    expect(await vault.secret((await vault.config("embedding"))!)).toBe(
      input.secret,
    );
  } finally {
    db.close();
  }
});
it("rejects stale concurrent changes without overwriting the winning configuration", async () => {
  const db = new CredentialDatabase(`vault-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  try {
    const outcomes = await Promise.allSettled([
      vault.save(input),
      vault.save({ ...input, endpoint: "https://two.example" }),
    ]);
    expect(outcomes.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect((await vault.config("embedding"))?.endpoint).toBe(input.endpoint);
  } finally {
    db.close();
  }
});

it("retains only revision-bound connection receipts after reopening and clears them on configuration or key edits", async () => {
  const name = `connection-${crypto.randomUUID()}`;
  let db = new CredentialDatabase(name);
  let vault = new Vault(db, createWriteCoordinator());
  try {
    await vault.save(input);
    const config = (await vault.config("embedding"))!;
    const receipt = await vault.recordConnectionTest(config, { success: true });
    expect(receipt).toMatchObject({ revision: 1, success: true });
    expect(receipt.checkedAt).toBeGreaterThan(0);
    db.close();
    db = new CredentialDatabase(name);
    vault = new Vault(db, createWriteCoordinator());
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")?.lastTest,
    ).toEqual(receipt);
    expect(await vault.config("embedding")).not.toHaveProperty("lastTest");
    await vault.save({
      ...input,
      expectedRevision: 1,
      secret: "synthetic-rotated-only",
    });
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")?.lastTest,
    ).toBeUndefined();
    await expect(
      vault.recordConnectionTest(config, { success: true }),
    ).rejects.toMatchObject({ code: "conflict" });
    const current = (await vault.config("embedding"))!;
    await vault.recordConnectionTest(current, {
      success: false,
      errorCode: "auth",
      diagnostic: "must-not-persist-provider-text",
    } as any);
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")?.lastTest,
    ).toMatchObject({ revision: 2, success: false, errorCode: "auth" });
    expect(JSON.stringify(await db.configs.toArray())).not.toContain(
      "must-not-persist-provider-text",
    );
    expect(JSON.stringify(await vault.list())).not.toContain(
      "synthetic-rotated-only",
    );
    await vault.save({
      ...input,
      expectedRevision: 2,
      secret: undefined,
      model: "changed-model",
    });
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")?.lastTest,
    ).toBeUndefined();
    await vault.recordConnectionTest((await vault.config("embedding"))!, {
      success: true,
    });
    await vault.save({
      ...input,
      expectedRevision: 3,
      secret: undefined,
      endpoint: "https://new.example/v1",
    });
    expect(
      (await vault.list()).find((c) => c.capability === "embedding"),
    ).toMatchObject({ hasCredential: false });
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")?.lastTest,
    ).toBeUndefined();
  } finally {
    db.close();
  }
});

it("supports shared provider profiles with AES-GCM binding and local loopback noAuth", async () => {
  const db = new CredentialDatabase(`shared-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  try {
    const profile = await vault.saveProfile({
      name: "Shared OpenAI",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      secret: "shared-secret-value",
    });
    expect(profile.hasCredential).toBe(true);
    expect(JSON.stringify(await vault.listProfiles())).not.toContain(
      "shared-secret-value",
    );
    await vault.save({
      capability: "jev",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      profileId: profile.id,
      expectedRevision: 0,
    });
    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4.1",
      profileId: profile.id,
      expectedRevision: 0,
    });
    expect(await vault.secret((await vault.config("jev"))!)).toBe(
      "shared-secret-value",
    );
    expect(await vault.secret((await vault.config("text"))!)).toBe(
      "shared-secret-value",
    );
    // Local Ollama loopback allows noAuth without API key.
    await vault.save({
      capability: "embedding",
      provider: "Ollama",
      endpoint: "http://localhost:11434/v1",
      model: "nomic-embed-text",
      noAuth: true,
      expectedRevision: 0,
    });
    expect(
      (await vault.list()).find((c) => c.capability === "embedding")
        ?.hasCredential,
    ).toBe(true);
    expect(await vault.secret((await vault.config("embedding"))!)).toBe("");
    // Remote non-loopback endpoint rejects noAuth.
    await expect(
      vault.save({
        capability: "embedding",
        provider: "OpenAI",
        endpoint: "https://api.openai.com/v1",
        model: "text-embedding-3-small",
        noAuth: true,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "configuration" });
  } finally {
    db.close();
  }
});

it("tracks profileReferences, preserves in-place saveProfile updates, and safely clears linked configs on deleteProfile", async () => {
  const db = new CredentialDatabase(`profile-delete-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  try {
    const profile = await vault.saveProfile({
      name: "Shared One",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      secret: "initial-secret",
    });
    const otherProfile = await vault.saveProfile({
      name: "Shared Two",
      provider: "DeepSeek",
      endpoint: "https://api.deepseek.com",
      secret: "other-secret",
    });

    await vault.save({
      capability: "text",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4.1",
      profileId: profile.id,
      expectedRevision: 0,
    });
    await vault.save({
      capability: "jev",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      profileId: profile.id,
      expectedRevision: 0,
    });
    await vault.save({
      capability: "embedding",
      provider: "DeepSeek",
      endpoint: "https://api.deepseek.com",
      model: "deepseek-embed",
      profileId: otherProfile.id,
      expectedRevision: 0,
    });

    // Canonical order: ["jev", "text", "embedding"].
    expect(await vault.profileReferences(profile.id)).toEqual(["jev", "text"]);
    expect(await vault.profileReferences(otherProfile.id)).toEqual([
      "embedding",
    ]);
    expect(await vault.profileReferences("")).toEqual([]);
    expect(await vault.profileReferences("nonexistent")).toEqual([]);

    // In-place profile edit keeps id, rotates secret, and preserves config binding.
    const renamed = await vault.saveProfile({
      id: profile.id,
      name: "Shared One Renamed",
      provider: "OpenAI",
      endpoint: "https://api.openai.com/v1",
      secret: "rotated-secret",
    });
    expect(renamed.id).toBe(profile.id);
    expect(renamed.name).toBe("Shared One Renamed");
    expect(await vault.profileReferences(profile.id)).toEqual(["jev", "text"]);
    const jevBeforeDelete = (await vault.config("jev"))!;
    expect(await vault.secret(jevBeforeDelete)).toBe("rotated-secret");

    await vault.recordConnectionTest(jevBeforeDelete, { success: true });
    expect(
      (await vault.list()).find((c) => c.capability === "jev")?.lastTest,
    ).toMatchObject({ revision: 1, success: true });

    // Deleting the profile clears profileId & lastTest, bumps revision, preserves contentRevision.
    await vault.deleteProfile(profile.id);

    expect(await vault.profileReferences(profile.id)).toEqual([]);
    expect(await db.profiles.get(profile.id)).toBeUndefined();
    expect(await db.profileCredentials.get(profile.id)).toBeUndefined();

    const jevAfterDelete = (await vault.config("jev"))!;
    const textAfterDelete = (await vault.config("text"))!;
    const embeddingAfterDelete = (await vault.config("embedding"))!;

    expect(jevAfterDelete.profileId).toBeUndefined();
    expect(jevAfterDelete.revision).toBe(2);
    expect(jevAfterDelete.contentRevision).toBe(1);
    expect(textAfterDelete.profileId).toBeUndefined();
    expect(textAfterDelete.revision).toBe(2);
    expect(textAfterDelete.contentRevision).toBe(1);

    // Unrelated profile and its linked config remain intact.
    expect(embeddingAfterDelete.profileId).toBe(otherProfile.id);
    expect(embeddingAfterDelete.revision).toBe(1);
    expect(await vault.secret(embeddingAfterDelete)).toBe("other-secret");

    const listedJev = (await vault.list()).find((c) => c.capability === "jev")!;
    expect(listedJev.profileId).toBeUndefined();
    expect(listedJev.hasCredential).toBe(false);
    expect(listedJev.lastTest).toBeUndefined();

    await expect(vault.secret(jevBeforeDelete)).rejects.toMatchObject({
      code: "credentials",
    });
    await expect(vault.secret(jevAfterDelete)).rejects.toMatchObject({
      code: "credentials",
    });
    await expect(
      vault.recordConnectionTest(jevBeforeDelete, { success: true }),
    ).rejects.toMatchObject({ code: "conflict" });
  } finally {
    db.close();
  }
});

it("treats configs bound to a loopback noAuth profile as credentialed only while endpoints match", async () => {
  const db = new CredentialDatabase(`noauth-profile-${crypto.randomUUID()}`);
  const vault = new Vault(db, createWriteCoordinator());
  try {
    const profile = await vault.saveProfile({
      name: "Local Ollama",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://localhost:11434/v1",
      noAuth: true,
    });
    expect(profile.noAuth).toBe(true);
    expect(profile.hasCredential).toBe(true);

    await vault.save({
      capability: "jev",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://localhost:11434/v1",
      model: "qwen2.5:7b",
      profileId: profile.id,
      expectedRevision: 0,
    });

    const listedInitial = (await vault.list()).find(
      (c) => c.capability === "jev",
    )!;
    expect(listedInitial.profileId).toBe(profile.id);
    expect(listedInitial.hasCredential).toBe(true);
    const storedInitial = (await vault.config("jev"))!;
    expect(await vault.secret(storedInitial)).toBe("");

    // Updating the profile's loopback endpoint invalidates config credential until re-saved.
    await vault.saveProfile({
      id: profile.id,
      name: "Local Ollama",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://127.0.0.1:11434/v1",
      noAuth: true,
    });
    const listedStale = (await vault.list()).find(
      (c) => c.capability === "jev",
    )!;
    expect(listedStale.hasCredential).toBe(false);
    await expect(vault.secret(storedInitial)).rejects.toMatchObject({
      code: "credentials",
    });

    await vault.save({
      capability: "jev",
      provider: "Ollama",
      protocol: "openai",
      endpoint: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:7b",
      profileId: profile.id,
      expectedRevision: 1,
    });
    const listedUpdated = (await vault.list()).find(
      (c) => c.capability === "jev",
    )!;
    expect(listedUpdated.hasCredential).toBe(true);
    expect(await vault.secret((await vault.config("jev"))!)).toBe("");

    await vault.deleteProfile(profile.id);
    const listedDeleted = (await vault.list()).find(
      (c) => c.capability === "jev",
    )!;
    expect(listedDeleted.profileId).toBeUndefined();
    expect(listedDeleted.hasCredential).toBe(false);
  } finally {
    db.close();
  }
});
