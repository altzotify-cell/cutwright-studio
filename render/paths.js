'use strict';
/*
 * Asset paths in the timeline document can be absolute (a linked file elsewhere on the PC) or
 * relative to the project folder (a file copied into .assets/<id>/source.<ext> by drag-and-drop or "copy on import").
 * Every reader must go through resolveAssetPath so both kinds work. Never fs.existsSync(asset.path) directly.
 */
const path = require('path');

/** Absolute path for a document asset path; '' / null stay as they are. */
function resolveAssetPath(projectDir, p) {
  if (!p || typeof p !== 'string') return p || null;
  if (path.isAbsolute(p)) return p;
  return path.resolve(projectDir, p);
}

module.exports = { resolveAssetPath };
