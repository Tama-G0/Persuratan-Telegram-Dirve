'use strict';
/**
 * Membuat aplikasi tunggal (.exe untuk Windows) memakai Node.js Single Executable Applications.
 *
 *   npm run build:exe                 -> dist/SistemPersuratan.exe (Windows x64)
 *   npm run build:exe -- linux-x64    -> dist/sistem-persuratan (Linux, untuk uji)
 *
 * Di Windows memakai node.exe yang sedang berjalan; di OS lain mengunduh node.exe
 * dengan versi yang sama dari nodejs.org.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const target = process.argv[2] || 'win-x64';
const isWinTarget = target.startsWith('win');
const outName = isWinTarget ? 'SistemPersuratan.exe' : 'sistem-persuratan';
const out = path.join(dist, outName);

function download(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return download(res.headers.location, dest).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`Unduh ${url} gagal: HTTP ${res.statusCode}`));
      const f = fs.createWriteStream(dest);
      res.pipe(f);
      f.on('finish', () => f.close(resolve));
      f.on('error', reject);
    }).on('error', reject);
  });
}

async function nodeBinary() {
  const sameOs = (isWinTarget && process.platform === 'win32') || (target === `${process.platform}-${process.arch}`);
  if (sameOs) return process.execPath;
  if (!isWinTarget) throw new Error(`Target ${target} hanya bisa dibuat di OS yang sama`);
  const cached = path.join(dist, `.node-${process.version}-${target}.exe`);
  if (!fs.existsSync(cached)) {
    const url = `https://nodejs.org/dist/${process.version}/${target}/node.exe`;
    console.log(`Mengunduh ${url}`);
    await download(url, cached);
  }
  return cached;
}

async function main() {
  fs.mkdirSync(dist, { recursive: true });

  console.log('1/4 Menggabungkan kode (esbuild)');
  require('esbuild').buildSync({
    entryPoints: [path.join(root, 'src/server.js')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile: path.join(dist, 'bundle.js'),
    legalComments: 'none',
    logLevel: 'warning',
  });

  console.log('2/4 Menyiapkan aset antarmuka web');
  const assets = {};
  for (const f of fs.readdirSync(path.join(root, 'public'))) {
    assets[`public/${f}`] = path.join(root, 'public', f);
  }
  const seaConfig = path.join(dist, 'sea-config.json');
  fs.writeFileSync(seaConfig, JSON.stringify({
    main: path.join(dist, 'bundle.js'),
    output: path.join(dist, 'sea-prep.blob'),
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets,
  }, null, 2));
  execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

  console.log('3/4 Menyalin runtime Node.js');
  fs.copyFileSync(await nodeBinary(), out);
  if (process.platform === 'win32') {
    try { execFileSync('signtool', ['remove', '/s', out], { stdio: 'ignore' }); } catch { /* signtool tidak wajib */ }
  }

  console.log('4/4 Menyuntikkan aplikasi ke dalam executable');
  const postject = require.resolve('postject/dist/cli.js');
  execFileSync(process.execPath, [postject, out, 'NODE_SEA_BLOB', path.join(dist, 'sea-prep.blob'),
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--overwrite'], { stdio: 'inherit' });
  if (!isWinTarget) fs.chmodSync(out, 0o755);

  const mb = (fs.statSync(out).size / 1048576).toFixed(1);
  console.log(`\nSelesai: ${path.relative(root, out)} (${mb} MB)`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
