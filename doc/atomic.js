'use strict';
const fs = require('fs');
const path = require('path');

let seq = 0;

/**
 * Atomic file write using a unique per-write temp filename and brief Windows rename retry on EPERM/EBUSY.
 */
function writeAtomic(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${++seq}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (e) {
        if ((e.code === 'EPERM' || e.code === 'EBUSY' || e.code === 'EACCES') && attempt < 5) {
          const until = Date.now() + (attempt + 1) * 10;
          while (Date.now() < until) { /* brief Windows rename retry */ }
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

module.exports = { writeAtomic };
