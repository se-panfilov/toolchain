// Test preload: the rename that replaces the registry fails. It simulates a failed final registry write
// in the built CLI, which imports node:fs as an ES module.
'use strict';
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');

const original = fs.renameSync;
fs.renameSync = function renameSync(from, to) {
  if (String(to).endsWith('retrace-registry.json')) {
    const error = new Error('simulated rename failure');
    error.code = 'EIO';
    throw error;
  }
  return original.call(this, from, to);
};
syncBuiltinESMExports();
