import type { PetProfile } from '@nix/api-client';

export const petProviderLabels: Record<PetProfile['provider'], string> = {
  anthropic: 'Claude',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
};

import { blobs, humans } from './styles';

export const animalCatalog = [
  {
    appearance: 'owl',
    name: 'Owl',
    description: 'A blue owl with round glasses.',
  },
  {
    appearance: 'cat',
    name: 'Neko',
    description: 'An attentive calico cat with a calm, curious nature.',
  },
  {
    appearance: 'fox',
    name: 'Fox',
    description: 'A bright, inventive fox.',
  },
  {
    appearance: 'octopus',
    name: 'Octopus',
    description: 'A curious lavender octopus with restless tentacles.',
  },
  {
    appearance: 'axolotl',
    name: 'Axolotl',
    description: 'A gentle pink axolotl with feathery gills.',
  },
  {
    appearance: 'moth',
    name: 'Moth',
    description: 'A quiet silk moth with russet wings and feathery antennae.',
  },
  {
    appearance: 'pangolin',
    name: 'Pangolin',
    description: 'A shy golden pangolin with a curled tail.',
  },
  {
    appearance: 'phoenix-chick',
    name: 'Phoenix Chick',
    description: 'An eager young phoenix with an ember-red crest.',
  },
  {
    appearance: 'mushroom-sprite',
    name: 'Mushroom Sprite',
    description: 'A cheerful woodland sprite with a spotted red cap.',
  },
  {
    appearance: 'origami-crane',
    name: 'Origami Crane',
    description: 'A thoughtful paper crane with crisp blue-edged wings.',
  },
  {
    appearance: 'jumping-spider',
    name: 'Jumping Spider',
    description: 'A curious little spider with fluffy teal legs and bright amber eyes.',
  },
  {
    appearance: 'lantern-spirit',
    name: 'Lantern Spirit',
    description: 'A warm paper lantern with a gentle glow and a swaying golden tassel.',
  },
  {
    appearance: 'hermit-crab',
    name: 'Hermit Crab',
    description: 'A shy coral crab carrying a tiny house with a blue front door.',
  },
  {
    appearance: 'kirin-fawn',
    name: 'Kirin Fawn',
    description: 'A playful young kirin with golden antlers and turquoise scales.',
  },
  {
    appearance: 'gecko',
    name: 'Gecko',
    description: 'An inquisitive mint-green gecko with a curled turquoise tail.',
  },
  {
    appearance: 'pocket-whale',
    name: 'Pocket Whale',
    description: 'A little blue whale that glides through the air.',
  },
  {
    appearance: 'crystal-golem',
    name: 'Crystal Golem',
    description: 'A patient stone companion with glowing lavender crystals.',
  },
  {
    appearance: 'fruit-bat',
    name: 'Fruit Bat',
    description: 'A sleepy cocoa-brown bat with enormous ears and soft folded wings.',
  },
  {
    appearance: 'dust-bunny',
    name: 'Dust Bunny',
    description: 'A bouncy lavender fluffball with rabbit ears and a copper button.',
  },
] as const;

type Appearance = PetProfile['appearance'];
export const petCatalog = [
  ...animalCatalog,
  ...blobs.map(([id, name, colour, description]) => ({
    appearance: `blob-${id}-${colour}` as const,
    name,
    description,
  })),
  ...humans.map(([id, name, style]) => ({
    appearance: `human-${id}` as const,
    name,
    description: style,
  })),
] as const;
export function category(appearance: Appearance): 'Animals' | 'Blobs' | 'Humans' {
  return appearance.startsWith('blob-')
    ? 'Blobs'
    : appearance.startsWith('human-')
      ? 'Humans'
      : 'Animals';
}
export function presetFor(appearance: Appearance): (typeof petCatalog)[number] {
  return (
    petCatalog.find(
      (entry) =>
        entry.appearance === appearance ||
        (category(appearance) === 'Blobs' &&
          entry.appearance.slice(0, 8) === appearance.slice(0, 8)),
    ) ?? petCatalog[0]
  );
}
export function newPet(appearance: PetProfile['appearance'] = 'owl'): PetProfile {
  const preset = presetFor(appearance);
  return {
    id: crypto.randomUUID(),
    name: preset.name,
    appearance,
    instructions: '',
    applyWithoutAsking: false,
    provider: 'anthropic',
    model: '',
  };
}
