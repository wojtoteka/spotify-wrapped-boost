/**
 * Obejscie dla projektu trzymanego na dysku exFAT (typowo pendrive lub dysk
 * przenosny). exFAT nie zna dowiazan symbolicznych, wiec Windows na `readlink`
 * zwykrego pliku zwraca EISDIR zamiast EINVAL. Resolver webpacka toleruje
 * EINVAL (to normalna odpowiedz "to nie jest link"), ale na EISDIR przerywa
 * build komunikatem:
 *
 *   Error: EISDIR: illegal operation on a directory, readlink '...'
 *
 * Plik jest ladowany przez NODE_OPTIONS=--require, zanim wystartuje Next, wiec
 * lapie tez procesy potomne buildu. Poprawka jest waska: zmienia wylacznie kod
 * bledu EISDIR pochodzacy z syscalla readlink, na NTFS nie robi nic.
 */
const fs = require('node:fs');

/** libuv na Windowsie mapuje EINVAL na ten numer. */
const EINVAL = -4071;

function remap(err) {
  if (err && err.code === 'EISDIR' && err.syscall === 'readlink') {
    err.code = 'EINVAL';
    err.errno = EINVAL;
    err.message = err.message.replace(
      'EISDIR: illegal operation on a directory',
      'EINVAL: invalid argument',
    );
  }
  return err;
}

const readlinkSync = fs.readlinkSync;
fs.readlinkSync = function (...args) {
  try {
    return readlinkSync.apply(this, args);
  } catch (err) {
    throw remap(err);
  }
};

const readlink = fs.readlink;
fs.readlink = function (...args) {
  const callback = args[args.length - 1];
  if (typeof callback === 'function') {
    args[args.length - 1] = function (err, ...rest) {
      callback(err ? remap(err) : err, ...rest);
    };
  }
  return readlink.apply(this, args);
};

const readlinkPromise = fs.promises.readlink;
fs.promises.readlink = async function (...args) {
  try {
    return await readlinkPromise.apply(this, args);
  } catch (err) {
    throw remap(err);
  }
};
