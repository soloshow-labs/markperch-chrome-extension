import { t } from "../i18n/index";
import { rpc } from "./rpc";
import { PROFILES_CHANGED_EVENT } from "./provider-profiles-settings";
import type {
  RecommendationSettingsController,
  RecommendationView,
} from "./recommendation-settings";
import {
  capabilities,
  resolveProtocol,
  type Capability,
  type PublicConfig,
  type PublicProviderProfile,
} from "../providers/config";
import type { RecommendationSettings } from "../recommendation/types";
import type { IndexProgress } from "../indexing/types";
import {
  createServiceCard,
  node,
  type ServiceCardHandle,
} from "./settings/service-card";
import { mountIndexMaintenance } from "./settings/index-maintenance";

export function mountAISettings(
  root: HTMLElement,
  advancedRoot?: HTMLElement,
  recommendation?: RecommendationSettingsController,
) {
  recommendation?.attachService(root);
  let recommendationView: RecommendationView = {
    mode: "loading",
    setupId: 0,
    saving: false,
  };
  let semanticEnabled: boolean | null = null,
    semanticBusy = false,
    semanticLoadFailed = false;
  let initialized = false,
    loadFailed = false,
    indexJobs: IndexProgress[] | null = null;
  let sharedProfiles: PublicProviderProfile[] = [];
  let loadSeq = 0;
  let profilesSyncSeq = 0;
  let disposed = false;

  if (!advancedRoot) {
    const more = node("details");
    more.className = "settings-details";
    more.append(node("summary", t("可选 AI 功能与维护")));
    root.append(more);
    advancedRoot = more;
  }

  const cards = new Map<Capability, ServiceCardHandle>();
  const cardState = {
    isInitialized: () => initialized,
    isLoadFailed: () => loadFailed,
    getSemanticEnabled: () => semanticEnabled,
    setSemanticEnabled: (value: boolean | null) => {
      semanticEnabled = value;
    },
    isSemanticBusy: () => semanticBusy,
    setSemanticBusy: (value: boolean) => {
      semanticBusy = value;
    },
    isSemanticLoadFailed: () => semanticLoadFailed,
    getIndexJobs: () => indexJobs,
    getSharedProfiles: () => sharedProfiles,
    setSharedProfiles: (profiles: PublicProviderProfile[]) => {
      sharedProfiles = profiles;
    },
    getRecommendationView: () => recommendationView,
    reloadSemantic: () => loadSemantic(),
    isJevChatReady: () => {
      const jev = cards.get("jev")?.savedConfig();
      return (
        !!jev?.hasCredential &&
        !!jev.model.trim() &&
        resolveProtocol(jev) !== "typesafe-jev"
      );
    },
    refreshOtherCardsProfiles: (sourceCard: ServiceCardHandle) => {
      for (const card of cards.values()) {
        if (card !== sourceCard) card.syncProfiles();
      }
    },
    notifyJevChanged: () => {
      cards.get("text")?.lock();
    },
  };

  for (const capability of capabilities) {
    cards.set(
      capability,
      createServiceCard({
        capability,
        root,
        advancedRoot,
        recommendation,
        state: cardState,
      }),
    );
  }

  const reload = node("button", t("重新读取服务配置")),
    loadState = node("p");
  async function load() {
    const seq = ++loadSeq;
    const syncSeq = ++profilesSyncSeq;
    initialized = false;
    loadFailed = false;
    reload.disabled = true;
    for (const card of cards.values()) card.lock();
    try {
      const [configs, loadedProfiles] = await Promise.all([
        rpc<PublicConfig[]>({ type: "ai-get" }),
        rpc<PublicProviderProfile[]>({ type: "ai-profiles-get" }).catch(
          () => [] as PublicProviderProfile[],
        ),
      ]);
      if (disposed || seq !== loadSeq) return;
      if (syncSeq !== profilesSyncSeq) {
        void load();
        return;
      }
      sharedProfiles = Array.isArray(loadedProfiles) ? loadedProfiles : [];
      initialized = true;
      for (const card of cards.values()) card.syncProfiles();
      for (const config of configs) cards.get(config.capability)?.apply(config);
      loadState.textContent = "";
      reload.hidden = true;
    } catch {
      if (disposed || seq !== loadSeq) return;
      loadFailed = true;
      for (const card of cards.values()) card.lock();
      loadState.textContent = t("配置读取失败，请重试；手动收藏仍可使用。");
      reload.hidden = false;
    } finally {
      if (!disposed && seq === loadSeq) reload.disabled = false;
    }
  }
  reload.addEventListener("click", () => void load());
  root.append(reload, loadState);

  if (recommendation) {
    let previousMode: RecommendationView["mode"] = "loading";
    const unsubscribe = recommendation.subscribe((value) => {
      recommendationView = value;
      if (value.mode === "off" && previousMode !== "off")
        for (const card of cards.values()) card.reset();
      previousMode = value.mode;
      for (const card of cards.values()) card.lock();
    });
    window.addEventListener("pagehide", unsubscribe, { once: true });
  }

  async function loadSemantic() {
    semanticLoadFailed = false;
    semanticEnabled = null;
    for (const card of cards.values()) card.lock();
    try {
      const settings = await rpc<RecommendationSettings>({
        type: "recommendation-settings-get",
      });
      if (disposed) return;
      semanticEnabled = settings.semanticEnabled === true;
    } catch {
      if (disposed) return;
      semanticLoadFailed = true;
    }
    for (const card of cards.values()) card.lock();
  }
  void loadSemantic();
  void load();

  const maintenance = mountIndexMaintenance({
    root,
    advancedRoot,
    embeddingCardElement: cards.get("embedding")!.element,
    getEmbeddingConfig: () => cards.get("embedding")?.current() ?? null,
    getSemanticEnabled: () => semanticEnabled,
    isSemanticBusy: () => semanticBusy,
    onJobsChange: (jobs) => {
      indexJobs = jobs;
      for (const card of cards.values()) card.lock();
    },
  });

  const onVisibility = () => maintenance.onVisibilityChange();
  const onProfilesChanged = (event: Event) => {
    if (
      disposed ||
      !root.isConnected ||
      (event as CustomEvent<{ source?: string }>).detail?.source === "settings"
    )
      return;
    const seq = ++profilesSyncSeq;
    void Promise.all([
      rpc<PublicProviderProfile[]>({ type: "ai-profiles-get" }).catch(
        () => null,
      ),
      rpc<PublicConfig[]>({ type: "ai-get" }).catch(() => null),
    ]).then(([list, configs]) => {
      if (disposed || seq !== profilesSyncSeq || !root.isConnected) return;
      const unchangedBefore = new Map<Capability, boolean>();
      for (const [cap, card] of cards)
        unchangedBefore.set(cap, card.isUnchanged());
      if (Array.isArray(list)) sharedProfiles = list;
      if (Array.isArray(configs)) {
        for (const config of configs) {
          const card = cards.get(config.capability);
          if (!card) continue;
          if (unchangedBefore.get(config.capability)) card.apply(config);
          else card.syncBackendConfig(config);
        }
      } else if (Array.isArray(list)) {
        for (const card of cards.values()) {
          card.syncProfiles();
          card.lock();
        }
      }
    });
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
  window.addEventListener(
    "pagehide",
    () => {
      disposed = true;
      maintenance.dispose();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(PROFILES_CHANGED_EVENT, onProfilesChanged);
    },
    { once: true },
  );
}
