/**
 * Real Concord Voice brand imagery rasterized from the official SVGs under
 * `assets/brand/` (`logo-symbol.svg` and `logo-full.svg`) at 1x/2x/3x scale.
 */
import { Image } from 'react-native';

const LOGO_SYMBOL = require('../../../assets/brand/logo-symbol.png');
const LOGO_FULL = require('../../../assets/brand/logo-full.png');
const WORDMARK_ASPECT = 2400 / 661.470206229081;

export function BrandMark({ size = 84 }: Readonly<{ size?: number }>) {
  return (
    <Image
      source={LOGO_SYMBOL}
      accessibilityLabel="Concord Voice"
      accessibilityRole="image"
      resizeMode="contain"
      style={{ width: size, height: size }}
    />
  );
}

export function ConcordWordmark({ width = 232 }: Readonly<{ width?: number }>) {
  return (
    <Image
      source={LOGO_FULL}
      accessibilityLabel="Concord Voice"
      accessibilityRole="image"
      resizeMode="contain"
      style={{ width, height: Math.round(width / WORDMARK_ASPECT) }}
    />
  );
}
