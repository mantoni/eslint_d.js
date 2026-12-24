import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { assert, refute, sinon } from '@sinonjs/referee-sinon';
import {
  configFile,
  findDaemons,
  isUsable,
  loadConfig,
  writeConfig,
  removeConfig
} from './config.js';

/**
 * @param {Record<string, string>} env
 * @returns {Record<string, string>}
 */
function envReads(env) {
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => [
      name,
      crypto.createHash('sha256').update(value).digest('base64url')
    ])
  );
}

describe('lib/config', () => {
  const resolver = {
    base: 'some/base',
    cwd: '/project',
    eslint_config: '',
    daemon_id: 'id',
    bundled: false,
    require: createRequire(import.meta.url)
  };

  context('configFile', () => {
    it('reuses the same file for the same installation and working directory', () => {
      assert.equals(configFile(resolver), configFile({ ...resolver }));
      assert.match(
        configFile(resolver),
        /^some\/base\/\.eslint_d-[a-f0-9]+-id$/
      );
    });

    it('separates working directories sharing an installation', () => {
      refute.equals(
        configFile(resolver),
        configFile({ ...resolver, cwd: '/other-project' })
      );
    });

    it('separates installations used from the same working directory', () => {
      refute.equals(
        configFile(resolver),
        configFile({ ...resolver, base: 'other/base' })
      );
    });

    it('separates explicit configurations used from the same working directory', () => {
      refute.equals(
        configFile({ ...resolver, eslint_config: '/project/first.config.js' }),
        configFile({
          ...resolver,
          eslint_config: '/project/alternate.config.js'
        })
      );
    });

    it('keeps the resolved working directory if the process changes directory', () => {
      const filename = configFile(resolver);
      sinon.replace(process, 'cwd', sinon.fake.returns('/other-project'));

      assert.equals(configFile(resolver), filename);
    });

    it('separates daemons used from the same working directory', () => {
      refute.equals(
        configFile(resolver),
        configFile({ ...resolver, daemon_id: 'other-id' })
      );
    });
  });

  context('loadConfig', () => {
    it('reads config file from base', () => {
      sinon.replace(fs, 'readFile', sinon.fake.returns(sinon.promise()));

      loadConfig(resolver);

      assert.calledOnceWith(fs.readFile, configFile(resolver), 'utf8');
    });

    it('returns parsed config from file content', async () => {
      sinon.replace(
        fs,
        'readFile',
        sinon.fake.resolves('token 123 456 hash {"A B":"x"}')
      );

      const promise = loadConfig(resolver);

      await assert.resolves(promise, {
        token: 'token',
        port: 123,
        pid: 456,
        hash: 'hash',
        reads: { 'A B': 'x' }
      });
    });

    it('returns null if readFile rejects', async () => {
      sinon.replace(fs, 'readFile', sinon.fake.rejects());

      const promise = loadConfig(resolver);

      await assert.resolves(promise, null);
    });

    it('retries reading the file if content was empty', async () => {
      const clock = sinon.useFakeTimers();
      const contents = ['', 'token 123 456 hash {"A B":"x"}'];
      sinon.replace(
        fs,
        'readFile',
        sinon.fake(() => Promise.resolve(contents.shift()))
      );

      const promise = loadConfig(resolver);
      await Promise.resolve();
      assert.calledOnce(fs.readFile);
      clock.tick(50);

      await assert.resolves(promise, {
        token: 'token',
        port: 123,
        pid: 456,
        hash: 'hash',
        reads: { 'A B': 'x' }
      });
      assert.calledTwice(fs.readFile);
    });
  });

  context('findDaemons', () => {
    /**
     * @param {Record<string, string>} files
     */
    function fakeFiles(files) {
      sinon.replace(fs, 'readdir', sinon.fake.resolves(Object.keys(files)));
      sinon.replace(
        fs,
        'readFile',
        sinon.fake((file) => Promise.resolve(files[basename(file)]))
      );
    }

    /**
     * @param {string} daemon_id
     * @param {Object} [overrides]
     * @returns {string}
     */
    function name(daemon_id, overrides) {
      return basename(configFile({ ...resolver, ...overrides, daemon_id }));
    }

    it('returns all daemons and tells which can be used in the environment', async () => {
      sinon.define(process.env, 'ESLINT_D_TEST', 'yes');
      const reads = envReads({ ESLINT_D_TEST: 'yes' });
      const other = envReads({ ESLINT_D_TEST: 'no' });
      fakeFiles({
        [name('b')]: `token 2 2 hash ${JSON.stringify(reads)}`,
        [name('a')]: `token 1 1 hash {}`,
        [name('c')]: `token 3 3 hash ${JSON.stringify(other)}`
      });

      const daemons = await findDaemons(resolver);

      assert.equals(
        daemons.map((daemon) => [
          daemon.resolver.daemon_id,
          daemon.config.port,
          isUsable(daemon.config)
        ]),
        [
          ['a', 1, true],
          ['b', 2, true],
          ['c', 3, false]
        ]
      );
    });

    it('ignores other files and daemons for other projects', async () => {
      fakeFiles({
        'package.json': '{}',
        '.eslint_d-0123': 'token 1 1 hash',
        [name('a', { cwd: '/other-project' })]: 'token 1 1 hash {}'
      });

      await assert.resolves(findDaemons(resolver), []);
      refute.called(fs.readFile);
    });
  });

  context('writeConfig', () => {
    it('writes given config to config file from resolver base', async () => {
      sinon.replace(fs, 'writeFile', sinon.fake.resolves());

      const config = {
        token: 'token',
        port: 123,
        pid: 456,
        hash: 'hash',
        reads: { 'A B': 'x' }
      };

      const promise = writeConfig(resolver, config);

      await assert.resolves(promise);
      assert.calledOnceWith(
        fs.writeFile,
        configFile(resolver),
        'token 123 456 hash {"A B":"x"}'
      );
    });
  });

  context('removeConfig', () => {
    it('unlinks config file from resolver base', async () => {
      sinon.replace(fs, 'unlink', sinon.fake.resolves());

      const promise = removeConfig(resolver);

      await assert.resolves(promise);
      assert.calledOnceWith(fs.unlink, configFile(resolver));
    });
  });
});
