import { useLayoutEffect } from 'react';

// A single browser Back can dismiss only one layer, even when dialogs overlap drawers.
const layers = ['room', 'player', 'worldDetail', 'menu', 'dialog', 'account', 'app'] as const;
type Layer = typeof layers[number];
const handlers = new Map<Layer, () => void>();

export function useRoomBack(layer: Layer, enabled: boolean, dismiss: () => void) {
  useLayoutEffect(() => {
    if (!enabled) return;
    handlers.set(layer, dismiss);
    return () => {
      if (handlers.get(layer) === dismiss) handlers.delete(layer);
    };
  }, [layer, enabled, dismiss]);
}

export function handleRoomBack() {
  for (let i = layers.length - 1; i >= 0; i--) {
    const dismiss = handlers.get(layers[i]);
    if (dismiss) return dismiss();
  }
}
