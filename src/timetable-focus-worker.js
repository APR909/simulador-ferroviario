// Builds the continuous OSM focus path away from the page thread.
import { buildFocusTrackPath } from './timetable-focus.js?v=32';

self.onmessage = event => {
  const { id, points, features, kind } = event.data || {};
  try {
    const path = buildFocusTrackPath(points, features, { kind });
    self.postMessage({ id, path });
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
