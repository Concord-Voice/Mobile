/**
 * Remote video spatial/temporal layer selection policy.
 * Ported from Self-Hosted packages/protocol/src/renderer/services/voice/remoteVideoLayerPolicy.ts.
 */
export type RemoteVideoRole = 'thumbnail' | 'grid' | 'focus';
export type RemoteVideoLayer = 0 | 1 | 2;

export interface RemoteVideoRenderState {
  visible: boolean;
  cssWidth: number;
  cssHeight: number;
  devicePixelRatio: number;
  role: RemoteVideoRole;
  focusedWindow: boolean;
  pressureStepDown: boolean;
}

export interface RemoteVideoLayerRequest {
  visible: boolean;
  spatialLayer: RemoteVideoLayer;
  temporalLayer: RemoteVideoLayer;
}

function clampLayer(layer: number): RemoteVideoLayer {
  if (layer <= 0) {
    return 0;
  }
  if (layer >= 2) {
    return 2;
  }
  return 1;
}

function layerForPixels(width: number, height: number): RemoteVideoLayer {
  const maxEdge = Math.max(width, height);
  if (maxEdge <= 540) {
    return 0;
  }
  if (maxEdge <= 1280) {
    return 1;
  }
  return 2;
}

export function computeRemoteVideoLayerRequest(
  state: RemoteVideoRenderState,
  maxSpatialLayer: RemoteVideoLayer = 2,
): RemoteVideoLayerRequest {
  if (!state.visible) {
    return { visible: false, spatialLayer: 0, temporalLayer: 0 };
  }

  const dpr =
    Number.isFinite(state.devicePixelRatio) && state.devicePixelRatio > 0
      ? state.devicePixelRatio
      : 1;
  const width = Math.max(0, state.cssWidth) * dpr;
  const height = Math.max(0, state.cssHeight) * dpr;

  let spatialLayer: number = layerForPixels(width, height);
  if (state.role === 'thumbnail') {
    spatialLayer = Math.min(spatialLayer, 0);
  }
  if (state.role === 'grid') {
    spatialLayer = Math.min(spatialLayer, 1);
  }
  if (!state.focusedWindow) {
    spatialLayer -= 1;
  }
  if (state.pressureStepDown) {
    spatialLayer -= 1;
  }

  const layer = clampLayer(Math.min(spatialLayer, maxSpatialLayer));
  return {
    visible: true,
    spatialLayer: layer,
    temporalLayer: layer === 0 ? 1 : 2,
  };
}

export function stepDownLayerRequest(
  request: RemoteVideoLayerRequest,
  steps: number,
): RemoteVideoLayerRequest {
  if (!request.visible || steps <= 0) {
    return request;
  }
  const layer = clampLayer(request.spatialLayer - steps);
  return {
    visible: true,
    spatialLayer: layer,
    temporalLayer: layer === 0 ? 1 : 2,
  };
}

export function maxPressureSteps(request: RemoteVideoLayerRequest): number {
  return request.visible ? request.spatialLayer : 0;
}
