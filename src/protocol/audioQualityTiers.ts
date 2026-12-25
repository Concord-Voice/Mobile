/**
 * The seven-tier audio ladder (must match server-side AUDIO_QUALITY_TIERS).
 * Ported from Self-Hosted packages/protocol/src/renderer/stores/voice/audioQualityTiers.ts.
 */
export type AudioQualityTier =
  | 'minimum'
  | 'low'
  | 'moderate'
  | 'standard'
  | 'high'
  | 'hifi'
  | 'studio';

export interface AudioQualityTierConfig {
  label: string;
  description: string;
  maxBitrate: number;
  opusDtx: boolean;
  opusFec: boolean;
  opusStereo: boolean;
  preferredFrameSize: 10 | 20 | 40 | 60;
  premium: boolean;
}

export const AUDIO_QUALITY_TIERS: Record<AudioQualityTier, AudioQualityTierConfig> = {
  minimum: {
    label: 'Minimum',
    description: 'Optimized for pure survival over quality',
    maxBitrate: 16_000,
    opusDtx: true,
    opusFec: true,
    opusStereo: false,
    preferredFrameSize: 60,
    premium: false,
  },
  low: {
    label: 'Low',
    description: 'Prioritizes keeping you in the conversation',
    maxBitrate: 32_000,
    opusDtx: true,
    opusFec: true,
    opusStereo: false,
    preferredFrameSize: 40,
    premium: false,
  },
  moderate: {
    label: 'Moderate',
    description: 'The industry standard sweet spot',
    maxBitrate: 64_000,
    opusDtx: true,
    opusFec: true,
    opusStereo: false,
    preferredFrameSize: 20,
    premium: false,
  },
  standard: {
    label: 'Standard',
    description: 'The Concord default, maximum clarity',
    maxBitrate: 96_000,
    opusDtx: true,
    opusFec: true,
    opusStereo: false,
    preferredFrameSize: 20,
    premium: false,
  },
  high: {
    label: 'High',
    description: 'Virtually transparent clarity',
    maxBitrate: 192_000,
    opusDtx: false,
    opusFec: true,
    opusStereo: false,
    preferredFrameSize: 10,
    premium: true,
  },
  hifi: {
    label: 'Hi-Fi',
    description: 'Maximum fidelity for power users',
    maxBitrate: 256_000,
    opusDtx: false,
    opusFec: false,
    opusStereo: true,
    preferredFrameSize: 10,
    premium: true,
  },
  studio: {
    label: 'Studio',
    description: 'The absolute ceiling, acoustically transparent 48kHz/16-bit',
    maxBitrate: 510_000,
    opusDtx: false,
    opusFec: false,
    opusStereo: true,
    preferredFrameSize: 10,
    premium: true,
  },
};
