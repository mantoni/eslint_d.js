import debug from 'debug';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { matchesEnvironment } from './environment.js';

const log = debug('eslint_d:config');

/**
 * @import { Resolver} from './resolver.js'
 * @import { Reads } from './environment.js'
 */

/**
 * @typedef {Object} Config
 * @property {string} token
 * @property {number} port
 * @property {number} pid
 * @property {string} hash
 * @property {Reads} reads Environment variables the daemon depends on
 */

/**
 * @returns {string}
 */
export function createDaemonId() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * Finds the daemons for the working directory and configuration. There can be
 * several, because they may depend on different environments.
 *
 * @param {Resolver} resolver
 * @returns {Promise<Array<{ resolver: Resolver, config: Config }>>}
 */
export async function findDaemons(resolver) {
  const prefix = path.basename(configFile({ ...resolver, daemon_id: '' }));
  const files = await fs.readdir(resolver.base);
  const daemons = [];
  for (const file of files.filter((name) => name.startsWith(prefix)).sort()) {
    const daemon = { ...resolver, daemon_id: file.slice(prefix.length) };
    const config = await loadConfig(daemon);
    if (config) {
      daemons.push({ resolver: daemon, config });
    }
  }
  return daemons;
}

/**
 * @param {Config} config
 * @returns {boolean} Whether the daemon can be used in the current environment
 */
export function isUsable(config) {
  return matchesEnvironment(config.reads, process.env);
}

/**
 * @param {Resolver} resolver
 * @returns {Promise<Config | null>}
 */
export async function loadConfig(resolver) {
  const filename = configFile(resolver);
  log('Reading config from %s', filename);

  try {
    let raw = await fs.readFile(filename, 'utf8');
    if (!raw) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      raw = await fs.readFile(filename, 'utf8');
    }
    const [token, port, pid, hash, ...reads] = raw.split(' ');
    return {
      token,
      port: Number(port),
      pid: Number(pid),
      hash,
      reads: JSON.parse(reads.join(' ') || '{}')
    };
  } catch {
    log('Config not found');
    return null;
  }
}

/**
 * @param {Resolver} resolver
 * @param {Config} config
 */
export async function writeConfig(resolver, config) {
  const filename = configFile(resolver);
  log('Writing config to %s', filename);

  const { token, port, pid, hash, reads } = config;
  await fs.writeFile(
    filename,
    `${token} ${port} ${pid} ${hash} ${JSON.stringify(reads)}`
  );
}

/**
 * @param {Resolver} resolver
 */
export async function removeConfig(resolver) {
  const filename = configFile(resolver);
  log('Removing config at %s', filename);
  try {
    await fs.unlink(filename);
  } catch {
    // ignore
  }
}

/**
 * @param {Pick<Resolver, 'base' | 'cwd' | 'eslint_config' | 'daemon_id'>} resolver
 * @returns {string}
 */
export function configFile(resolver) {
  // Parsers and plugins can keep process-wide state tied to the first config.
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify([resolver.cwd, resolver.eslint_config]))
    .digest('hex');
  return `${resolver.base}/.eslint_d-${hash}-${resolver.daemon_id}`;
}
