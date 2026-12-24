import { getModelCapabilities } from '@ai-sdk/provider-utils';
import {
  aniwaffleModelCatalog,
  aniwaffleProviderOptions,
  type AniwaffleModelIds,
} from './aniwaffle-model-catalog';

/** Looks up endpoint-specific metadata for a catalog model. */
export function aniwaffleModelCapabilities(
  modelId: AniwaffleModelIds[keyof AniwaffleModelIds] | (string & {}),
) {
  return getModelCapabilities({
    provider: 'aniwaffle',
    modelId,
    catalog: aniwaffleModelCatalog,
    providerOptions: aniwaffleProviderOptions,
  });
}
