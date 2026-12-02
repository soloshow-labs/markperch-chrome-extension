import { providerCatalog, type Capability, type Provider } from "./catalog";

// Curated presets, not an account-specific availability check. Custom IDs remain valid.
export function modelPresets(
  capability: Capability,
  provider: Provider,
): readonly string[] {
  return providerCatalog[provider]?.models[capability] ?? [];
}
