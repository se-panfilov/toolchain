import { fileURLToPath } from 'node:url';

import { nodeCliConfig } from '../../configs/vite.config.mjs';

export const modules = ['allocate', 'cli', 'config', 'files', 'flows', 'identify', 'markup', 'normalize', 'prompts', 'registry'];

const config = nodeCliConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  namespace: 'reTrace',
  modules
});

// Exception for this application: the runtime dependency yaml stays an import of the installed package.
// It is not copied into dist, so the package review and the lockfile cover the code that runs.
config.build.rolldownOptions.external = [/^node:/, 'yaml'];

export default config;
