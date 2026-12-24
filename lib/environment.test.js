import { assert, refute, sinon } from '@sinonjs/referee-sinon';
import { matchesEnvironment, trackEnvironment } from './environment.js';

describe('lib/environment', () => {
  /**
   * @param {Record<string, string>} env
   * @returns {ReturnType<typeof trackEnvironment>}
   */
  function track(env) {
    sinon.replace(process, 'env', env);
    return trackEnvironment();
  }

  it('matches any environment if no variable was read', () => {
    const { reads } = track({ NODE_ENV: 'development' });

    assert.isTrue(matchesEnvironment(reads, { NODE_ENV: 'production' }));
  });

  it('does not match if a variable that was read changes', () => {
    const { reads } = track({ NODE_ENV: 'development' });

    assert.equals(process.env.NODE_ENV, 'development');

    assert.isTrue(
      matchesEnvironment(reads, { NODE_ENV: 'development', OTHER: 'value' })
    );
    refute.isTrue(matchesEnvironment(reads, { NODE_ENV: 'production' }));
    refute.isTrue(matchesEnvironment(reads, {}));
  });

  it('distinguishes absent variables from empty values', () => {
    const { reads } = track({});

    assert.isUndefined(process.env.CUSTOM);

    assert.isTrue(matchesEnvironment(reads, {}));
    refute.isTrue(matchesEnvironment(reads, { CUSTOM: '' }));
  });

  it('does not store values', () => {
    const { reads } = track({ SECRET: 'secret-value' });

    assert.equals(process.env.SECRET, 'secret-value');

    refute.match(JSON.stringify(reads), 'secret-value');
  });

  it('records variables that are checked for existence', () => {
    const { reads } = track({ FIRST: '', SECOND: '' });

    assert.isTrue('SECOND' in process.env);
    assert.isTrue(Object.hasOwn(process.env, 'THIRD') === false);
    assert.isTrue(Object.prototype.hasOwnProperty.call(process.env, 'FIRST'));

    for (const name of ['FIRST', 'SECOND', 'THIRD']) {
      assert.isTrue(name in reads, name);
    }
  });

  it('does not record variables if only the names are listed', () => {
    const { reads } = track({ FIRST: '1', SECOND: '2' });
    const before = Object.keys(reads);

    assert.equals(Object.keys(process.env), ['FIRST', 'SECOND']);

    assert.equals(Object.keys(reads), before);
  });

  context('when the environment is copied', () => {
    /**
     * @param {function(): void} fn
     * @returns {string[]} The names of the variables recorded by fn
     */
    function recorded(fn) {
      const { reads } = track({ FIRST: '1', SECOND: '2', THIRD: '3' });
      const before = Object.keys(reads);
      fn();
      return Object.keys(reads).filter((name) => !before.includes(name));
    }

    it('does not record variables that are only read for the copy', () => {
      const copy = { FIRST: '1', SECOND: '2', THIRD: '3' };

      assert.equals(
        recorded(() => assert.equals({ ...process.env }, copy)),
        []
      );
      sinon.restore();
      assert.equals(
        recorded(() => Object.entries(process.env)),
        []
      );
      sinon.restore();
      // This is how node copies the environment for child processes
      assert.equals(
        recorded(() =>
          Object.keys(process.env).forEach((name) => process.env[name])
        ),
        []
      );
    });

    it('records variables that are read before or after', () => {
      assert.equals(
        recorded(() => {
          assert.equals(process.env.SECOND, '2');
          Object.assign({}, process.env);
          assert.equals(process.env.FIRST, '1');
        }),
        ['SECOND', 'FIRST']
      );
    });

    it('records variables that are read after listing the names', () => {
      assert.equals(
        recorded(() => {
          Object.keys(process.env);
          assert.equals(process.env.FIRST, '1');
        }),
        ['FIRST']
      );
      sinon.restore();
      assert.equals(
        recorded(() => {
          Object.keys(process.env);
          assert.equals(process.env.THIRD, '3');
        }),
        ['THIRD']
      );
    });
  });

  it('records variables read by node on startup', () => {
    const { reads } = track({ NODE_OPTIONS: '--no-warnings' });

    refute.isTrue(matchesEnvironment(reads, {}));
  });

  it('does not record DEBUG because each request forwards it', () => {
    const { reads, use } = track({ DEBUG: '' });

    assert.equals(process.env.DEBUG, '');

    assert.isTrue(matchesEnvironment(reads, { DEBUG: 'eslint_d:*' }));
    assert.isTrue(use({ DEBUG: 'eslint_d:*' }));
    assert.equals(process.env.DEBUG, '');
  });

  it('does not record variables after they were assigned', () => {
    const { reads, use } = track({});
    process.env.CUSTOM = 'assigned';

    assert.equals(process.env.CUSTOM, 'assigned');

    assert.isTrue(matchesEnvironment(reads, { CUSTOM: 'other' }));
    assert.isTrue(use({ CUSTOM: 'other' }));
    assert.equals(process.env.CUSTOM, 'assigned');
    assert.isTrue(use({}));
    assert.equals(process.env.CUSTOM, 'assigned');
  });

  it('switches to another environment', () => {
    const { use } = track({ KEEP: 'same', CHANGE: 'before', REMOVE: 'value' });
    assert.equals(process.env.KEEP, 'same');

    assert.isTrue(use({ KEEP: 'same', CHANGE: 'after', ADD: 'new' }));

    assert.equals(process.env, { KEEP: 'same', CHANGE: 'after', ADD: 'new' });
  });

  it('does not switch if a variable that was read changes', () => {
    const { use } = track({ NODE_ENV: 'development', OTHER: 'before' });
    assert.equals(process.env.NODE_ENV, 'development');

    assert.isFalse(use({ NODE_ENV: 'production', OTHER: 'after' }));

    assert.equals(process.env.NODE_ENV, 'development');
    assert.equals(process.env.OTHER, 'before');
  });
});
