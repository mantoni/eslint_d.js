import crypto from 'node:crypto';
import os from 'node:os';

/**
 * Hashed values of environment variables by name. The hash is empty if the
 * variable was not set.
 *
 * @typedef {Record<string, string>} Reads
 */

/**
 * @typedef {Object} Environment
 * @property {Reads} reads The variables that were read so far
 * @property {function(typeof process.env): boolean} use Switches to the given environment, or returns false if a variable that was read has another value
 */

// Read by node itself on startup, which can't be observed.
const startup_variables = ['NODE_OPTIONS', 'NODE_PATH', 'TZ', 'LANG', 'LC_ALL'];

// Set by the launcher. DEBUG is forwarded separately with each request.
const daemon_variables = ['DEBUG', 'DEBUG_COLORS'];

// Environment variable names are case-insensitive on Windows.
const is_windows = os.platform() === 'win32';

/**
 * @param {string} name
 * @returns {string}
 */
function normalize(name) {
  return is_windows ? name.toUpperCase() : name;
}

/**
 * @param {string | undefined} value
 * @returns {string}
 */
function hashValue(value) {
  return value === undefined
    ? ''
    : crypto.createHash('sha256').update(value).digest('base64url');
}

/**
 * @param {Reads} reads
 * @param {typeof process.env} env
 * @returns {boolean}
 */
export function matchesEnvironment(reads, env) {
  const values = new Map(
    Object.entries(env).map(([name, value]) => [normalize(name), value])
  );
  return Object.entries(reads).every(
    ([name, hash]) => hashValue(values.get(name)) === hash
  );
}

/**
 * Replaces `process.env` with a proxy that records which variables are read, so
 * that the daemon can be reused if only other variables change.
 *
 * @returns {Environment}
 */
export function trackEnvironment() {
  const target = process.env;
  /** @type {Reads} */
  const reads = {};
  // Variables assigned in this process, e.g. by dotenv in a configuration file.
  // They don't depend on the environment of the request anymore.
  const assigned = new Set(daemon_variables);
  /** @type {string[]} */
  let enumerating = [];
  // Names that were listed but not read yet, and the ones recorded since then.
  // See `recordCopy`.
  /** @type {string[]} */
  let copying = [];
  /** @type {string[]} */
  let copied = [];

  /**
   * @param {string | symbol} property
   * @returns {boolean} Whether the variable was not recorded before
   */
  function recordRead(property) {
    if (typeof property !== 'string') {
      return false;
    }
    const name = normalize(property);
    if (!assigned.has(name) && !Object.hasOwn(reads, name)) {
      const value = Object.hasOwn(target, property)
        ? target[property]
        : undefined;
      reads[name] = hashValue(value);
      return true;
    }
    return false;
  }

  /**
   * Reading all variables in the order they were listed copies the environment,
   * usually to pass it to a worker or child process. This doesn't tell which
   * variables matter, so the ones that were only read for the copy are removed.
   *
   * @param {string | symbol} property
   * @param {boolean} is_new
   */
  function recordCopy(property, is_new) {
    if (property !== copying.at(-1)) {
      copying = [];
      return;
    }
    copying.pop();
    if (is_new) {
      copied.push(normalize(String(property)));
    }
    if (!copying.length) {
      copied.forEach((name) => delete reads[name]);
    }
  }

  /**
   * @param {string | symbol} property
   */
  function recordAssignment(property) {
    if (typeof property === 'string') {
      assigned.add(normalize(property));
    }
  }

  startup_variables.forEach(recordRead);

  process.env = new Proxy(target, {
    get(_, property) {
      recordCopy(property, recordRead(property));
      return Reflect.get(target, property);
    },
    has(_, property) {
      recordRead(property);
      return Reflect.has(target, property);
    },
    ownKeys() {
      const keys = Reflect.ownKeys(target);
      enumerating = keys.filter((key) => typeof key === 'string').reverse();
      copying = enumerating.slice();
      copied = [];
      return keys;
    },
    getOwnPropertyDescriptor(_, property) {
      // Listing all names, as in `Object.keys(process.env)`, looks up each
      // property in order. That doesn't depend on the values.
      if (property === enumerating.at(-1)) {
        enumerating.pop();
      } else {
        recordRead(property);
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    set(_, property, value) {
      recordAssignment(property);
      return Reflect.set(target, property, value);
    },
    defineProperty(_, property, descriptor) {
      recordAssignment(property);
      return Reflect.defineProperty(target, property, descriptor);
    },
    deleteProperty(_, property) {
      recordAssignment(property);
      return Reflect.deleteProperty(target, property);
    }
  });

  return {
    reads,
    use(env) {
      if (!matchesEnvironment(reads, env)) {
        return false;
      }
      const names = new Set(Object.keys(env).map(normalize));
      for (const name of Object.keys(target)) {
        if (!names.has(normalize(name)) && !assigned.has(normalize(name))) {
          delete target[name];
        }
      }
      for (const [name, value] of Object.entries(env)) {
        if (!assigned.has(normalize(name))) {
          target[name] = value;
        }
      }
      return true;
    }
  };
}
