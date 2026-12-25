/**
 * Zod 4 initialization for React Native Hermes.
 *
 * Disables dynamic `new Function` parser compilation so Zod 4 runs strictly
 * in interpreted mode in environments without JIT / eval support.
 */
import { z } from 'zod';

z.config({ jitless: true });

export { z };
