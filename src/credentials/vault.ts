import Dexie, { type EntityTable } from "dexie";
import type { WriteCoordinator } from "../bookmarks/write-coordinator";
import {
  capabilities,
  defaults,
  endpoint,
  isLoopbackEndpoint,
  modelRevision,
  resolveProtocol,
  ServiceError,
  type Capability,
  type ConfigInput,
  type ConnectionTest,
  type ModelConfig,
  type ProviderProfile,
  type ProviderProfileInput,
  type PublicConfig,
  type PublicProviderProfile,
} from "../providers/config";

type StoredConfig = ModelConfig & { lastTest?: ConnectionTest };
type Credential = {
  capability: Capability;
  endpoint: string;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
};
type ProfileCredential = {
  profileId: string;
  endpoint: string;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: ArrayBuffer;
};

/** Separate database: clearing derived indexes can never delete credentials. */
export class CredentialDatabase extends Dexie {
  configs!: EntityTable<StoredConfig, "capability">;
  credentials!: EntityTable<Credential, "capability">;
  keys!: EntityTable<{ id: string; key: CryptoKey }, "id">;
  profiles!: EntityTable<ProviderProfile, "id">;
  profileCredentials!: EntityTable<ProfileCredential, "profileId">;

  constructor(name = "markperch-credentials") {
    super(name);
    this.version(2).stores({
      configs: "&capability",
      credentials: "&capability",
      keys: "&id",
      profiles: "&id",
      profileCredentials: "&profileId",
    });
    this.on("versionchange", () => this.close());
  }
}

const aad = (capability: Capability, url: string) =>
  new TextEncoder().encode(
    JSON.stringify(["markperch-credential-v1", capability, capability, url]),
  );

const profileAad = (profileId: string, url: string) =>
  new TextEncoder().encode(
    JSON.stringify(["markperch-profile-credential-v1", profileId, url]),
  );

export class Vault {
  constructor(
    private db: CredentialDatabase,
    private serial: WriteCoordinator,
  ) {}

  async list(): Promise<PublicConfig[]> {
    const [
      storedConfigs,
      storedCredentials,
      storedProfiles,
      storedProfileCreds,
    ] = await Promise.all([
      this.db.configs.toArray(),
      this.db.credentials.toArray(),
      this.db.profiles.toArray(),
      this.db.profileCredentials.toArray(),
    ]);
    const configByCap = new Map(storedConfigs.map((c) => [c.capability, c]));
    const credByCap = new Map(storedCredentials.map((c) => [c.capability, c]));
    const profById = new Map(storedProfiles.map((p) => [p.id, p]));
    const profCredById = new Map(
      storedProfileCreds.map((c) => [c.profileId, c]),
    );
    return capabilities.map((capability) => {
      const { lastTest, ...config } =
        configByCap.get(capability) ?? defaults(capability);
      const protocol = resolveProtocol(config);
      const loopbackNoAuth =
        config.noAuth === true && isLoopbackEndpoint(config.endpoint);
      const profile = config.profileId
        ? profById.get(config.profileId)
        : undefined;
      const profileLoopbackNoAuth =
        !!profile?.noAuth &&
        isLoopbackEndpoint(profile.endpoint) &&
        profile.endpoint === config.endpoint;
      const profileCred = config.profileId
        ? profCredById.get(config.profileId)
        : undefined;
      const directCred = credByCap.get(capability);
      const hasCredential = loopbackNoAuth
        ? true
        : config.profileId
          ? profileLoopbackNoAuth ||
            (!!profileCred && profileCred.endpoint === config.endpoint)
          : !!directCred && directCred.endpoint === config.endpoint;
      return {
        ...config,
        protocol,
        hasCredential,
        ...(hasCredential && lastTest?.revision === config.revision
          ? { lastTest }
          : {}),
      };
    });
  }

  async config(capability: Capability): Promise<ModelConfig | undefined> {
    const stored = await this.db.configs.get(capability);
    if (!stored) return;
    const { lastTest: _lastTest, ...config } = stored;
    return { ...config, protocol: resolveProtocol(config) };
  }

  async listProfiles(): Promise<PublicProviderProfile[]> {
    const [profiles, creds] = await Promise.all([
      this.db.profiles.toArray(),
      this.db.profileCredentials.toArray(),
    ]);
    const credById = new Map(creds.map((c) => [c.profileId, c]));
    return profiles
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((profile) => {
        const cred = credById.get(profile.id);
        const hasCredential =
          (profile.noAuth === true && isLoopbackEndpoint(profile.endpoint)) ||
          (!!cred && cred.endpoint === profile.endpoint);
        return { ...profile, hasCredential };
      });
  }

  saveProfile(input: ProviderProfileInput): Promise<PublicProviderProfile> {
    return this.serial(async () => {
      const url = endpoint(input.endpoint);
      const name = input.name.trim().slice(0, 80);
      if (
        !name ||
        (input.secret !== undefined &&
          (!input.secret.trim() || input.secret.length > 8192))
      )
        throw new ServiceError("configuration");
      const noAuth = input.noAuth === true && isLoopbackEndpoint(url);
      if (input.noAuth && !noAuth) throw new ServiceError("configuration");
      const id = input.id?.trim() || crypto.randomUUID();
      const previous = await this.db.profiles.get(id);
      const protocol = resolveProtocol({
        provider: input.provider,
        protocol: input.protocol,
      });
      let encrypted: ProfileCredential | undefined;
      if (input.secret && !input.clear && !noAuth) {
        const key = await this.key(true);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: profileAad(id, url) },
          key,
          new TextEncoder().encode(input.secret.trim()),
        );
        encrypted = { profileId: id, endpoint: url, iv, ciphertext };
      }
      const record: ProviderProfile = {
        id,
        name,
        provider: input.provider,
        protocol,
        endpoint: url,
        ...(noAuth ? { noAuth: true } : {}),
        updatedAt: Date.now(),
      };
      const connectionChanged =
        !!encrypted ||
        !!input.clear ||
        noAuth !== Boolean(previous?.noAuth) ||
        previous?.endpoint !== url ||
        previous?.provider !== input.provider ||
        previous?.protocol !== protocol;
      await this.db.transaction(
        "rw",
        this.db.profiles,
        this.db.profileCredentials,
        this.db.configs,
        async () => {
          await this.db.profiles.put(record);
          if (encrypted) await this.db.profileCredentials.put(encrypted);
          else if (
            input.clear ||
            noAuth ||
            previous?.endpoint !== url ||
            previous?.provider !== input.provider
          )
            await this.db.profileCredentials.delete(id);
          if (connectionChanged) {
            const configs = await this.db.configs.toArray();
            for (const cfg of configs) {
              if (cfg.profileId !== id || !cfg.lastTest) continue;
              const { lastTest: _lastTest, ...rest } = cfg;
              await this.db.configs.put(rest);
            }
          }
        },
      );
      const storedCred = await this.db.profileCredentials.get(id);
      return {
        ...record,
        hasCredential:
          noAuth || (!!storedCred && storedCred.endpoint === record.endpoint),
      };
    });
  }

  async profileReferences(profileId: string): Promise<Capability[]> {
    const trimmed = profileId.trim();
    if (!trimmed) return [];
    const configs = await this.db.configs.toArray();
    const byCap = new Map(configs.map((c) => [c.capability, c]));
    return capabilities.filter((cap) => byCap.get(cap)?.profileId === trimmed);
  }

  deleteProfile(id: string): Promise<void> {
    return this.serial(async () => {
      await this.db.transaction(
        "rw",
        this.db.profiles,
        this.db.profileCredentials,
        this.db.configs,
        async () => {
          await this.db.profiles.delete(id);
          await this.db.profileCredentials.delete(id);
          const configs = await this.db.configs.toArray();
          for (const cfg of configs) {
            if (cfg.profileId !== id) continue;
            const { profileId: _profileId, lastTest: _lastTest, ...rest } = cfg;
            await this.db.configs.put({
              ...rest,
              revision: cfg.revision + 1,
              contentRevision: modelRevision(cfg),
            });
          }
        },
      );
    });
  }

  async profileSecret(profileId: string, expectedEndpoint: string) {
    const profile = await this.db.profiles.get(profileId);
    if (!profile || profile.endpoint !== expectedEndpoint)
      throw new ServiceError("credentials");
    if (profile.noAuth && isLoopbackEndpoint(profile.endpoint)) return "";
    const record = await this.db.profileCredentials.get(profileId);
    if (!record || record.endpoint !== expectedEndpoint)
      throw new ServiceError("credentials");
    try {
      const key = await this.key(false);
      const plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: record.iv,
          additionalData: profileAad(profileId, expectedEndpoint),
        },
        key,
        record.ciphertext,
      );
      return new TextDecoder().decode(plain);
    } catch {
      throw new ServiceError("credentials");
    }
  }

  /** Store only an explicit test's bounded result; never replay it on load. */
  recordConnectionTest(
    config: ModelConfig,
    result: Pick<ConnectionTest, "success" | "errorCode">,
  ): Promise<ConnectionTest> {
    return this.serial(() =>
      this.db.transaction("rw", this.db.configs, async () => {
        const current = await this.db.configs.get(config.capability);
        if (!current || current.revision !== config.revision)
          throw new ServiceError("conflict");
        const lastTest: ConnectionTest = {
          revision: config.revision,
          checkedAt: Date.now(),
          success: result.success,
          ...(result.errorCode ? { errorCode: result.errorCode } : {}),
        };
        await this.db.configs.put({ ...current, lastTest });
        return lastTest;
      }),
    );
  }

  private async key(create: boolean) {
    const existing = await this.db.keys.get("local-v1");
    if (existing) return existing.key;
    // Never generate replacement material over ciphertext we can no longer decrypt.
    if (
      !create ||
      (await this.db.credentials.count()) ||
      (await this.db.profileCredentials.count())
    )
      throw new ServiceError("credentials");
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    await this.db.keys.add({ id: "local-v1", key });
    return key;
  }

  save(input: ConfigInput): Promise<void> {
    return this.serial(async () => {
      const url = endpoint(input.endpoint);
      const model = input.model.trim();
      const protocol = resolveProtocol({
        provider: input.provider,
        protocol: input.protocol,
      });
      const noAuth = input.noAuth === true && isLoopbackEndpoint(url);
      if (input.noAuth && !noAuth) throw new ServiceError("configuration");
      if (
        !model ||
        model.length > 256 ||
        (input.dimensions !== undefined &&
          (!Number.isInteger(input.dimensions) ||
            input.dimensions < 64 ||
            input.dimensions > 8192)) ||
        (input.secret !== undefined &&
          (!input.secret.trim() || input.secret.length > 8192))
      )
        throw new ServiceError("configuration");
      const previous = await this.db.configs.get(input.capability);
      if ((previous?.revision ?? 0) !== input.expectedRevision)
        throw new ServiceError("conflict");
      let profileId: string | undefined;
      if (input.profileId && !input.clear) {
        const profile = await this.db.profiles.get(input.profileId);
        if (!profile || profile.endpoint !== url)
          throw new ServiceError("configuration");
        profileId = profile.id;
      }
      let encrypted: Credential | undefined;
      if (input.secret && !input.clear && !noAuth && !profileId) {
        const key = await this.key(true);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: aad(input.capability, url) },
          key,
          new TextEncoder().encode(input.secret.trim()),
        );
        encrypted = {
          capability: input.capability,
          endpoint: url,
          iv,
          ciphertext,
        };
      }
      const sameModelIdentity =
        !!previous &&
        previous.provider === input.provider &&
        resolveProtocol(previous) === protocol &&
        previous.endpoint === url &&
        previous.model === model &&
        previous.dimensions === input.dimensions;
      await this.db.transaction(
        "rw",
        this.db.configs,
        this.db.credentials,
        async () => {
          await this.db.configs.put({
            capability: input.capability,
            provider: input.provider,
            protocol,
            endpoint: url,
            model,
            ...(profileId ? { profileId } : {}),
            ...(noAuth ? { noAuth: true } : {}),
            ...(input.dimensions !== undefined
              ? { dimensions: input.dimensions }
              : {}),
            revision: (previous?.revision ?? 0) + 1,
            contentRevision: sameModelIdentity
              ? modelRevision(previous!)
              : (previous?.revision ?? 0) + 1,
          });
          if (encrypted) await this.db.credentials.put(encrypted);
          else if (
            input.clear ||
            noAuth ||
            profileId ||
            previous?.endpoint !== url ||
            previous?.provider !== input.provider
          )
            await this.db.credentials.delete(input.capability);
        },
      );
    });
  }

  async secret(config: ModelConfig): Promise<string> {
    const current = await this.db.configs.get(config.capability);
    if (!current || current.revision !== config.revision)
      throw new ServiceError("credentials");
    if (current.noAuth && isLoopbackEndpoint(config.endpoint)) return "";
    if (current.profileId)
      return this.profileSecret(current.profileId, config.endpoint);
    const record = await this.db.credentials.get(config.capability);
    if (!record || record.endpoint !== config.endpoint)
      throw new ServiceError("credentials");
    try {
      const key = await this.key(false);
      const plain = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: record.iv,
          additionalData: aad(config.capability, config.endpoint),
        },
        key,
        record.ciphertext,
      );
      return new TextDecoder().decode(plain);
    } catch {
      throw new ServiceError("credentials");
    }
  }
}
