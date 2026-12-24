#!/usr/bin/env node

import debug from 'debug';
import { findDaemons, isUsable, removeConfig } from '../lib/config.js';
import { createResolver } from '../lib/resolver.js';
import { forwardToDaemon, isAlive } from '../lib/forwarder.js';
import { launchDaemon, stopDaemon } from '../lib/launcher.js';
import { filesHash } from '../lib/hash.js';

const is_debug_mode = process.argv.includes('--debug');
if (is_debug_mode) {
  debug.enable(
    process.env.DEBUG || 'eslint_d:*,eslint:*,-eslint:code-path,eslintrc:*'
  );
}

const command = process.argv[2];

(async () => {
  if (command === '--help' || command === '-h') {
    (await import('../lib/help.js')).help();
    return;
  }
  if (command === '--version' || command === '-v') {
    (await import('../lib/version.js')).version();
    return;
  }

  const resolver = createResolver();
  if (resolver === 'ignore' || resolver === 'fail') {
    (await import('../lib/miss.js')).miss(resolver, command);
    return;
  }

  const [all_daemons, hash] = await Promise.all([
    findDaemons(resolver),
    filesHash(resolver.base)
  ]);
  const daemons = all_daemons.filter(({ config }) => isUsable(config));
  switch (command) {
    case 'start':
      for (const daemon of daemons) {
        if (await isAlive(daemon.config)) {
          console.log('eslint_d: Already running');
          return;
        }
        await removeConfig(daemon.resolver);
      }

      await launchDaemon(resolver, hash, is_debug_mode);

      return;
    case 'stop':
      if (!all_daemons.length) {
        console.log('eslint_d: Already stopped');
      }
      await stopDaemons(all_daemons);
      return;
    case 'restart':
      await stopDaemons(all_daemons);
      await launchDaemon(resolver, hash, is_debug_mode);
      return;
    case 'status':
      (await import('../lib/status.js')).status(
        resolver,
        daemons[0]?.config ?? null
      );
      return;
    default: {
      await stopDaemons(daemons.filter(({ config }) => config.hash !== hash));
      const daemon = daemons.find(({ config }) => config.hash === hash);
      if (daemon) {
        await forwardToDaemon(daemon.resolver, daemon.config);
        return;
      }
      const config = await launchDaemon(resolver, hash, false);
      if (config) {
        await forwardToDaemon(resolver, config);
      }
    }
  }
})();

/**
 * @param {Awaited<ReturnType<findDaemons>>} daemons
 */
async function stopDaemons(daemons) {
  await Promise.all(
    daemons.map(({ resolver, config }) => stopDaemon(resolver, config))
  );
}
